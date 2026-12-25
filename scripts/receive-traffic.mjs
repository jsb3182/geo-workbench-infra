import {writeRows} from './traffic-files.mjs'
import {packetFrom,unseal} from './traffic-packet.mjs'
import {checkBatch,openClient,connection,saveAndRead} from './traffic-postgres.mjs'
import {digest,reportTimes} from './traffic-proof.mjs'
import {jobs} from './traffic-model.mjs'
let stage='전송본 인증'
async function load(env){
  const batch=unseal(packetFrom(env),env.ITS_API_KEY?.trim())
  stage='전송 자료 형식'
  checkBatch(batch)
  reportTimes(batch,jobs)
  console.log('검증한 전송본 SHA-256',digest(batch))
  stage='서울 DB 연결 설정'
  const sql=await openClient(connection(env))
  try{
    stage='서울 PostGIS 연결·권한·저장 및 재조회'
    const data=await saveAndRead(sql,batch)
    console.log('서울 PostGIS 재조회 완료',data.records.length,'좌표',data.points,'변경',data.changed)
    return data
  }finally{await sql.end({timeout:3})}
}
try{
  const {records,attempts}=await load(process.env)
  stage='공개 자료 생성'
  const success=new Map(attempts.map(a=>[a.id,a.success]))
  const count=writeRows(records.map(row=>({...row,success:success.get(row.id)})),process.argv[2])
  console.log('공개 자료 생성',count)
}catch(error){
  // 드라이버 오류에는 SQL 인자나 접속 정보가 포함될 수 있다.
  const codes=['28P01','28000','42501','42P01','42883','23505','23514','57014','ECONNRESET',
    'SELF_SIGNED_CERT_IN_CHAIN','CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','CONNECT_TIMEOUT']
  console.error('교통 수신 중단 ·',stage,'· 이전 배포를 유지합니다.',codes.includes(error?.code)?error.code:'')
  process.exitCode=1
}
