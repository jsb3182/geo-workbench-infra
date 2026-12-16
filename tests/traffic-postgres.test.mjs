import {rootCertificates} from 'node:tls'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,existsSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {dump,seal,unseal} from '../scripts/transfer.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {jobs,zones,writeRows,openStore,runBatch} from '../scripts/traffic-db.mjs'
import {openClient,checkBatch,connection,saveAndRead} from '../scripts/traffic-postgres.mjs'

const time=Date.now()-60000
const sample=job=>{
  if(job.layer==='forecast')return {date:'20261213',hour:'18',main:null,detour:null}
  if(job.layer==='flow')return {area:zones[job.code][0],count:0,items:[]}
  if(job.layer==='event')return {items:[]}
  if(job.layer==='safe')return {items:[{kind:'safe',x:127,y:37,name:'주의',detail:'',id:'safe:0'}]}
  return {items:[{kind:'camera',x:129.1,y:35.2,name:'검증',id:'camera:0'}]}
}
function batch(){
  return {
    records:jobs.map(job=>({id:job.id,at:time,body:JSON.stringify(sample(job))})),
    attempts:jobs.map(job=>({id:job.id,attempted:time,success:1})),
    stats:[...new Set(jobs.map(job=>job.layer))].map(layer=>({month:'2026-12',layer,calls:2}))
  }
}
test('기존 수집기에서 내보낸 전송본을 운영 PostGIS 형식으로 검증한다',async t=>{
  const db=openStore(':memory:')
  t.after(()=>db.close())
  const result=await runBatch(db,time,sample)
  assert.deepEqual(result,{saved:167,failed:0,limited:0})
  const key=crypto.randomUUID().replaceAll('-','')
  const received=unseal(seal(dump(db),key),key)
  checkBatch(received)
  assert.equal(received.records.length,167)
  assert.equal(received.attempts.length,167)
  assert.equal(received.stats.find(row=>row.layer==='camera').calls,2)
})

test('서울 세션 풀러와 전용 계정만 허용하며 연결 정보 일부 누락 시 중단',()=>{
  const host='aws-1-ap-northeast-2.pooler.supabase.com'
  const env={TRAFFIC_DB_CA:rootCertificates[0],TRAFFIC_POOL_HOST:host,SEOUL_HEALTH_PROJECT:'a'.repeat(20),TRAFFIC_DB_PASSWORD:crypto.randomUUID()}
  assert.equal(connection(env).ssl.rejectUnauthorized,true)
  assert.equal(connection(env).ssl.ca,env.TRAFFIC_DB_CA)
  assert.throws(()=>connection({...env,TRAFFIC_DB_CA:''}))
  assert.throws(()=>connection({...env,TRAFFIC_DB_CA:'손상된 인증서'}))
  assert.equal(connection(env).user,'geo_traffic_sync.'+env.SEOUL_HEALTH_PROJECT)
  for(const value of ['',host+'.example.org',host+':6543','aws-1-us-west-1.pooler.supabase.com']){
    assert.throws(()=>connection({...env,TRAFFIC_POOL_HOST:value}))
  }
  assert.throws(()=>connection({...env,TRAFFIC_DB_PASSWORD:''}))
  assert.throws(()=>connection({...env,SEOUL_HEALTH_PROJECT:'postgres'}))
})
test('전국 167개 구분과 수집 시도·사용량이 온전한 자료만 허용',()=>{
  checkBatch(batch())
  for(const mutate of [
    b=>b.records.pop(),b=>b.records[0]=b.records[1],b=>b.records[3].at=Date.now()+360000,
    b=>b.attempts.pop(),b=>b.attempts[0].success=3,b=>b.stats[0].layer='invalid',
    b=>b.stats[0].calls=901,b=>b.stats[0].month='2026-13',
    b=>b.records[0].body='{"items":[],"token":"test"}',
    b=>b.records[2].body=b.records[2].body.replace('129.1','-70'),
    b=>b.records[2].body=b.records[2].body.replace('"검증"','"검증","url":"https://example.org"'),
    b=>b.records[3].body='{"area":"잘못된 위치","items":[],"count":0}'
  ]){
    const bad=batch()
    mutate(bad)
    assert.throws(()=>checkBatch(bad))
  }
})

