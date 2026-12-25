import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {provision} from '../scripts/provision-traffic.mjs'
import {mapGuard} from '../scripts/remote-row.mjs'
import {openClient} from '../scripts/db/access.mjs'
import {checkBody} from '../scripts/traffic-model.mjs'

const port=process.env.TEST_BOARD_PORT
test('임시 DB에서 전용 역할의 최초 등록과 실제 예약 절차, 대형 응답과 유출 방지 확인',{skip:!port},async t=>{
  assert.match(port,/^[0-9]{1,5}$/)
  const db={host:'127.0.0.1',port:+port,database:'gw_traffic_fixture',max:1,prepare:false,onnotice:()=>{}}
  const env={GITHUB_REPOSITORY:'jsb3182/geo-workbench-infra',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
    SEOUL_HEALTH_PROJECT:'zuthutyiuxhrduypdiay',ITS_API_KEY:randomBytes(16).toString('hex'),BOARD_GATE:randomBytes(32).toString('hex')}
  const options=()=>({...db,user:'geo_traffic_sync',password:process.env.TEST_TRAFFIC_PASS})
  const sql=await openClient({...db,user:'postgres',password:process.env.TEST_BOARD_PASS})
  t.after(()=>sql.end({timeout:2}))
  await provision(env,openClient,options)
  await assert.rejects(provision(env,openClient,options),e=>e.code==='42501')
  const token=await mapGuard(env.BOARD_GATE)
  const no=await sql`select board_api.gw_traffic(${env.BOARD_GATE}::text,'versions') as bad`
  assert.equal(no[0].bad,null)
  const now=Date.now()
  await sql`insert into traffic_private.snapshot select id,${now}::bigint-case when id='event' then 4000000 else 0 end,'{"items":[]}' from traffic_jobs.catalog`
  await sql`insert into traffic_private.attempt select id,at,1 from traffic_private.snapshot`
  await sql`select set_config('test.fixture','{"header":{"resultCode":0},"body":{"totalCount":1,"items":[{"coordX":127,"coordY":37,"eventType":"사고"}]}}',false)`
  await sql`select set_config('test.probe','503',false)`
  await sql.unsafe('call traffic_jobs.tick()')
  const [pending]=await sql`select (select count(*)::int from traffic_private.budget) as consumed,checked_at::float8 as at,reachable from traffic_jobs.link`
  assert.equal(pending.consumed,0)
  assert.equal(pending.reachable,false)
  assert(pending.at>=now)
  const [before]=await sql`select board_api.gw_traffic(${token}::text,'versions') as meta, board_api.gw_traffic(${token}::text,'event') as detail`
  assert.deepEqual(before.meta.event,[now-4000000,true])
  assert.equal(before.meta.safe[1],false)
  assert.equal(before.detail.previous,true)
  assert.equal(before.detail.at,before.meta.event[0])
  await sql`select set_config('test.probe','401',false)`
  await sql.unsafe('call traffic_jobs.tick()')
  const [wait]=await sql`select reachable from traffic_jobs.link`
  assert.equal(wait.reachable,false)
  await sql`update traffic_jobs.link set checked_at=checked_at-3600000`
  await sql.unsafe('call traffic_jobs.tick()')
  const [a]=await sql`select board_api.gw_traffic(${token}::text,'event') as result`
  assert.equal(a.result.previous,false)
  assert.equal(a.result.items[0].kind,'accident')
  await sql`update traffic_private.snapshot set at=at-90000000 where id='camera'`
  await sql`update traffic_private.attempt set attempted=attempted-90000000 where id='camera'`
  await sql`select set_config('test.fixture',jsonb_build_object('response',jsonb_build_object('data',jsonb_agg(
    jsonb_build_object('coordx',127+i/100000.0,'coordy',37,'cctvname','검증'||i))))::text,false) from generate_series(1,14000) i`
  await sql.unsafe('call traffic_jobs.tick()')
  const [c]=await sql`select body, (select count(*)::int from traffic_private.point where layer='camera') as n from traffic_private.snapshot where id='camera'`
  checkBody({layer:'camera'},c.body)
  assert.equal(c.n,14000)
  await sql`update traffic_private.snapshot set at=at-90000000 where id='safe'`
  await sql`update traffic_private.attempt set attempted=attempted-90000000 where id='safe'`
  await sql`select set_config('test.fixture','{"header":{"resultCode":0},"body":{"totalCount":1,"items":[]}}',false)`
  await assert.rejects(sql.unsafe('call traffic_jobs.tick()'),e=>e.message.includes('기존 수집본 유지'))
  const [old]=await sql`select calls,success from traffic_private.attempt a join traffic_private.budget b on a.id=b.layer where id='safe'`
  assert.equal(old.success,0)
  assert.equal(old.calls,1)
  await sql.unsafe('call traffic_jobs.tick()')
  const [count]=await sql`select calls from traffic_private.budget where layer='safe'`
  assert.equal(count.calls,1)
  const [snap]=await sql.begin(async tx=>{
    await tx`set local role anon`
    return tx`select board_api.gw_traffic(${token}::text,'versions') as v`
  })
  assert.equal(snap.v.safe[1],true)
  await assert.rejects(sql.begin(async tx=>{
    await tx`set local role anon`
    return tx`select count(*) from traffic_private.point`
  }),e=>e.code==='42501')
})
