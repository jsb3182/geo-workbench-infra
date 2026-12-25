import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {openClient} from '../scripts/db/access.mjs'

// tests/remote-db.test.mjs가 만든 격리 DB에서만 실행한다. 원격 주소를 인수로 받지 않는다.
const port=process.env.TEST_BOARD_PORT
assert.match(port??'',/^[0-9]{4,5}$/)
assert(process.env.TEST_BOARD_PASS)
const sql=await openClient({host:'127.0.0.1',port:+port,user:'postgres',password:process.env.TEST_BOARD_PASS,
  database:'gw_traffic_fixture',max:1,prepare:false,onnotice:()=>{}})
const read=path=>readFileSync(new URL('../supabase/'+path,import.meta.url),'utf8').replaceAll('\r','')
const source=read('functions/seoul-its/index.ts')
const claim=source.match(/const rows = await db`([^`]+)`/)[1]
const prepare=read('seoul-edge-trial.sql').replace(/^begin;\n/,'').replace(/\ncommit;\s*$/,'')
assert(!prepare.includes('commit;')&&!claim.includes('$'+'{'))
const rollback=new Error('시험 종료')
try{
  await assert.rejects(sql.begin(async tx=>{
    const [base]=await tx`select current_database() as db,inet_client_addr()::text as ip,
      (select count(*)::int from traffic_jobs.reader) as readers`
    assert.deepEqual({...base},{db:'gw_traffic_fixture',ip:'127.0.0.1/32',readers:1})
    await tx`create extension if not exists pgcrypto with schema extensions`
    await tx.unsafe(prepare)
    const [access]=await tx`select relrowsecurity as rls,has_table_privilege('anon',oid,'select') as exposed
      from pg_class where oid='traffic_jobs.edge_trial'::regclass`
    assert(access.rls&&!access.exposed)
    assert.equal((await tx.unsafe(claim)).length,1)
    assert.equal((await tx.unsafe(claim)).length,0)
    await tx.unsafe(prepare)
    await tx`update traffic_jobs.edge_trial set signature=decode('00','hex')`
    assert.equal((await tx.unsafe(claim)).length,0)
    for(const shift of [-5,480]){
      await tx`with t as (select floor(extract(epoch from clock_timestamp()))::bigint+${shift}::int as e)
        update traffic_jobs.edge_trial set expires=e,signature=extensions.hmac('seoul-its:probe:'||e,r.guard_hash,'sha256')
        from t cross join traffic_jobs.reader r`
      assert.equal((await tx.unsafe(claim)).length,0)
    }
    throw rollback
  }),error=>error===rollback)
  console.log('서울 함수 허용 시험 통과 · RLS, 1회 사용, 재사용, 잘못된 서명, 만료와 장기 허용 차단')
}finally{await sql.end({timeout:3})}
