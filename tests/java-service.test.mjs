import test from 'node:test'
import assert from 'node:assert/strict'
import {verifyJava, checkConnectPolicy} from '../scripts/check-java-service.mjs'

const site='https://geo-workbench-33r.pages.dev'
const api='https://gis.example.org/api'
const config={API_URL:api,API_COUNTRY:'KR'}
const good={profile:'web',database:true,sidecar:false}
const cors={'access-control-allow-origin':site}
const policy="frame-ancestors 'self', connect-src 'self' https://gis.example.org; object-src 'none'"

function server({health=good,allow=site,post=true,redirect=false}={}){
  return async(url,options)=>{
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.Origin,site)
    if(url===api+'/health'){
      assert.equal(options.method,'GET')
      if(redirect)return Response.redirect(site)
      return Response.json(health,{headers:{'access-control-allow-origin':allow}})
    }
    assert.equal(url,api+'/convert')
    assert.equal(options.method,'OPTIONS')
    assert.equal(options.headers['Access-Control-Request-Method'],'POST')
    assert.equal(options.headers['Access-Control-Request-Headers'],'content-type')
    return new Response(null,{status:204,headers:{...cors,
      'access-control-allow-methods':post?'POST,GET':'GET',
      'access-control-allow-headers':'Content-Type'}})
  }
}

test('국내 서버 주소와 국가가 명확하지 않으면 통신하지 않는다',async()=>{
  let count=0
  for(const bad of [{},{...config,API_COUNTRY:'US'},...['http://gis.example.org/api',
    'https://name@gis.example.org/api','https://gis.example.org/api?q=a','https://gis.example.org/api#x',
    'https://127.0.0.1/api','https://localhost/api','https://gis.example.org/foo/../api',
    'https://gis.example.org/functions/v1/api',site+'/api'].map(API_URL=>({...config,API_URL}))]){
    await assert.rejects(verifyJava(bad,policy,()=>{count++}))
  }
  assert.equal(count,0)
})

test('실제 정책은 모든 적용 정책에서 승인한 출처를 정확히 허용해야 한다',()=>{
  checkConnectPolicy(policy,new URL(api).origin)
  checkConnectPolicy(policy.replace('https://gis.example.org','https://*.vworld.kr https://gis.example.org'),new URL(api).origin)
  for(const p of ["connect-src 'self'",'connect-src *','connect-src https:',policy.replace('example.org','example.org.other'),
      "connect-src https://gis.example.org.evil.invalid",policy+", default-src 'self'",
      "connect-src 'none'; connect-src https://gis.example.org",'']){
    assert.throws(()=>checkConnectPolicy(p,new URL(api).origin))
  }
})

test('상태 함수만 성공하거나 로컬 모드이면 Java 운영으로 판정하지 않는다',async()=>{
  for(const health of [{database:true},{...good,profile:'local'},{...good,database:false},
    {...good,sidecar:true},{...good,database:'true'}]){
    await assert.rejects(verifyJava(config,policy,server({health})))
  }
})

test('다른 출처 허용·리다이렉트·변환 사전요청 차단을 구분한다',async()=>{
  for(const opt of [{allow:'*'},{allow:'https://other.invalid'},{redirect:true},{post:false}]){
    await assert.rejects(verifyJava(config,policy,server(opt)))
  }
})

test('공개 주소로 상태와 CORS 사전요청만 보내고 운영 데이터를 쓰지 않는다',async()=>{
  let calls=0
  const stub=server()
  await verifyJava(config,policy,(url,opts)=>{calls++;return stub(url,opts)})
  assert.equal(calls,2)
})
