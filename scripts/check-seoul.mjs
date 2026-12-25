import {pathToFileURL} from 'node:url'
import {onRequest} from './read-traffic.mjs'
import {remoteRow} from './remote-row.mjs'
import {ensure} from './traffic-model.mjs'

// 운영 핸들러에 고정된 공개 조회만 전달한다. 브라우저, 복구 파일, DB 계정과 기관 키는 사용하지 않는다.
const origin='https://geo-workbench-33r.pages.dev'
export async function checkSeoul({BOARD_GATE,BOARD_PUBLISHABLE},http=fetch){
  const env={BOARD_GATE,BOARD_PUBLISHABLE}
  const query=(path,etag)=>onRequest({request:new Request(origin+path,{headers:{
    'sec-fetch-site':'same-origin',referer:origin+'/','x-map-client':'geo-workbench',...(etag?{'if-none-match':etag}:{})
  }}),env},http)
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
  const read=async path=>{
    const r=await query(path)
    ensure(r.status===200&&r.headers.get('cache-control')==='private, no-store'&&
      r.headers.get('cross-origin-resource-policy')==='same-origin'&&r.headers.get('x-content-type-options')==='nosniff')
    return {body:await r.json(),etag:r.headers.get('etag')}
  }
  const {body:v}=await read('/map-layers?layer=versions')
  const eventPath='/map-layers?layer=event'
  const {body:e,etag}=await read(eventPath)
  ensure(e.at===v.event[0]&&e.previous===v.event[1]&&etag)
  ensure((await query(eventPath,etag)).status===304)
  for(const layer of ['camera','safe']){
    const {body}=await read('/map-layers?layer='+layer+'&tile=142')
    ensure(body.at===v[layer][0]&&body.previous===v[layer][1])
  }
  for(const path of ['/traffic?zone=seoul','/traffic?zone=busan','/traffic?zone=jeju','/map-layers?layer=forecast&section=1']){
    await read(path)
  }
  return {at:e.at,previous:e.previous,events:e.items.length}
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
