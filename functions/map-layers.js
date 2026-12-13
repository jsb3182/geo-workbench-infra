// 브라우저의 실제 화면 범위와 작업 데이터는 받지 않는다. CCTV만 고정 권역으로 분할한다.
const root='https://geo-workbench-33r.pages.dev'
const reject=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}})
const domestic={minX:'124',maxX:'132',minY:'33',maxY:'39'}
const clean=value=>String(value??'').trim().slice(0,240)
const valid=(x,y)=>x>=124&&x<=132&&y>=33&&y<=39
function plan(query){
  if(query==='layer=event'||query==='layer=safe'||query==='layer=sections')return {layer:query.slice(6)}
  const tile=query.match(/^layer=camera&tile=([0-9]|1[0-9]|2[0-3])$/)
  if(tile){
    const x=124+Number(tile[1])%4*2,y=33+Math.floor(Number(tile[1])/4)
    return {layer:'camera',area:{minX:x,maxX:x+2,minY:y,maxY:y+1}}
  }
  const section=query.match(/^layer=forecast&section=([1-9]\d{0,3})$/)
  if(!section)return
  const n=Number(section[1])
  if(n>71&&(n%100!==1||n>7101||[6601,6801].includes(n)))return
  const next=new Date(Date.now()+10*3600000).toISOString()
  return {layer:'forecast',params:{sectionId:section[1],fCastDate:next.slice(0,10).replaceAll('-',''),fCastHour:next.slice(11,13)}}
}
async function get(url){
  const r=await fetch(url,{redirect:'manual',headers:{Accept:'application/json'},signal:AbortSignal.timeout(12000)})
  if(!r.ok)throw Error()
  return r
}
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
async function load({layer,area,params},key){
  async function read(api,options){
    const q=new URLSearchParams({apiKey:key,getType:'json',...options})
    const response=await get('https://openapi.its.go.kr:9443/'+api+'?'+q)
    const data=await response.json()
    if(api==='cctvInfo'&&Array.isArray(data.response?.data))return data.response.data
    if(String(data.header?.resultCode)!=='0'||!data.body)throw Error()
    const rows=data.body.items??(Number(data.body.totalCount)===0?[]:null)
    if(!Array.isArray(rows))throw Error()
    return rows
  }
  if(layer==='forecast'){
    const rows=(await read('bypassFCastInfo',params)).filter(r=>String(r.sectionId)===params.sectionId&&
      String(r.fcastDate)===params.fCastDate&&String(r.fcastHour).padStart(2,'0')===params.fCastHour)
    return {date:params.fCastDate,hour:params.fCastHour,main:average(rows,'M'),detour:average(rows,'D')}
  }
  const rows=layer==='camera'?(await Promise.all(['ex','its'].map(type=>read('cctvInfo',{...area,type,cctvType:'5'})))).flat():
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
  return {items}
}
export async function onRequest({request,env}){
  const url=new URL(request.url), job=plan(url.search.slice(1))
  if(!job||request.method!=='GET'||url.origin!==root||url.pathname!=='/map-layers'||
    request.headers.get('sec-fetch-site')!=='same-origin'||request.headers.get('referer')!==root+'/'||
    request.headers.get('x-map-client')!=='geo-workbench')return reject(404)
  const cache=caches.default,id=new Request(url.href)
  const hit=await cache.match(id)
  if(hit)return hit
  const key=env.ITS_API_KEY?.trim()
  if(!key)return reject(503)
  try{
    const catalog=job.layer==='sections'
    const ttl=catalog?86400:job.layer==='forecast'?Math.min(1800,3600-Math.floor(Date.now()/1000)%3600):1800
    const headers={'Cache-Control':'public, max-age='+ttl,'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}
    let result
    if(catalog){
      const file=await get('https://www.its.go.kr/file/opendata/fcTraffic/section_id_info.xlsx')
      const data=await file.arrayBuffer()
      if(data.byteLength>1000000||new Uint8Array(data)[0]!==80)throw Error()
      result=new Response(data,{headers:{...headers,'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}})
    }else{
      const body=JSON.stringify({at:Date.now(),...await load(job,key)})
      if(body.includes(key))throw Error()
      result=new Response(body,{headers:{...headers,'Content-Type':'application/json;charset=utf-8'}})
    }
    await cache.put(id,result.clone()).catch(()=>{})
    return result
  }catch{return reject(502)}
}
