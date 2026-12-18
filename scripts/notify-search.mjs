import {pathToFileURL} from 'node:url'

const host='geo-workbench-33r.pages.dev',site='https://'+host+'/'
const endpoint='https://searchadvisor.naver.com/indexnow'
const pages=new Map([['home',site]])
for(const slug of ['geocoding','excel-geocoding','coordinates','gis-data','spatial-analysis','chat','distance-review','about','creator']){
  pages.set(slug,site+'guides/'+slug+'/')
}

// 사이트맵과 명령 인자는 허용 목록 확인에만 쓴다. 실제 주소는 위 고정 목록에서 가져온다.
function selection(args,submit){
  const names=submit?args.slice(1):args.length?args:[...pages.keys()]
  if(!names.length||names.length>pages.size||new Set(names).size!==names.length||names.some(s=>!pages.has(s)))throw Error()
  return names.map(s=>pages.get(s))
}

async function read(response,limit=1024*1024){
  const parts=[]
  let size=0
  for await(const bytes of response.body){
    if((size+=bytes.length)>limit)throw Error()
    parts.push(bytes)
  }
  return Buffer.concat(parts)
}

async function verifyPage(response,url){
  const type=response.headers.get('content-type')||''
  if(!/^text\/html\b/i.test(type)||/\b(?:noindex|none)\b/i.test(response.headers.get('x-robots-tag')||''))throw Error()
  const html=(await read(response)).toString('utf8').replace(/<!--[\s\S]*?-->/g,'')
  const head=html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1]?.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')
  if(!head||/<meta\b[^>]*\b(?:noindex|none)\b/i.test(head))throw Error()
  const links=[...head.matchAll(/<link\b[^>]*\srel\s*=\s*["']canonical["'][^>]*>/gi)]
  if(links.length!==1||links[0][0].match(/\shref\s*=\s*["']([^"']+)["']/i)?.[1]!==url)throw Error()
}

// 네이버에 전송하는 경우에도 확인 자료·응답 본문·오류 원문은 결과와 로그에 남기지 않는다.
export async function notifySearch(args,key,request){
  let status=0
  const send=async(url,body)=>{
    const response=await request(url,{
      method:body?'POST':'GET',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      cache:'no-store',signal:AbortSignal.timeout(15000),
      ...(body?{headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify(body)}:{})
    })
    if(response.redirected||(response.url&&response.url!==url)||
        (response.status!==200&&!(body&&response.status===202))){
      status=response.status
      await response.body?.cancel()
      throw Error()
    }
    return response
  }

  try{
    const submit=args[0]==='--submit'
    const urlList=selection(args,submit)
    if(typeof key!=='string'||!/^[a-f0-9]{32}$/.test(key))throw Error()
    const keyLocation=site+key+'.txt'
    const proof=await read(await send(keyLocation),32)
    if(!proof.equals(Buffer.from(key)))throw Error()

    const sitemap=await send(site+'sitemap.xml')
    if(!/^(?:application|text)\/xml\b/i.test(sitemap.headers.get('content-type')||''))throw Error()
    const xml=(await read(sitemap)).toString('utf8').replace(/<!--[\s\S]*?-->/g,'')
    // 운영 사이트맵은 주소와 선택적인 수정일만 담는다. 잘못 닫힌 문서는 전송하지 않는다.
    const root=xml.match(/^\s*(?:<\?xml[^>]*>\s*)?<urlset\b[^>]*>([\s\S]*)<\/urlset>\s*$/)
    if(!root)throw Error()
    const entry=/<url>\s*<loc>([^<\s]+)<\/loc>\s*(?:<lastmod>[^<]+<\/lastmod>\s*)?<\/url>/g
    const listed=new Set([...root[1].matchAll(entry)].map(m=>m[1]))
    if(root[1].replace(entry,'').trim()||urlList.some(url=>!listed.has(url)))throw Error()
    for(const url of urlList)await verifyPage(await send(url),url)

    if(!submit)return {ok:true,submitted:false,status:200,count:urlList.length}
    const receipt=await send(endpoint,{host,key,keyLocation,urlList})
    // 접수 응답을 받은 뒤에는 본문 정리 실패로 다시 제출하지 않는다.
    await receipt.body?.cancel().catch(()=>{})
    return {ok:true,submitted:true,status:receipt.status,count:urlList.length}
  }catch{
    return {ok:false,submitted:false,status,count:0}
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=await notifySearch(process.argv.slice(2),process.env.INDEXNOW_KEY,fetch)
  const state=result.ok?(result.submitted?'접수':'검증 통과'):'실패'
  console.log(state+' · 상태 '+(result.status||'미확인')+' · '+result.count+'건')
  if(!result.ok)process.exitCode=1
}
