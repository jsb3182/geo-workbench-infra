import test from 'node:test'
import assert from 'node:assert/strict'
import {delivery, rootPolicy} from '../scripts/deliver-java.mjs'

const base='https://gis.example.org', app='https://geo-workbench-33r.pages.dev'
const key='Qtest_'.repeat(8)
const cfg={API_COUNTRY:'KR',API_URL:base+'/api',JAVA_REVISION:'ab19'.repeat(10),
  JAVA_REGION:'ap-seoul-1',HOOK:base+'/ops/release#'+key}
const rules="/*\n  Content-Security-Policy: object-src 'none'\n/\n  Content-Security-Policy: connect-src 'self' "+base+"\n/guides/*\n  Content-Security-Policy: connect-src 'none'"
const cors={'access-control-allow-origin':app}

function fake({reject,version=cfg.JAVA_REVISION,point=[200000,600000]}={}){
  const seen=[]
  const request=async (address,options)=>{
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.equal(address.includes(key),false)
    seen.push(options.method+' '+new URL(address).pathname)
    if(address===base+'/ops/release'){
      assert.equal(options.headers.Authorization,'Bearer '+key)
      assert.deepEqual(JSON.parse(options.body),{revision:cfg.JAVA_REVISION})
      if(reject)return reject()
      return new Response(null,{status:202})
    }
    assert.equal(options.headers.Authorization,undefined)
    assert.equal(options.headers.Origin,app)
    if(address===base+'/api/health')return Response.json({profile:'web',database:true,sidecar:false,revision:version},{headers:cors})
    assert.equal(address,base+'/api/convert')
    if(options.method==='OPTIONS')return new Response(null,{headers:{...cors,
      'access-control-allow-methods':'GET,POST','access-control-allow-headers':'Content-Type'}})
    assert.deepEqual(JSON.parse(options.body),{from:4326,to:5186,points:[[127,38]]})
    return Response.json([point],{headers:cors})
  }
  return {request,seen}
}

test('서울·웹 정책·커밋·훅 중 하나라도 잘못되면 배포 요청 전 중단',async()=>{
  const {request,seen}=fake()
  assert.equal(await delivery({},'',request),'static')
  for(const override of [{API_COUNTRY:'JP'},{JAVA_REGION:'ap-chuncheon-1'},{JAVA_REVISION:'main'},
    {API_URL:''},{HOOK:''},{HOOK:base+'/api/health#'+key},{HOOK:'https://other.example.org/ops/release#'+key},
    {HOOK:base+'/ops/release?token='+key},{HOOK:base+'/ops/release#short'}]){
    await assert.rejects(delivery({...cfg,...override},rules,request))
  }
  for(const bad of [rules.replace(base,'https:'),rules.replace('/\n  Content-Security-Policy: connect','/other\n  Content-Security-Policy: connect'),rules.replace('object-src','default-src')])
    await assert.rejects(delivery(cfg,bad,request))
  assert.deepEqual(seen,[])
  assert.equal(rootPolicy(rules).includes("connect-src 'none'"),false)
})

test('운영 변수 유무에 관계없이 전체 Chrome 시험 후 API 빌드와 상태 대조를 진행한다',async()=>{
  const {readFileSync}=await import('node:fs')
  const flow=readFileSync(new URL('../.github/workflows/deploy-web.yml',import.meta.url),'utf8')
  const [build,publish]=flow.split('\n  publish:')
  assert.ok(build.includes('tests/deliver-java.test.mjs'))
  assert.ok(!build.match(/공개판 Chrome 회귀 시험\s+if:.*API_COUNTRY/))
  assert.ok(build.indexOf('npm test')>0&&build.indexOf('npm test')<build.indexOf('VITE_API_URL:'))
  assert.ok(build.indexOf('VITE_API_URL:')<build.indexOf('check-web-bundle.mjs web/dist'))
  const hook=publish.indexOf('node scripts/deliver-java.mjs')
  assert.ok(hook>publish.lastIndexOf('check-web-bundle.mjs dist'))
  assert.equal(publish.split('secrets.BACKEND_DEPLOY_HOOK').length,2)
  assert.ok(!publish.includes('curl -fsS --max-time 45 -X POST'))
  assert.ok(hook<publish.indexOf('pages deploy dist'))
  assert.ok(publish.indexOf('pages deploy dist')<publish.indexOf('node scripts/check-java-service.mjs'))
})

test('훅에만 인증하며 커밋·웹·DB·CORS·합성 변환을 순서대로 대조',async()=>{
  const {request,seen}=fake()
  await delivery(cfg,rules,request)
  assert.deepEqual(seen,['POST /ops/release','GET /api/health','OPTIONS /api/convert','POST /api/convert'])
  seen.length=0
  await delivery({...cfg,GITHUB_EVENT_NAME:'schedule'},rules,request)
  assert.deepEqual(seen,['GET /api/health','OPTIONS /api/convert','POST /api/convert'])
})

test('이전 이미지와 잘못된 결과는 불합격이며 상태 재시도 중에도 훅은 한 번뿐',async()=>{
  for(const options of [{version:'f'.repeat(40)},{point:[0,0]},{point:['200000',600000]}]){
    const {request,seen}=fake(options)
    await assert.rejects(delivery(cfg,rules,request,async()=>{}))
    assert.equal(seen.filter(v=>v==='POST /ops/release').length,1)
    assert.ok(seen.length<30)
  }
})

test('훅 리다이렉트·오류 응답·네트워크 실패는 재전송하거나 비밀값을 기록하지 않는다',async()=>{
  for(const reject of [()=>Response.redirect(base),()=>new Response(key,{status:500}),()=>{throw Error(key)}]){
    const {request,seen}=fake({reject})
    await assert.rejects(delivery(cfg,rules,request),e=>!e.message.includes(key))
    assert.deepEqual(seen,['POST /ops/release'])
  }
})
