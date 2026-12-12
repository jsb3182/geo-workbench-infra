// 공개 브라우저용 지도 키다. 원본 좌표와 주소는 이 경로로 전달하지 않는다.
export function onRequest({request,env}){
  const origin='https://geo-workbench-33r.pages.dev'
  const headers={'Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}
  if(request.method!=='GET'||request.url!==origin+'/map-config'||
    request.headers.get('sec-fetch-site')!=='same-origin'||request.headers.get('referer')!==origin+'/'||
    request.headers.get('x-map-client')!=='geo-workbench'){
    return new Response(null,{status:404,headers})
  }
  const key=env.VWORLD_MAP_KEY?.trim()
  if(!key)return new Response(null,{status:503,headers})
  return Response.json({key},{headers})
}