test('DB 설정이 전부 또는 일부 없으면 공개 파일 생성 차단·비밀값 비노출',t=>{
  const dir=mkdtempSync(join(tmpdir(),'postgis-export-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const key=crypto.randomUUID().replaceAll('-','')
  const secret=crypto.randomUUID()
  const env={ITS_API_KEY:key,ITS_PARTS:'1',ITS_DATA_00:seal(batch(),key),SystemRoot:process.env.SystemRoot||''}
  function run(extra){
    return spawnSync(process.execPath,['--disable-warning=ExperimentalWarning','scripts/receive-traffic.mjs',join(dir,'data')],
      {env:{...env,...extra},encoding:'utf8',windowsHide:true})
  }
  for(const extra of [{},{TRAFFIC_DB_REQUIRED:'false'},{TRAFFIC_DB_REQUIRED:'true'},{TRAFFIC_DB_PASSWORD:secret},{TRAFFIC_POOL_HOST:'example.org'}]){
    const result=run(extra)
    assert.equal(result.status,1)
    assert.doesNotMatch(result.stdout+result.stderr,new RegExp(key+'|'+secret))
    assert.equal(existsSync(join(dir,'data')),false)
  }
})

test('전국 레이어 607개 출력과 소통 수집 시각·이전 자료 표시 보존',t=>{
  const dir=mkdtempSync(join(tmpdir(),'postgis-format-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const rows=batch().records.map(r=>({...r,success:r.id==='flow-jeju'?0:1}))
  assert.equal(writeRows(rows,join(dir,'data')),167)
  assert.equal(readdirSync(join(dir,'data')).length,607)
  const output=JSON.parse(readFileSync(join(dir,'data','flow-jeju.json'),'utf8'))
  assert.deepEqual(output,{area:'제주',count:0,items:[],at:time,previous:true})
})

// 외부 DB로 시험 자료가 나가지 않도록 별도 로컬 클러스터에만 연결한다.
test('PostGIS 재적재·구본·동일 시각 충돌·빈 레이어와 접근 제한', {skip:!process.env.TEST_TRAFFIC_PORT},async t=>{
  const sql=await openClient({host:'127.0.0.1',port:Number(process.env.TEST_TRAFFIC_PORT),database:'postgres',
    user:'geo_traffic_sync',password:process.env.TEST_TRAFFIC_PASS,max:1})
  t.after(()=>sql.end())
  const source=batch()
  for(let i=0;i<2;i++){
    const snapshot=await saveAndRead(sql,source)
    assert.equal(snapshot.records.length,167)
    assert.equal(snapshot.points,2)
    assert.equal(snapshot.changed,i===0?167:0)
  }
  const [r]=await sql`select st_srid(geom) as srid,st_x(geom) as x from traffic_private.point where layer='camera'`
  assert.equal(r.srid,4326)
  assert.equal(r.x,129.1)
  const updated=batch()
  updated.records[1].body='{"items":[]}'
  await assert.rejects(saveAndRead(sql,updated))
  assert.equal((await saveAndRead(sql,source)).points,2)
  updated.records[1].at+=5000
  updated.attempts[1].attempted+=5000
  updated.attempts[0].attempted+=10000
  updated.attempts[0].success=0
  updated.stats[0].calls++
  assert.equal((await saveAndRead(sql,updated)).points,1)
  const latest=await saveAndRead(sql,source)
  assert.equal(latest.points,1)
  assert.equal(latest.stats.find(b=>b.layer==='event').calls,3)
  assert.equal(latest.attempts.find(a=>a.id==='event').success,0)
  await sql`delete from traffic_private.point where layer='camera'`
  await assert.rejects(saveAndRead(sql,source))
  // 같은 시각의 재전송은 손상된 좌표를 덮지 않는다. 다음 정상 확인으로 누락만 보충한다.
  const camera=updated.records.find(row=>row.id==='camera')
  const attempt=updated.attempts.find(row=>row.id==='camera')
  const refresh=async items=>{
    camera.at+=1000
    attempt.attempted=camera.at
    camera.body=JSON.stringify({items})
    return saveAndRead(sql,updated)
  }
  const point=async id=>{
    const [row]=await sql`select ctid::text as version,st_x(geom) as x from traffic_private.point
      where layer='camera' and feature_id=${id}`
    return row
  }
  const first=JSON.parse(camera.body).items[0]
  const repaired=await refresh([first])
  assert.equal(repaired.changed,0)
  assert.equal(repaired.points,1)
  const original=await point(first.id)
  const checked=await refresh([Object.fromEntries(Object.entries(first).reverse())])
  assert.equal(checked.changed,0)
  assert.equal(checked.records.find(row=>row.id==='camera').at,camera.at)
  assert.deepEqual(await point(first.id),original)
  const renamed={...first,name:'수정'},second={...first,id:'camera:1',x:128}
  assert.equal((await refresh([renamed,second])).changed,1)
  assert.deepEqual(await point(first.id),original)
  assert.equal((await point(second.id)).x,128)
  assert.equal((await refresh([renamed,{...second,x:127}])).changed,1)
  assert.deepEqual(await point(first.id),original)
  assert.equal((await point(second.id)).x,127)
  assert.equal((await refresh([renamed])).points,1)
  assert.equal(await point(second.id),undefined)
  assert.deepEqual(await point(first.id),original)
  // 다수의 점을 유지하면서 한 지점만 이동한다.
  const many=Array.from({length:4096},(_,index)=>({...first,id:'camera:'+index,x:126+index/1000}))
  assert.equal((await refresh(many)).points,many.length)
  const retained=await point(many[1].id)
  many[0].x=125
  assert.equal((await refresh(many)).changed,1)
  assert.deepEqual(await point(many[1].id),retained)
  assert.equal((await point(many[0].id)).x,125)
  await assert.rejects(sql`delete from traffic_private.snapshot`)
  await assert.rejects(sql`create table traffic_private.forbidden(id int)`)
  const [rights]=await sql`select has_schema_privilege('anon','traffic_private','usage') as anon,
    has_schema_privilege('authenticated','traffic_private','usage') as auth,
    has_schema_privilege('service_role','traffic_private','usage') as service,
    (select bool_and(relrowsecurity) from pg_class where relnamespace='traffic_private'::regnamespace and relkind='r') as rls`
  assert.deepEqual({...rights},{anon:false,auth:false,service:false,rls:true})
  const grants=await sql`select relname as name,
    has_table_privilege(oid,'UPDATE') as editable,has_table_privilege(oid,'DELETE') as removable
    from pg_class where relnamespace='traffic_private'::regnamespace and relkind='r' order by relname`
  assert.deepEqual(grants.map(row=>[row.name,row.editable,row.removable]),[
    ['attempt',true,false],['budget',true,false],['point',false,true],['snapshot',true,false]
  ])
})
