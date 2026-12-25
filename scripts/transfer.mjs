import {checkBatch} from './traffic-model.mjs'

// 기존 전송 도구의 호출 규격을 유지한다. 운영 수신기는 암호화 모듈만 읽는다.
export {seal,unseal,packetFrom,packetParts} from './traffic-packet.mjs'
export {dump,restore,readStore} from './db/sqlite.mjs'

// 로컬 파일과 운영 전송 조각을 바꾸기 전에 수신기와 같은 기준으로 검사한다.
export function verifyTransfer(batch){
  try{
    checkBatch(batch)
    return batch.records.length
  }catch{
    // JSON 또는 URL 파싱 오류에는 공급자 원문이 포함될 수 있다.
    throw Error('교통 전송본 검증 실패 · 기존 자료를 유지합니다.')
  }
}
