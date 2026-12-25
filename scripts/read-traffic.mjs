import {remoteRow} from './remote-row.mjs'
import {lookup} from './traffic-keys.mjs'
const root='https://geo-workbench-33r.pages.dev'
const reject=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}})

// 정적 파일의 콘텐츠 식별자가 없으면 수집 시각과 이전 자료 표시까지 포함해 비교한다.
async function representation(res){
  const tag=res.headers.get('etag')?.match(/^(?:W\/)?("[A-Za-z0-9._:-]{1,128}")$/)?.[1]
  if(tag)return {tag,body:res.body}
  const body=await res.arrayBuffer()
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',body))
  return {tag:'"'+Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')+'"',body}
}

// 운영에서는 서울 DB의 검증된 자료를 우선한다. 연결이 끊기면 마지막 게시본임을 명시한다.
async function read(id,env,http){
  const connected=!!env.BOARD_GATE||!!env.BOARD_PUBLISHABLE
  if(connected){
    try{return await remoteRow(id,env,http)}catch{}
  }
  if(id==='versions')throw Error()
  const file=await env.ASSETS.fetch(new Request(root+'/traffic-data/'+id+'.json'))
  if(!connected||!file.ok||!file.headers.get('content-type')?.startsWith('application/json'))return file
  return Response.json({...await file.json(),previous:true})
}
export async function onRequest({request,env},http=fetch){
  const url=new URL(request.url),id=lookup(url.pathname,url.search)
  if(!id||request.method!=='GET'||url.origin!==root||request.headers.get('sec-fetch-site')!=='same-origin'||
    request.headers.get('referer')!==root+'/'||request.headers.get('x-map-client')!=='geo-workbench')return reject(404)
  try{
    const res=await read(id,env,http)
    if(res.status!==200||!/^application\/json(?:\s*;|$)/i.test(res.headers.get('content-type')))return reject(503)
    const {tag,body}=await representation(res)
    const headers={'Cache-Control':'private, no-store','Content-Type':'application/json;charset=utf-8',
      'ETag':'W/'+tag,'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}
    const match=request.headers.get('if-none-match')
    if(match?.split(',').some(v=>v.trim().replace(/^W\//,'')===tag)){
      await body?.cancel?.()
      return new Response(null,{status:304,headers})
    }
    return new Response(body,{headers})
  }catch{return reject(503)}
}
