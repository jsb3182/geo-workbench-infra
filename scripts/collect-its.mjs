import {zones} from './traffic-keys.mjs'
const domestic={minX:'124',maxX:'132',minY:'33',maxY:'39'}
const clean=value=>String(value??'').trim().slice(0,240)
const valid=(x,y)=>x>=124&&x<=132&&y>=33&&y<=39
function cameraUrl(value){
  try{
    const u=new URL(value)
    if(u.origin==='https://cctvsec.ktict.co.kr'&&!u.username&&!u.password&&!u.search&&!u.hash)return u.href
  }catch{}
}
function normalize(row,layer){
  if(layer==='camera'){
    const x=Number(row.coordx),y=Number(row.coordy)
    if(valid(x,y))return {kind:layer,x,y,name:clean(row.cctvname)||'CCTV',url:cameraUrl(row.cctvurl)}
    return
  }
  const safe=layer==='safe'
  const x=Number(safe?row.startX:row.coordX),y=Number(safe?row.startY:row.coordY)
  if(!valid(x,y))return
  const category=clean(safe?row.outbrkType:row.eventType)
  const name=[safe?row.routeName:row.roadName,category].map(clean).filter(Boolean).join(' · ')
  const detail=clean(row.message)
  if(safe)return {x,y,kind:layer,name:name||'주의운전',detail}
  const kind=category.includes('사고')?'accident':category.includes('공사')?'work':'other'
  const restriction=[row.lanesBlockType,row.lanesBlocked,detail].map(clean).join(' ')
  const blocked=/(통제|차단|폐쇄)/.test(restriction)&&!/(해제|종료|통제\s*없|차단\s*없|통제\s*예정)/.test(restriction)
  return {x,y,kind,name:name||'돌발',detail,blocked}
}
function average(rows,kind){
  const values=rows.filter(r=>r.sectionType===kind&&clean(r.speed)&&+r.speed>=0&&+r.speed<=250).map(r=>Number(r.speed))
  return values.length?Math.round(values.reduce((a,b)=>a+b,0)/values.length*10)/10:null
}

function speedSummary(raw,zone){
  const items=[]
  for(const r of raw){
    const date=String(r.createdDate),speed=Number(r.speed),link=String(r.linkId)
    if(!/^\d{14}$/.test(date)||!/^\d{1,18}$/.test(link)||!r.roadName||!clean(r.speed)||!(speed>=0&&speed<=250))continue
    const time=date.replace(/^(....)(..)(..)(..)(..)..$/,'$1-$2-$3 $4:$5')
    items.push({road:clean(r.roadName).slice(0,60),speed,time,link})
  }
  if(raw.length&&!items.length)throw Error('소통자료 형식 오류')
  items.sort((a,b)=>b.time.localeCompare(a.time)||a.speed-b.speed)
  return {area:zones[zone][0],count:items.length,items:items.slice(0,8)}
}
export async function collect({layer,code},at,key,http=fetch){
  async function read(api,options){
    const q=new URLSearchParams({apiKey:key,getType:'json',...options})
    const response=await http('https://openapi.its.go.kr:9443/'+api+'?'+q,{redirect:'error',signal:AbortSignal.timeout(35000),headers:{Accept:'application/json'}})
    if(!response.ok)throw Error('수집 응답 실패')
    const data=await response.json()
    if(api==='cctvInfo'&&Array.isArray(data.response?.data))return data.response.data
    if(String(data.header?.resultCode)!=='0'||!data.body)throw Error('제공 기관 오류')
    const rows=data.body.items??(Number(data.body.totalCount)===0?[]:null)
    if(!Array.isArray(rows)||Number(data.body.totalCount)>rows.length)throw Error('응답 건수 불일치')
    return rows
  }
  if(layer==='flow'){
    const [,x,y]=zones[code]
    const box={minX:(x-.02).toFixed(3),maxX:(x+.02).toFixed(3),minY:(y-.02).toFixed(3),maxY:(y+.02).toFixed(3)}
    return speedSummary(await read('trafficInfo',{type:'all',drcType:'all',...box}),code)
  }
  if(layer==='forecast'){
    const next=new Date(at+10*3600000).toISOString()
    const params={sectionId:String(code),fCastDate:next.slice(0,10).replaceAll('-',''),fCastHour:next.slice(11,13)}
    const raw=await read('bypassFCastInfo',params)
    const rows=raw.filter(r=>String(r.sectionId)===params.sectionId&&
      String(r.fcastDate)===params.fCastDate&&String(r.fcastHour).padStart(2,'0')===params.fCastHour)
    const main=average(rows,'M'),detour=average(rows,'D')
    if(raw.length&&main===null&&detour===null)throw Error('예측 시각 불일치')
    return {date:params.fCastDate,hour:params.fCastHour,main,detour}
  }
  const rows=layer==='camera'?(await Promise.all(['ex','its'].map(type=>read('cctvInfo',{...domestic,type,cctvType:'5'})))).flat():
    layer==='event'?await read('eventInfo',{...domestic,type:'all',eventType:'all'}):await read('posIncidentInfo',domestic)
  const items=[],seen=new Set()
  for(const row of rows){
    const item=normalize(row,layer)
    if(!item)continue
    const id=layer==='safe'&&row.occrrncId?String(row.occrrncId):JSON.stringify([item.kind,item.name,item.x,item.y,item.detail])
    if(seen.has(id))continue
    seen.add(id)
    items.push({...item,id:layer+':'+items.length})
  }
  if(rows.length&&!items.length||layer==='camera'&&!items.length)throw Error('위치자료 누락')
  return {items}
}
