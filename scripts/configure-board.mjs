import {pathToFileURL} from 'node:url'

import {onRequest} from '../functions/board-feed.js'
import {checkBoard} from './check-board.mjs'

// 운영 값을 바꾸기 전에 배포 대상 함수와 같은 경로로 읽기만 검증한다.
export async function preflightBoard({BOARD_GATE,BOARD_PUBLISHABLE},rpc=fetch){
  return checkBoard((url,init)=>onRequest({request:new Request(url,init),env:{BOARD_GATE,BOARD_PUBLISHABLE}},rpc))
}

// 배포 단계에서만 실행한다. 교통 설정과 다른 Pages 변수는 건드리지 않는다.
export async function configureBoard(env,http=fetch){
  const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token,BOARD_GATE:gate,BOARD_PUBLISHABLE:key}=env
  if(!gate&&!key)return false
  if(!/^[a-f0-9]{32}$/.test(account)||!token||!/^[a-f0-9]{64}$/.test(gate)||!/^sb_publishable_[\w-]{10,200}$/.test(key))
    throw Error('게시판 운영 설정 오류')
  const env_vars={BOARD_GATE:{type:'secret_text',value:gate},BOARD_PUBLISHABLE:{type:'secret_text',value:key}}
  const res=await http('https://api.cloudflare.com/client/v4/accounts/'+account+'/pages/projects/geo-workbench',{
    method:'PATCH',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({deployment_configs:{production:{env_vars}}}),redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!res.ok||!(await res.json()).success)throw Error('게시판 설정 등록 실패')
  return true
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.env.BOARD_GATE&&process.env.BOARD_PUBLISHABLE){
      await preflightBoard(process.env)
      console.log('게시판 DB 사전 조회 완료')
    }
    const applied=await configureBoard(process.env)
    console.log(applied?'게시판 서버 설정 등록 완료':'게시판 신규 설정 없음 · 기존 설정 유지')
  }catch{
    console.error('게시판 설정 확인 필요 · 기존 배포를 유지합니다.')
    process.exitCode=1
  }
}
