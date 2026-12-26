import {pathToFileURL} from 'node:url'
import {onRequest} from './read-traffic.mjs'
import {remoteRow} from './remote-row.mjs'
import {ensure} from './traffic-model.mjs'
import {checkLive} from './check-live-traffic.mjs'

// 운영 핸들러에 고정된 공개 조회만 전달한다. 복구 파일, DB 계정과 기관 키는 사용하지 않는다.
export async function checkSeoul({BOARD_GATE,BOARD_PUBLISHABLE},http=fetch,warn){
  const env={BOARD_GATE,BOARD_PUBLISHABLE}
  // 오인증 응답은 값이 없는 성공 응답이어야 한다. 서버 장애를 권한 검사 통과로 세지 않는다.
  let refused=false
  try{
    await remoteRow('versions',{...env,BOARD_GATE:'0'.repeat(64)},async(url,options)=>{
      const r=await http(url,options)
      if(r.status===200){
        const body=await r.clone().text()
        refused=body.trim()===''||body.trim()==='null'
      }
      return r
    },null)
  }catch{}
  ensure(refused)
  const query=(url,options)=>onRequest({request:new Request(url,options),env},http)
  const {at,previous,count}=await checkLive(query,warn)
  return {at,previous,events:count}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {at,events,previous}=await checkSeoul(process.env)
    console.log('서울 지도 조회 5종 · 오인증 차단 · 304 일치 · 돌발',events,'수집 시각',at,'이전 자료',previous)
  }catch{
    console.error('서울 지도 조회·인증·수집 시각과 데이터 일치 여부 확인 필요')
    process.exitCode=1
  }
}
