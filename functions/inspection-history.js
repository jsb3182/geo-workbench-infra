const site='https://geo-workbench-33r.pages.dev'
const project='https://zuthutyiuxhrduypdiay.supabase.co'
const topics=['corrosion','damage','mark','kit','mount','spray','closer','blocked','held_open','log']
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const id=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-)4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
const revision=v=>Number.isSafeInteger(v)&&v>0&&v<1e9
const fields=data=>topics.includes(data.topic)&&[0,1,2].includes(data.status)
const time=v=>typeof v==='string'&&v.length<=36&&Number.isFinite(Date.parse(v))
function reply(status,data){
  return new Response(data?JSON.stringify(data):null,{status,headers:{'Content-Type':'application/json;charset=utf-8',
    'Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}})
}

// 길이 헤더가 없는 스트림도 상한을 초과하면 즉시 닫는다.
async function read(request){
  if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')||
    Number(request.headers.get('content-length'))>1024)return
  const stream=request.body?.getReader()
  if(!stream)return
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let size=0,body=''
  for(;;){
    const {done,value}=await stream.read()
    if(done)break
    size+=value.byteLength
    if(size>1024){await stream.cancel();return}
    body+=decoder.decode(value,{stream:true})
  }
  const data=JSON.parse(body+decoder.decode())
  const length=Object.keys(data).length
  if(data.op==='list'&&length===1)return data
  if(!id(data.id))return
  if(data.op==='add'&&length===5&&hex(data.building)&&fields(data))return data
  if(!revision(data.version))return
  if(data.op==='edit'&&length===5&&fields(data))return data
  if(data.op==='delete'&&length===3)return data
}

function visible(row){
  if(!id(row.id)||!hex(row.building)||!revision(row.version)||!fields(row)||!time(row.created)||!time(row.updated))
    throw Error('점검 이력 형식')
  const {id:key,building,topic,status,version,created,updated}=row
  return {id:key,building,topic,status,version,created,updated}
}
export async function onRequest({request,env},http=fetch){
  const h=request.headers
  const config=request.method==='GET'
  if(request.url!==site+'/inspection-history'||(!config&&request.method!=='POST')||
    ((!config||h.has('origin'))&&h.get('origin')!==site)||
    h.get('sec-fetch-site')!=='same-origin'||h.get('x-map-client')!=='geo-workbench')return reply(404)
  const gate=env?.BOARD_GATE,key=env?.BOARD_PUBLISHABLE
  if(!hex(gate)||!/^sb_publishable_[\w-]{10,200}$/.test(key))return reply(503)
  if(config)return reply(200,{key})
  const authorization=h.get('authorization')
  if(!authorization||authorization.length>8192||!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization))return reply(401)
  const op=await read(request).catch(()=>null)
  if(!op)return reply(400)
  try{
    // 서명과 만료는 서울 프로젝트에서 검증한다. 소유자 인자나 게시판 쿠키는 받지 않는다.
    const response=await http(project+'/rest/v1/rpc/gw_inspection',{method:'POST',redirect:'manual',
      headers:{apikey:key,authorization,'Content-Type':'application/json','Content-Profile':'board_api'},
      body:JSON.stringify({p_gate:gate,p_payload:op}),signal:AbortSignal.timeout(9000)})
    if([401,403].includes(response.status))return reply(401)
    if(!response.ok||!response.headers.get('content-type')?.startsWith('application/json'))return reply(503)
    const data=await response.json()
    if(data?.error)return reply(new Map([['conflict',409],['limited',429],['invalid',400],['forbidden',401]]).get(data.error)??503)
    if(!Array.isArray(data?.items)||data.items.length>50)return reply(503)
    return reply(200,{items:data.items.map(visible)})
  }catch{return reply(503)}
}
