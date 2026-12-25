import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {openStore,runBatch,zones} from '../scripts/traffic-db.mjs'
import {dump,seal,unseal,restore,packetFrom,packetParts} from '../scripts/transfer.mjs'
const key=crypto.randomUUID().replaceAll('-','')
test('교통 수신 실패 단계만 남기고 전송 내용과 키는 기록하지 않는다',()=>{
  const path=fileURLToPath(new URL('../scripts/receive-traffic.mjs',import.meta.url))
  for(const [part,step] of [['시험용_손상된_전송본','전송본 인증'],[seal({records:[]},key),'전송 자료 형식']]){
    const result=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',path],{
      encoding:'utf8',env:{ITS_API_KEY:key,ITS_PARTS:'1',ITS_DATA_00:part}
    })
    assert.equal(result.status,1)
    assert.ok(result.stderr.includes(step))
    for(const value of [part,key])assert.ok(!(result.stdout+result.stderr).includes(value))
  }
})

test('암호화 조각 32개까지는 손실 없이 전송하고 초과하면 교체 전에 중단한다',()=>{
  const max='a'.repeat(44000*32)
  const parts=packetParts(max)
  assert.equal(parts.length,32)
  assert.equal(parts.join(''),max)
  assert.throws(()=>packetParts(max+'a'),/용량 초과/)
  assert.throws(()=>packetParts(''))
})

const at=Date.now()
const rows={records:[{id:'event',at,body:'{"items":[]}'}],stats:[]}
test('전송본 위변조, 다른 키, 조각 누락을 모두 차단',()=>{
  const packet=seal(rows,key)
  assert.deepEqual(unseal(packet,key),rows)
  assert.throws(()=>unseal(packet,'0'.repeat(32)))
  const bytes=Buffer.from(packet,'base64')
  bytes[3]^=2
  assert.throws(()=>unseal(bytes.toString('base64'),key))
  assert.throws(()=>packetFrom({ITS_PARTS:'2',ITS_DATA_00:packet}))
  assert.equal(packetFrom({ITS_PARTS:'1',ITS_DATA_00:packet,ITS_DATA_01:'이전 조각'}),packet)
})
test('저장본 복원은 원자적으로 수행하고 오래된 전송본 재적용 방지',t=>{
  const db=openStore(':memory:')
  t.after(()=>db.close())
  assert.throws(()=>restore(db,{...rows,records:[...rows.records,{...rows.records[0],id:'../other'}]}))
  assert.equal(db.prepare('select count(*) n from traffic_snapshot').get().n,0)
  restore(db,rows)
  restore(db,{...rows,records:[{...rows.records[0],at:at-1}]})
  assert.equal(db.prepare('select at from traffic_snapshot').get().at,at)
})

test('불완전한 수집본으로 전송 파일이나 배포 조각을 교체하지 않는다',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'traffic-transfer-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const dbPath=join(dir,'synthetic.sqlite'),target=join(dir,'transfer.bin')
  const db=openStore(dbPath)
  try{
    await runBatch(db,at,async job=>{
      if(job.layer==='forecast')return {date:'20261213',hour:'18',main:null,detour:null}
      if(job.layer==='flow')return {area:zones[job.code][0],count:0,items:[]}
      if(job.layer==='camera')return {items:[{id:'camera:0',kind:'camera',name:'검사',x:127,y:37}]}
      return {items:[]}
    })
    const full=dump(db)
    const previous=seal(full,key)
    const incoming=join(dir,'incoming.bin')
    writeFileSync(target,previous)
    // 시험 시각을 고정하고 외부 프로세스를 차단해 실제 수집 및 전송을 방지한다.
    const preload='data:text/javascript,'+encodeURIComponent(`Date.now=()=>${at};globalThis.fetch=()=>{throw Error()}`)
    function run(script,...args){
      const path=fileURLToPath(new URL('../scripts/'+script+'.mjs',import.meta.url))
      return spawnSync(process.execPath,['--disable-warning=ExperimentalWarning','--permission','--allow-fs-read=*',
        '--allow-fs-write='+dir,'--import',preload,path,...args],{encoding:'utf8',env:{ITS_API_KEY:key,SystemRoot:process.env.SystemRoot||''}})
    }
    // 확인 전용 실행은 외부 프로세스 없이 기존 DB와 전송본을 대조해야 한다.
    const check=()=>run('send-traffic',target,'--store',dbPath,'--verify-only')
    const valid=check()
    assert.equal(valid.status,0)
    assert.match(valid.stdout,/일치 167/)
    db.exec("UPDATE traffic_budget SET calls=calls+1 WHERE layer='flow'")
    const mismatch=check()
    assert.equal(mismatch.status,1)
    assert.match(mismatch.stderr,/기존 DB와 전송본이 일치하지 않습니다/)
    assert.ok(!(mismatch.stdout+mismatch.stderr).includes(key))
    db.exec("UPDATE traffic_budget SET calls=calls-1 WHERE layer='flow'")
    const absent=join(dir,'absent.sqlite')
    const missing=run('refresh-traffic',absent,target)
    assert.equal(missing.status,1)
    assert.equal(existsSync(absent),false)
    assert.equal(readFileSync(target,'utf8'),previous)
    // 잘못된 167건과 누락된 166건 모두 운영 수신기가 거부한다.
    for(const alter of [
      "update traffic_snapshot set body='{\"items\":[]}' where id='camera'",
      "update traffic_attempt set success=0 where id='camera';delete from traffic_snapshot where id='camera'"
    ]){
      db.exec(alter)
      const rejected=seal(dump(db),key)
      writeFileSync(incoming,rejected)
      for(const result of [run('refresh-traffic',dbPath,target),run('send-traffic',incoming,'--publish')]){
        assert.equal(result.status,1)
        assert.match(result.stderr,/전송본 검증 실패/)
        for(const secret of [key,rejected])assert.ok(!(result.stdout+result.stderr).includes(secret))
      }
      assert.equal(readFileSync(target,'utf8'),previous)
      assert.equal(existsSync(target+'.tmp'),false)
    }
    restore(db,full)
    const ok=run('refresh-traffic',dbPath,target)
    assert.equal(ok.status,0)
    assert.equal(unseal(readFileSync(target,'utf8'),key).records.length,167)
  }finally{db.close()}
})
