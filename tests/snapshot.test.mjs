import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from '../functions/map-layers.js'
import {onRequest as flow} from '../functions/traffic.js'
const root='https://geo-workbench-33r.pages.dev'
const headers={'sec-fetch-site':'same-origin','x-map-client':'geo-workbench',referer:root+'/'}
const paths=[]
const env={ASSETS:{fetch:async r=>{
  paths.push(new URL(r.url).pathname)
  return Response.json({items:[],at:Date.now()})
}}}
const get=(p,h=headers,ctx=env)=> (p.startsWith('/traffic')?flow:onRequest)({request:new Request(root+p,{headers:h}),env:ctx})
test('고정 권역만 허용하고 임의 좌표와 외부 요청은 읽기 전에 차단',async()=>{
  for(const p of ['/map-layers?layer=safe&tile=221','/map-layers?layer=event&lon=127','/traffic?zone=seoul&extra=1','/traffic?zone=toString','/map-layers?layer=forecast&section=6801'])
    assert.equal((await get(p)).status,404)
  assert.equal((await get('/traffic?zone=seoul',{})).status,404)
  assert.deepEqual(paths,[])
})
test('운영 조회 함수는 키 없이 DB에서 내보낸 결과만 읽는다',async t=>{
  const http=t.mock.method(globalThis,'fetch',async()=>{throw Error()})
  for(const p of ['/traffic?zone=seoul','/map-layers?layer=event','/map-layers?layer=safe&tile=159','/map-layers?layer=camera&tile=159','/map-layers?layer=forecast&section=1']){
    const r=await get(p)
    assert.equal(r.status,200)
    assert.ok((await r.json()).at)
  }
  assert.equal(http.mock.callCount(),0)
  assert.deepEqual(paths,['flow-seoul','event','safe-159','camera-159','forecast-1'].map(k=>'/traffic-data/'+k+'.json'))
})
test('누락 파일과 폴백 HTML은 빈 통계가 아니라 서비스 장애로 처리',async()=>{
  const e={ASSETS:{fetch:async()=>new Response('<html>')}}
  assert.equal((await get('/map-layers?layer=event',headers,e)).status,503)
})

test('같은 수집본에만 304를 반환하고 동일 시각의 상태·내용 변경을 전달',async()=>{
  const p='/map-layers?layer=event'
  let data={at:123,previous:false,items:[]}
  const ctx={ASSETS:{fetch:async request=>{
    assert.equal(request.headers.get('if-none-match'),null)
    return Response.json(data)
  }}}
  const first=await get(p,headers,ctx)
  const tag=first.headers.get('etag')
  assert.match(tag,/^W\/"[a-f0-9]{64}"$/)
  const check={...headers,'if-none-match':'"other", '+tag.slice(2)}
  const same=await get(p,check,ctx)
  assert.equal(same.status,304)
  assert.equal(same.body,null)
  assert.equal(same.headers.get('etag'),tag)
  assert.equal(same.headers.get('cache-control'),'private, no-store')
  assert.equal(same.headers.get('cross-origin-resource-policy'),'same-origin')
  for(const change of [{previous:true},{items:[{id:1}]},{at:124}]){
    data={...data,...change}
    const changed=await get(p,check,ctx)
    assert.equal(changed.status,200)
    assert.notEqual(changed.headers.get('etag'),tag)
    assert.deepEqual(await changed.json(),data)
    check['if-none-match']=changed.headers.get('etag')
  }
})
test('조건부 요청도 같은 출처 검증과 파일 상태 확인을 통과해야 한다',async()=>{
  const p='/traffic?zone=seoul'
  const check={'if-none-match':'W/"asset-1"'}
  let reads=0
  const ctx={ASSETS:{fetch:async()=>{
    reads++
    return Response.json({at:123,items:[]},{headers:{etag:'"asset-1"'}})
  }}}
  assert.equal((await get(p,check,ctx)).status,404)
  assert.equal(reads,0)
  assert.equal((await get(p,{...headers,...check},ctx)).status,304)
  assert.equal(reads,1)
  for(const status of [200,404,503]){
    const bad={ASSETS:{fetch:async()=>new Response('html',{status,headers:{etag:'"asset-1"'}})}}
    const response=await get(p,{...headers,...check},bad)
    assert.equal(response.status,503)
    assert.equal(response.headers.get('etag'),null)
  }
})
