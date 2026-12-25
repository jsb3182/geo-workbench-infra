import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkLive} from '../scripts/check-live-traffic.mjs'

const fixture=issue=>async(url,{headers,redirect})=>{
  assert.equal(redirect,'error')
  assert.equal(headers['X-Map-Client'],'geo-workbench')
  const h={'cache-control':'private, no-store','cross-origin-resource-policy':'same-origin',
    'x-content-type-options':'nosniff',etag:'W/"abc"'}
  if(issue==='headers')delete h['cross-origin-resource-policy']
  if(url.endsWith('=versions')){
    return Response.json({event:[7,true],safe:[6,false],camera:[5,false]},{status:issue==='missing'?503:200,headers:h})
  }
  if(headers['If-None-Match']===h.etag)return new Response(null,{status:issue==='etag'?200:304,headers:h})
  return Response.json({at:issue==='older'?4:7,previous:issue!=='fallback',items:[]},{headers:h})
}
test('공개 지도에서 변경 시각과 이전 표시, 보호 헤더·조건부 재검증을 함께 확인한다',async()=>{
  assert.deepEqual(await checkLive(fixture()),{at:7,previous:true,count:0})
  for(const issue of ['missing','older','fallback','headers','etag'])await assert.rejects(checkLive(fixture(issue)))
})
