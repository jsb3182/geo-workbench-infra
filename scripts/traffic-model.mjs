import {zones,sections} from './traffic-keys.mjs'
export {zones,sections}

export const jobs=[
  ...['event','safe','camera'].map(layer=>({layer,id:layer,period:6})),
  ...Object.keys(zones).map(code=>({layer:'flow',code,id:'flow-'+code,period:24})),
  ...sections.map(code=>({layer:'forecast',code,id:'forecast-'+code,period:144}))
]

// 서울 자동 수집의 돌발 재조회 주기만 국내 수동 수집과 다르다.
export function seoulPeriod({layer,period}){
  return layer==='event'?1:period
}

export function valid(job,data){
  if(job.layer==='forecast')return /^\d{8}$/.test(data?.date)&&/^(?:[01]\d|2[0-3])$/.test(data.hour)
    &&[data.main,data.detour].every(n=>n===null||Number.isFinite(n)&&n>=0&&n<=250)
  if(!Array.isArray(data?.items))return false
  if(job.layer==='flow')return Number.isInteger(data.count)&&data.count>=data.items.length&&data.items.length<=8
  return data.items.every(p=>p.x>=124&&p.x<=132&&p.y>=33&&p.y<=39&&p.id&&p.name)
}

const byId=new Map(jobs.map(job=>[job.id,job]))
const layers=new Set(jobs.map(job=>job.layer))
export function ensure(ok){
  if(!ok)throw Error('교통 자료 또는 권한 검증 실패')
}

function fields(row,allowed){
  ensure(row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).every(k=>allowed.includes(k)))
}
function text(v,n){
  return typeof v==='string'&&v.length<=n
}
export function checkBody(job,data,tiled=false){
  ensure(valid(job,data))
  const layer=job.layer
  if(layer==='forecast'){
    fields(data,['date','hour','main','detour'])
    ensure(typeof data.date==='string'&&typeof data.hour==='string')
    return
  }
  if(layer==='flow'){
    fields(data,['area','items','count'])
    ensure(data.area===zones[job.code][0])
    for(const item of data.items){
      fields(item,['road','speed','time','link'])
      ensure(text(item.road,60)&&Number.isFinite(item.speed)&&item.speed>=0&&item.speed<=250
        &&/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(item.time)&&typeof item.link==='string'&&/^\d{1,18}$/.test(item.link))
    }
    return
  }
  fields(data,['items'])
  if(layer==='camera'&&!tiled)ensure(data.items.length>0)
  const keys=['x','y','kind','name','id']
  if(layer==='camera')keys.push('url')
  else keys.push('detail')
  if(layer==='event')keys.push('blocked')
  for(const [i,p] of data.items.entries()){
    fields(p,keys)
    ensure(Number.isFinite(p.x)&&Number.isFinite(p.y)&&text(p.name,483)&&(tiled?typeof p.id==='string'&&p.id.startsWith(layer+':')&&/^(0|[1-9]\d{0,6})$/.test(p.id.slice(layer.length+1)):p.id===layer+':'+i))
    if(layer==='event')ensure(['work','accident','other'].includes(p.kind)&&typeof p.blocked==='boolean')
    else ensure(p.kind===layer)
    if(layer!=='camera')ensure(text(p.detail,240))
    else if(p.url!==undefined){
      ensure(text(p.url,2048))
      const url=new URL(p.url)
      ensure(url.origin==='https://cctvsec.ktict.co.kr'&&!url.search&&!url.hash&&!url.username&&!url.password)
    }
  }
}

function validStamp(value,now){
  return Number.isSafeInteger(value)&&value>0&&value<=now+300000
}

// 서울 DB 응답과 운영 주소에서 같은 필드·시각·타일 경계를 검사한다.
export function checkMapRow(id,value,now=Date.now()){
  ensure(value&&typeof value==='object')
  if(id==='versions'){
    ensure(Object.keys(value).length===3)
    for(const layer of ['event','safe','camera']){
      const pair=value[layer]
      ensure(Array.isArray(pair)&&pair.length===2&&validStamp(pair[0],now)&&typeof pair[1]==='boolean')
    }
    return
  }
  const {at,previous,...body}=value
  const tile=/^(safe|camera)-(\d+)$/.exec(id)
  const job=byId.get(tile?tile[1]:id)
  ensure(job&&validStamp(at,now)&&typeof previous==='boolean')
  checkBody(job,body,!!tile)
  if(tile)ensure(body.items.every(p=>slot(p.x,p.y)===Number(tile[2])))
  return job
}

export function slot(x,y){
  return Math.floor((y-32.75)*2)*17+Math.floor((x-123.75)*2)
}

export function checkBatch({records,attempts,stats}){
  const now=Date.now()
  const at=new Map()
  for(const row of records){
    const job=byId.get(row.id)
    ensure(job&&!at.has(row.id)&&validStamp(row.at,now))
    at.set(row.id,row.at)
    checkBody(job,JSON.parse(row.body))
  }
  ensure(at.size===jobs.length)
  for(const a of attempts){
    ensure(validStamp(a.attempted,now)&&a.attempted>=at.get(a.id)&&[0,1].includes(a.success))
    at.delete(a.id)
  }
  ensure(!at.size)
  const used=new Set()
  for(const b of stats){
    const key=b.month+'-'+b.layer
    ensure(layers.has(b.layer)&&/^\d{4}-(0[1-9]|1[0-2])$/.test(b.month)&&!used.has(key)
      &&Number.isInteger(b.calls)&&b.calls>=0&&b.calls<=900)
    used.add(key)
  }
  ensure(new Set(stats.map(b=>b.layer)).size===layers.size)
}
