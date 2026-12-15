import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')

// 국내 수집용 SQLite와 ITS 호출기 없이 운영 수신 단계까지 도달하는지 실제 진입점에서 확인한다.
test('운영 수신은 SQLite가 없어도 전송본 인증부터 실행한다',()=>{
  const entry=fileURLToPath(new URL('../scripts/receive-traffic.mjs',import.meta.url))
  const run=spawnSync(process.execPath,['--no-experimental-sqlite',entry],
    {env:{SystemRoot:process.env.SystemRoot||''},encoding:'utf8',windowsHide:true})
  assert.equal(run.status,1)
  assert.match(run.stderr,/교통 수신 중단 · 전송본 인증/)
  assert.doesNotMatch(run.stderr,/node:sqlite|ERR_UNKNOWN_BUILTIN_MODULE/)
})

test('전송·수집·게시 진입점은 SQL 또는 연결 설정을 직접 소유하지 않는다',()=>{
  for(const name of ['receive-traffic','refresh-traffic','send-traffic','traffic-db','traffic-postgres','transfer']){
    assert.doesNotMatch(source('scripts/'+name+'.mjs'),
      /node:sqlite|\.prepare\(|traffic_private\.|TRAFFIC_POOL_HOST|TRAFFIC_DB_PASSWORD|TRAFFIC_DB_CA/,name)
  }
  for(const file of ['functions/traffic.js','functions/map-layers.js','scripts/read-traffic.mjs','scripts/traffic-keys.mjs']){
    assert.doesNotMatch(source(file),/scripts\/db\/|\.\/db\/|TRAFFIC_DB_|node:sqlite|ITS_API_KEY|postgres/,file)
  }
})

test('서울 상태 확인 라우터는 DB 접속 정보와 질의를 분리한다',()=>{
  const route=source('supabase/functions/api/index.ts')
  assert.doesNotMatch(route,/SUPABASE_DB_URL|DB_ROOT_CERT|pg_extension|npm:postgres/)
  const db=source('supabase/functions/api/database.ts')
  assert.doesNotMatch(db,/Deno\.serve|new Response\(|Response\.json\(/)
  assert.match(db,/pg_extension/)
  assert.match(db,/public\.geo_features/)
})
