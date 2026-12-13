import {lookup} from './traffic-keys.mjs'
const root='https://geo-workbench-33r.pages.dev'
const reject=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}})
// 방문자의 조회는 적재된 결과만 읽는다. 수집용 인증 정보나 외부 호출은 필요하지 않다.
export async function onRequest({request,env}){
  const url=new URL(request.url),id=lookup(url.pathname,url.search)
  if(!id||request.method!=='GET'||url.origin!==root||request.headers.get('sec-fetch-site')!=='same-origin'||
    request.headers.get('referer')!==root+'/'||request.headers.get('x-map-client')!=='geo-workbench')return reject(404)
  try{
    const res=await env.ASSETS.fetch(new Request(root+'/traffic-data/'+id+'.json'))
    if(!res.ok||!res.headers.get('content-type')?.includes('application/json'))return reject(503)
    return new Response(res.body,{headers:{'Cache-Control':'private, max-age=60','Content-Type':'application/json;charset=utf-8',
      'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}})
  }catch{return reject(503)}
}
