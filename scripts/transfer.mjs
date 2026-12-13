import {brotliCompressSync,brotliDecompressSync,gunzipSync,constants} from 'node:zlib'
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'
import {jobs,valid} from './traffic-db.mjs'

// 인증키를 전송하지 않고, 매번 임의 salt와 전송 전용 용도로 새 키를 파생한다.
function derive(key,nonce){
  if(!/^[\da-f]{32}$/i.test(key))throw Error('ITS 설정 누락')
  return hkdfSync('sha256',Buffer.from(key,'hex'),nonce,'geo-workbench/traffic/v1',32)
}
export function seal(snapshot,key){
  const nonce=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',derive(key,nonce),nonce)
  const plain=JSON.stringify(snapshot)
  if(plain.includes(key))throw Error('인증 정보 포함')
  const body=Buffer.concat([cipher.update(brotliCompressSync(plain,{params:{[constants.BROTLI_PARAM_QUALITY]:6}})),cipher.final()])
  return Buffer.concat([nonce,cipher.getAuthTag(),body]).toString('base64')
}
export function unseal(packet,key){
  const data=Buffer.from(packet,'base64'),nonce=data.subarray(0,12)
  const cipher=createDecipheriv('aes-256-gcm',derive(key,nonce),nonce)
  cipher.setAuthTag(data.subarray(12,28))
  const plain=Buffer.concat([cipher.update(data.subarray(28)),cipher.final()])
  const decode=plain[0]===31&&plain[1]===139?gunzipSync:brotliDecompressSync
  return JSON.parse(decode(plain,{maxOutputLength:16*1024*1024}))
}
export function packetFrom(env){
  const n=Number(env.ITS_PARTS)
  if(!Number.isInteger(n)||n<1||n>32)throw Error('유효한 전송본 없음')
  return Array.from({length:n},(_,i)=>{
    const part=env['ITS_DATA_'+String(i).padStart(2,'0')]?.trim()
    if(!part)throw Error('전송본 조각 누락')
    return part
  }).join('')
}
export function dump(db){
  return {records:db.prepare('SELECT id,at,body FROM traffic_snapshot ORDER BY id').all(),
    stats:db.prepare('SELECT * FROM traffic_budget').all(),
    attempts:db.prepare('SELECT * FROM traffic_attempt').all()}
}
export function restore(db,{records,stats,attempts=[]}){
  const byId=new Map(jobs.map(job=>[job.id,job]))
  const row=db.prepare(`INSERT INTO traffic_snapshot VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET at=excluded.at,body=excluded.body WHERE excluded.at>traffic_snapshot.at`)
  const attempted=db.prepare(`INSERT INTO traffic_attempt VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET attempted=excluded.attempted,success=excluded.success WHERE excluded.attempted>traffic_attempt.attempted`)
  const budget=db.prepare(`INSERT INTO traffic_budget VALUES(?,?,?)
    ON CONFLICT(month,layer) DO UPDATE SET calls=max(calls,excluded.calls)`)
  db.exec('BEGIN IMMEDIATE')
  try{
    for(const r of records){
      const job=byId.get(r.id)
      if(!job||!Number.isSafeInteger(r.at)||r.at>Date.now()+300000||!valid(job,JSON.parse(r.body)))throw Error('저장본 오류')
      row.run(r.id,r.at,r.body)
      attempted.run(r.id,r.at,1)
    }
    for(const a of attempts){
      if(!byId.has(a.id)||!Number.isSafeInteger(a.attempted))throw Error('수집 이력 오류')
      attempted.run(a.id,a.attempted,a.success)
    }
    for(const b of stats){
      if(!/^\d{4}-\d\d$/.test(b.month)||!Number.isInteger(b.calls)||b.calls<0||b.calls>900)throw Error('사용량 오류')
      budget.run(b.month,b.layer,b.calls)
    }
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
}
