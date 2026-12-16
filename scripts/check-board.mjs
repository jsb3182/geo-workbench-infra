import {pathToFileURL} from 'node:url'
import {getPublic} from './check-public.mjs'

const origin='https://geo-workbench-33r.pages.dev'
const fields=['id','title','body','updated','version','kind','mine']
const requireOk=(ok,label)=>{if(!ok)throw Error('게시판 확인 실패 · '+label)}

// 실제 글을 쓰지 않는다. 쿠키·제목·본문·인증 정보는 출력하거나 보관하지 않는다.
export async function checkBoard(request=fetch){
  const res=await getPublic(origin+'/board-feed',(url,opts)=>request(url,{
    ...opts,headers:{'X-Map-Client':'geo-workbench','Sec-Fetch-Site':'same-origin',Referer:origin+'/'}
  }))
  requireOk(res.status===200&&res.headers.get('content-type')?.startsWith('application/json'),'목록 응답')
  const policy=res.headers.get('cache-control')?.toLowerCase().split(',').map(s=>s.trim())??[]
  requireOk(policy.includes('private')&&policy.includes('no-store')&&
    res.headers.get('cross-origin-resource-policy')==='same-origin'&&res.headers.get('x-content-type-options')==='nosniff','응답 보호')
  const feed=await res.json().catch(()=>null)
  requireOk(feed&&feed.readonly!==true&&Array.isArray(feed.items),'DB 연결')
  requireOk(feed.admin===false&&Object.keys(feed).length===2,'일반 방문자 권한')
  const cookies=res.headers.getSetCookie()
  const [token,...attrs]=(cookies[0]??'').split(';').map(v=>v.trim())
  requireOk(cookies.length===1&&/^__Host-gw-board=[0-9a-f]{64}$/.test(token)&&
    ['Secure','HttpOnly','SameSite=Strict','Path=/','Max-Age=31536000'].every(a=>attrs.includes(a))&&
    !attrs.some(a=>/^domain=/i.test(a)),'작성자 쿠키')
  const seen=new Set()
  let notices=0
  for(const row of feed.items){
    requireOk(row&&Object.keys(row).length===fields.length&&fields.every(name=>Object.hasOwn(row,name))&&
      row.mine===false&&['notice','post'].includes(row.kind)&&Number.isSafeInteger(row.id)&&row.id>0&&!seen.has(row.id)&&
      Number.isSafeInteger(row.version)&&row.version>0&&typeof row.title==='string'&&typeof row.body==='string'&&
      row.title.length<=100&&row.body.length<=2000&&/^\d{4}-\d{2}-\d{2}$/.test(row.updated),'공개 필드와 소유권')
    seen.add(row.id)
    if(row.kind==='notice')notices++
  }
  requireOk(notices<=5&&seen.size-notices<=45,'목록 한도')
  return {notices,posts:seen.size-notices}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {notices,posts}=await checkBoard()
    console.log('게시판 DB 연결 및 방문자 권한·쿠키 검사 완료 · 공지',notices,'일반 글',posts)
  }catch(error){
    console.error(error.message?.startsWith('게시판 확인 실패 · ')?error.message:'게시판 연결을 확인하지 못했습니다.')
    process.exitCode=1
  }
}
