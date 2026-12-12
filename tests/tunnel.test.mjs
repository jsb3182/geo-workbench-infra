import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'

// 실제 .env와 운영 환경변수는 사용하지 않는다. 컨테이너를 띄우지 않고 구성만 해석한다.
function config(...args){
  const env={COMPOSE_DISABLE_ENV_FILE:'1',TUNNEL_TOKEN:'test-connector',DB_PASSWORD:'test-db',
    VWORLD_KEY:'test-map',SENTRY_DSN:'test-dsn',LLM_URL:'http://test-model',GEOCODER_KR_URL:'http://test-geocoder'}
  for(const name of ['PATH','HOME','USERPROFILE','SystemRoot','LOCALAPPDATA','ProgramFiles','TEMP','TMP']){
    if(process.env[name])env[name]=process.env[name]
  }
  return JSON.parse(execFileSync('docker',['compose','-f','compose.yaml',...args,'config','--format','json'],
    {cwd:new URL('..',import.meta.url),env,encoding:'utf8'}))
}

test('기본 구성은 기존 업무 API와 모니터만 시작한다',()=>{
  const {services}=config()
  assert.deepEqual(Object.keys(services).sort(),['backend','uptime-kuma'])
  assert.equal(services.backend.environment.DB_PASSWORD,'test-db')
  for(const service of Object.values(services)){
    assert.equal(service.ports[0].host_ip,'127.0.0.1')
    assert.deepEqual(Object.keys(service.networks),['default'])
  }
})

const tunnel=config('--profile','tunnel')
const {cloudflared,'tunnel-demo':demo}=tunnel.services

test('터널 커넥터와 합성 예제는 업무망을 공유하지 않는다',()=>{
  assert.deepEqual(Object.keys(cloudflared.depends_on),['tunnel-demo'])
  assert.deepEqual(Object.keys(cloudflared.environment),['TUNNEL_TOKEN'])
  assert.equal(cloudflared.environment.TUNNEL_TOKEN,'test-connector')
  assert.deepEqual(Object.keys(cloudflared.networks).sort(),['demo-only','tunnel-egress'])
  assert.deepEqual(Object.keys(demo.networks),['demo-only'])
  assert.equal(tunnel.networks['demo-only'].internal,true)
  for(const name of ['backend','uptime-kuma']){
    assert.deepEqual(Object.keys(tunnel.services[name].networks),['default'])
  }
  for(const service of [demo,cloudflared]){
    for(const key of ['ports','volumes','volumes_from','secrets','env_file','extra_hosts','links','network_mode','privileged','build']){
      assert.equal(service[key],undefined,key)
    }
    assert.doesNotMatch(JSON.stringify(service),/test-(db|map|dsn|model|geocoder)|host\.docker\.internal/)
  }
})

test('합성 예제는 외부 리소스나 사용자 입력이 없는 정적 문서만 제공한다',()=>{
  assert.ok(demo)
  assert.equal(demo.environment,undefined)
  assert.equal(demo.depends_on,undefined)
  assert.equal(demo.read_only,true)
  assert.equal(demo.user,'65534:65534')
  assert.deepEqual(demo.command,['httpd','-f','-p','8080','-h','/www'])
  assert.equal(demo.configs.length,1)
  const [{source,target}]=demo.configs
  assert.equal(target,'/www/index.html')
  const html=tunnel.configs[source].content
  assert.match(html,/합성 필지/)
  assert.match(html,/default-src 'none'/)
  assert.doesNotMatch(html,/<(?:script|form|input|iframe|object|embed|link|base)\b|https?:|\/api\/|test-(connector|db|map|dsn|model|geocoder)/i)
})
