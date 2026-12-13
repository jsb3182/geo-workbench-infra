import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from '../functions/traffic.js'
const origin='https://geo-workbench-33r.pages.dev'
const headers={'sec-fetch-site':'same-origin','x-map-client':'geo-workbench',referer:origin+'/'}
const key=crypto.randomUUID().replaceAll('-','')
const call=(path,options={headers})=>onRequest({request:new Request(origin+'/traffic'+path,options),env:{ITS_API_KEY:key}})
test('고정 지역만 받고 키를 노출하지 않는다',async()=>{
  for(const [path,opts] of [['?zone=seoul&lon=1'],['?zone=seoul',{}],['?zone=seoul',{headers,method:'POST'}],['?zone=unknown']]){
    const result=await call(path,opts)
    assert.equal(result.status,404)
  }
})
test('제공 항목 제한과 지역별 캐시',async t=>{
  const cache=new Map()
  globalThis.caches={default:{match:k=>cache.get(k.url)?.clone(),put:async(k,v)=>cache.set(k.url,v)}}
  const api=t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(new URL(url).host,'openapi.its.go.kr:9443')
    return Response.json({header:{resultCode:0},body:{items:[
      {roadName:'가온로',linkId:'1',speed:'42',createdDate:'20261210080000',extra:key},
      {roadName:'누리로',linkId:'2',speed:'-1',createdDate:'20261210080000'}]}})
  })
  for(let i=0;i<2;i++){
    const result=await call('?zone=seoul')
    assert.equal(result.status,200)
    const body=await result.text()
    assert.equal(body.includes(key),false)
    assert.equal(JSON.parse(body).count,1)
  }
  assert.equal(api.mock.callCount(),1)
})
