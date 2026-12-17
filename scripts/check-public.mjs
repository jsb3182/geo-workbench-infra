import {pathToFileURL} from 'node:url'
const site='https://geo-workbench-33r.pages.dev/'
function requireValue(ok,name){
  if(!ok)throw Error('공개 사이트 검사 실패 · '+name)
}
export function checkHeaders(h){
  const policy=(h.get('content-security-policy')||'').toLowerCase().split(/[,;]/).map(s=>s.trim())
  for(const rule of ["frame-ancestors 'self'","object-src 'none'","base-uri 'none'","script-src-attr 'none'"]){
    requireValue(policy.includes(rule),rule)
  }
  const scripts=policy.find(v=>v.startsWith('script-src '))?.split(/\s+/).slice(1)||[]
  requireValue(scripts.includes("'self'")&&scripts.includes("'wasm-unsafe-eval'")&&
    scripts.every(v=>["'self'","'wasm-unsafe-eval'",'https://api.vworld.kr/req/'].includes(v)||/^'sha256-[\w+/]{43}='$/.test(v)),'스크립트 출처')
  requireValue(h.get('x-content-type-options')==='nosniff','응답 형식')
  requireValue(h.get('x-frame-options')?.toLowerCase()==='sameorigin','프레임')
  requireValue(h.get('referrer-policy')==='strict-origin-when-cross-origin','참조 주소')
  requireValue(Number(h.get('strict-transport-security')?.match(/max-age=(\d+)/i)?.[1])>=86400,'HTTPS 유지')
  const permissions=h.get('permissions-policy')?.split(',').map(v=>v.trim())
  const expected=['camera=()','microphone=()','geolocation=(self)','payment=()']
  requireValue(permissions?.length===expected.length,'브라우저 권한 개수')
  for(const rule of expected)requireValue(permissions.includes(rule),rule)
}
export function checkGuide(policy,html){
  const rules=(policy||'').toLowerCase().split(/[,;]/).map(s=>s.trim())
  for(const rule of ["frame-ancestors 'self'","base-uri 'none'","object-src 'none'","form-action 'none'",
    "script-src 'none'","frame-src 'none'","connect-src 'none'"]){
    requireValue(rules.includes(rule),'제작자 소개 정책 '+rule)
  }
  requireValue(html.includes('rel="canonical" href="'+site+'guides/creator/"')&&html.includes('제작자 소개')&&
    html.includes('href="https://github.com/jsb3182"')&&!/<script\b/i.test(html),'제작자 소개 문서')
}
// 읽기 전용 외부 점검에만 제한적으로 재시도한다. 인증서·보안 정책 오류는 즉시 중단한다.
export async function getPublic(url,request=fetch,delay=1000){
  for(let i=0;i<3;i++){
    if(i)await new Promise(done=>setTimeout(done,delay*i))
    try{
      const res=await request(url,{credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(16000)})
      if(i===2||![408,500,502,503,504].includes(res.status))return res
      await res.body?.cancel()
    }catch(error){
      const retry=error.name==='TimeoutError'||['EAI_AGAIN','ECONNRESET','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT'].includes(error.cause?.code)
      if(!retry||i===2)throw error
    }
  }
}
async function checkSite(){
  const redirect=await getPublic(site.replace('https:','http:'))
  requireValue([301,308].includes(redirect.status)&&redirect.headers.get('location')===site,'HTTPS 전환')
  const home=await getPublic(site)
  requireValue(home.status===200&&home.headers.get('content-type')?.startsWith('text/html'),'비로그인 접속')
  checkHeaders(home.headers)
  const html=await home.text()
  requireValue(html.includes('스냅 검수')&&html.includes('favicon.svg'),'검수 화면과 아이콘 링크')
  const icon=await getPublic(site+'favicon.svg')
  requireValue(icon.status===200&&icon.headers.get('content-type')?.startsWith('image/svg+xml'),'아이콘 응답')
  const guide=await getPublic(site+'guides/creator/')
  requireValue(guide.status===200&&guide.headers.get('content-type')?.startsWith('text/html'),'제작자 소개 접속')
  checkGuide(guide.headers.get('content-security-policy'),await guide.text())
  console.log('비로그인 외부 접속, HTTPS 전환, 응답 헤더, 검수 화면, 아이콘과 제작자 소개 확인 완료')
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await checkSite()
