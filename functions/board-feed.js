const origin='https://geo-workbench-33r.pages.dev'
const feed=origin+'/board-feed'
const issues='https://api.github.com/repos/jsb3182/gis_search_retry_2/issues?state=all&sort=updated&direction=desc&per_page=30'
const headers={'Content-Type':'application/json;charset=utf-8','Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}
const reject=status=>new Response(null,{status,headers})
const text=(value,size)=>typeof value==='string'?value.trim().slice(0,size):''

// 외부 글은 공지로 승격하지 않는다. 링크·작성자·첨부 정보 없이 필요한 필드만 남긴다.
function publicPost(row){
  if(!row||row.pull_request||!Number.isSafeInteger(row.number)||row.number<=0||
    !Number.isSafeInteger(row.comments)||row.comments<0||!['open','closed'].includes(row.state))return null
  const title=text(row.title,256),time=Date.parse(row.updated_at)
  if(!title||!Number.isFinite(time))return null
  const body=text(row.body_text,4001)
  return {number:row.number,title,body:body.length>4000?body.slice(0,4000)+'…':body,
    updated:new Date(time+9*3600000).toISOString().slice(0,10),state:row.state,comments:row.comments}
}

async function refresh(cache,http){
  const saved=await cache?.match(feed)
  const checked=Number(saved?.headers.get('X-Checked-At'))
  if(saved&&checked>Date.now()-300000)return saved.text()
  const tag=saved?.headers.get('X-Source-Etag')
  const requestHeaders={'Accept':'application/vnd.github.text+json','User-Agent':'geo-workbench-board'}
  if(tag)requestHeaders['If-None-Match']=tag
  const res=await http(issues,{headers:requestHeaders,redirect:'error',signal:AbortSignal.timeout(6000)})
  let body,etag
  if(res.status===304&&tag){
    body=await saved.text()
    etag=tag
  }else{
    if(res.status!==200||!/^application\/json\b/i.test(res.headers.get('content-type'))||
      Number(res.headers.get('content-length'))>4000000)throw Error('목록 조회 실패')
    const rows=await res.json()
    if(!Array.isArray(rows)||rows.length>30)throw Error('게시글 형식 오류')
    body=JSON.stringify({items:rows.map(publicPost).filter(Boolean)})
    etag=res.headers.get('etag')
  }
  const meta={'Cache-Control':'public, max-age=3600','X-Checked-At':String(Date.now())}
  if(etag&&etag.length<=128)meta['X-Source-Etag']=etag
  await cache?.put(feed,new Response(body,{headers:meta})).catch(()=>{})
  return body
}

export async function onRequest({request},cache=globalThis.caches?.default,http=fetch){
  if(request.url!==feed||request.method!=='GET'||request.headers.get('sec-fetch-site')!=='same-origin'||
    request.headers.get('referer')!==origin+'/'||request.headers.get('x-map-client')!=='geo-workbench')return reject(404)
  try{return new Response(await refresh(cache,http),{headers})}
  catch{return reject(503)}
}
