import {readFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {service,checkConnectPolicy,verifyJava} from './check-java-service.mjs'

const site='https://geo-workbench-33r.pages.dev'
const options={credentials:'omit',redirect:'error',cache:'no-store'}
const sha=/^[0-9a-f]{40}$/

// 게시할 파일의 공통 정책과 첫 화면에 적용되는 정책을 모두 검사한다.
export function rootPolicy(text){
  let path=''
  const policies=[]
  for(const line of text.split(/\r?\n/)){
    if(!line.trim()||line.trimStart().startsWith('#'))continue
    if(!/^\s/.test(line))path=line.trim()
    else if(path==='/'||path==='/*'){
      const value=line.match(/^\s+Content-Security-Policy:\s*(.+)$/i)
      if(value)policies.push(value[1])
    }
  }
  return policies.join(',')
}

// URL 전체는 production 비밀값이다. 인증 부분은 URL·로그·상태 조회에 넣지 않는다.
async function postHook(config,url,request){
  const {HOOK,JAVA_REGION,JAVA_REVISION,GITHUB_EVENT_NAME}=config
  let address,headers={},body
  if(JAVA_REGION){
    address=url.origin+'/ops/release'
    if(!HOOK?.startsWith(address+'#'))throw Error('서울 훅 호스트를 확인하세요.')
    const secret=HOOK.slice(address.length+1)
    if(!/^[A-Za-z0-9_-]{43,96}$/.test(secret))throw Error('서울 훅 인증 설정을 확인하세요.')
    headers={Authorization:'Bearer '+secret,'Content-Type':'application/json'}
    body=JSON.stringify({revision:JAVA_REVISION})
  }else{
    if(!HOOK)return
    // 기존 호스팅의 본문 없는 HTTPS 훅도 리다이렉트 없이 한 번만 요청한다.
    let endpoint
    try{endpoint=new URL(HOOK)}catch{throw Error('배포 훅 형식을 확인하세요.')}
    if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.hash||
       endpoint.href!==HOOK||endpoint.origin===site||endpoint.origin===url?.origin||endpoint.pathname==='/')
      throw Error('호스팅 배포 전용 주소를 확인하세요.')
    address=HOOK
  }
  if(GITHUB_EVENT_NAME==='schedule')return
  try{
    const res=await request(address,{...options,method:'POST',headers,body,signal:AbortSignal.timeout(45000)})
    await res.body?.cancel()
    if(!res.ok||res.redirected)throw Error()
  }catch{throw Error('배포 훅 실패 · 자동 재전송을 중단했습니다.')}
}

export async function smoke(config,request=fetch){
  const url=service(config)
  const result=await request(url.href+'/convert',{...options,method:'POST',signal:AbortSignal.timeout(15000),
    headers:{Origin:site,'Content-Type':'application/json'},
    body:JSON.stringify({from:4326,to:5186,points:[[127,38]]})})
  if(result.status!==200||result.headers.get('access-control-allow-origin')!==site||
     !/^application\/json(?:;|$)/i.test(result.headers.get('content-type')||''))throw Error('변환 응답을 확인하세요.')
  const data=await result.json()
  if(!Array.isArray(data)||data.length!==1||!Array.isArray(data[0])||data[0].length!==2||
    !data[0].every((v,i)=>Number.isFinite(v)&&Math.abs(v-[200000,600000][i])<0.01))
    throw Error('합성 좌표의 결과가 일치하지 않습니다.')
}

export async function delivery(config,text,request=fetch,wait=sleep){
  const {API_URL,API_COUNTRY,JAVA_REGION,JAVA_REVISION}=config
  if(!API_URL&&!API_COUNTRY&&!JAVA_REGION&&!JAVA_REVISION){
    await postHook(config,null,request)
    return 'static'
  }
  const url=service(config), policy=rootPolicy(text)
  if(JAVA_REGION&&JAVA_REGION!=='ap-seoul-1'||!sha.test(JAVA_REVISION||''))
    throw Error('배포 리전과 대상 커밋을 확인하세요.')
  checkConnectPolicy(policy,url.origin)
  await postHook(config,url,request)
  for(let attempt=1;;attempt++){
    try{
      await verifyJava(config,policy,request)
      break
    }catch{
      if(attempt>=12)throw Error('Java 버전과 상태·출처를 확인할 수 없어 게시를 중단합니다.')
      await wait(10000)
    }
  }
  await smoke(config,request)
  return 'verified'
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const result=await delivery(process.env,readFileSync('dist/_headers','utf8'))
    console.log(result==='static'?'정적 공개판 · 운영 Java 미연결':'Java 버전·DB·출처·변환 확인 완료')
  }catch(e){
    console.error('배포 사전 검증 실패 · 리전, 정책, 훅, Java 버전과 응답을 확인하세요.')
    process.exitCode=1
  }
}
