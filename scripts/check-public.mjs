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
  for(const feature of ['camera','microphone','geolocation','payment'])requireValue(permissions?.includes(feature+'=()'),feature)
}
async function checkSite(){
  const get=url=>fetch(url,{credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(16000)})
  const redirect=await get(site.replace('https:','http:'))
  requireValue([301,308].includes(redirect.status)&&redirect.headers.get('location')===site,'HTTPS 전환')
  const home=await get(site)
  requireValue(home.status===200&&home.headers.get('content-type')?.startsWith('text/html'),'비로그인 접속')
  checkHeaders(home.headers)
  const html=await home.text()
  requireValue(html.includes('스냅 검수')&&html.includes('favicon.svg'),'검수 화면과 아이콘 링크')
  const icon=await get(site+'favicon.svg')
  requireValue(icon.status===200&&icon.headers.get('content-type')?.startsWith('image/svg+xml'),'아이콘 응답')
  console.log('비로그인 외부 접속, HTTPS 전환, 응답 헤더, 검수 화면과 아이콘 확인 완료')
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await checkSite()
