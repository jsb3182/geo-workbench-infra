import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from '../functions/map-config.js'

const origin='https://geo-workbench-33r.pages.dev'
const browser={'sec-fetch-site':'same-origin','x-map-client':'geo-workbench',referer:origin+'/'}
const sample=crypto.randomUUID()
function call(host=origin,headers=browser,method='GET',key=sample){
  return onRequest({request:new Request(host+'/map-config',{method,headers}),env:{VWORLD_MAP_KEY:key}})
}

test('등록한 운영 도메인만 브라우저용 키를 받는다',async()=>{
  const result=call()
  assert.equal(result.status,200)
  assert.equal(result.headers.get('Cache-Control'),'private, no-store')
  assert.equal(result.headers.get('Access-Control-Allow-Origin'),null)
  assert.deepEqual(await result.json(),{key:sample})
})

test('미리보기·외부 출처·직접 접근·잘못된 요청에 키를 보내지 않는다',async()=>{
  for(const result of [call('https://preview.geo-workbench-33r.pages.dev'),call(origin,{}),
    call(origin,{...browser,referer:'https://example.org/'}),call(origin,{...browser,'sec-fetch-site':'cross-site'}),
    call(origin,browser,'POST'),call(origin,browser,'GET','')]){
    assert.notEqual(result.status,200)
    assert.equal((await result.text()).includes(sample),false)
  }
})
