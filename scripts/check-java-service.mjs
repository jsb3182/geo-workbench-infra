import {pathToFileURL} from 'node:url'

const site='https://geo-workbench-33r.pages.dev'

export function service({API_COUNTRY,API_URL}){
  if(API_COUNTRY!=='KR'||!API_URL)throw Error('국내 API 주소와 리전 확인이 필요합니다.')
  let url
  try{url=new URL(API_URL)}catch{throw Error('API 주소 형식을 확인하세요.')}
  if(url.protocol!=='https:'||API_URL!==url.origin+'/api'||url.origin===site||
     !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname)||
     /\.(?:local|internal|localhost|invalid)$/.test(url.hostname))
    throw Error('국내 서비스의 HTTPS 공개 주소와 /api 경로를 확인하세요.')
  return url
}

// 여러 헤더가 동시에 적용되면 한 정책이라도 막는 출처는 사용할 수 없다.
export function checkConnectPolicy(header,origin){
  let explicit=false
  for(const policy of (header||'').split(',')){
    const directives=policy.split(';').map(s=>s.trim().split(/\s+/))
    const sources=directives.find(([name])=>name.toLowerCase()==='connect-src')??
      directives.find(([name])=>name.toLowerCase()==='default-src')
    if(!sources)continue
    if(!sources.includes(origin)||sources.some(token=>(token.includes('*')&&token!=='https://*.vworld.kr')||/^https?:$/i.test(token)))
      throw Error('웹의 연결 허용 목록과 국내 API 출처가 일치하지 않습니다.')
    explicit=true
  }
  if(!explicit)throw Error('웹의 연결 정책을 확인할 수 없습니다.')
}

// 리전과 전송 경로는 운영자가 먼저 확인한다. 주소·키·사용자 입력·쿠키를 보내지 않는다.
export async function verifyJava(config,policy,request=fetch){
  const url=service(config)
  checkConnectPolicy(policy,url.origin)
  const options={redirect:'error',cache:'no-store',credentials:'omit'}
  const health=await request(url.href+'/health',{...options,method:'GET',
    headers:{Origin:site},signal:AbortSignal.timeout(20000)})
  if(health.status!==200||health.headers.get('access-control-allow-origin')!==site||
     !/^application\/json(?:;|$)/i.test(health.headers.get('content-type')||''))
    throw Error('Java 상태 응답 형식과 운영 출처를 확인하세요.')
  const result=await health.json()
  if(result?.database!==true||result.profile!=='web'||result.sidecar!==false)
    throw Error('Java 웹 프로필과 DB 연결을 함께 확인하지 못했습니다.')
  if(config.JAVA_REVISION&&(!/^[a-f0-9]{40}$/.test(config.JAVA_REVISION)||result.revision!==config.JAVA_REVISION))
    throw Error('대상 이미지와 응답 버전이 다릅니다.')
  const pre=await request(url.href+'/convert',{...options,method:'OPTIONS',
    headers:{Origin:site,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'},
    signal:AbortSignal.timeout(15000)})
  const list=name=>(pre.headers.get('access-control-allow-'+name)||'').toLowerCase().split(',').map(x=>x.trim())
  if(!pre.ok||pre.headers.get('access-control-allow-origin')!==site||
     !list('methods').includes('post')||!list('headers').includes('content-type'))
    throw Error('좌표 변환 API의 브라우저 사전요청을 확인하세요.')
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    service(process.env)
    const home=await fetch(site+'/',{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(15000)})
    if(home.status!==200)throw Error('운영 페이지 연결을 확인하세요.')
    await verifyJava(process.env,home.headers.get('content-security-policy'))
    console.log('운영 페이지 연결 정책·Java 웹 프로필·DB·좌표 변환 사전요청 정상')
  }catch(e){
    // 네트워크 예외에 URL, 응답 본문, 요청 식별자가 포함될 수 있다.
    console.error(/^[가-힣]/.test(e.message)?e.message:'국내 서비스의 통신과 응답 형식을 확인하세요.')
    process.exitCode=1
  }
}
