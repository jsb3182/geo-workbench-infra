import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collect} from '../scripts/collect-its.mjs'

test('소통은 고정 지역에서 최신순과 저속순으로 정렬하고 잘못된 속도와 원본 필드를 제외',async()=>{
  const key=crypto.randomUUID()
  const data=await collect({layer:'flow',code:'seoul'},Date.now(),key,async url=>{
    assert.equal(new URL(url).searchParams.get('minX'),'126.960')
    return Response.json({header:{resultCode:0},body:{items:[
      {roadName:'가온로',linkId:'1',speed:'42',createdDate:'20261210080000',extra:key},
      {roadName:'나루로',linkId:'3',speed:'0',createdDate:'20261210080000'},
      {roadName:'누리로',linkId:'2',speed:'-1',createdDate:'20261210080000'}]}})
  })
  assert.equal(data.count,2)
  assert.equal(data.items[0].speed,0)
  assert.ok(!JSON.stringify(data).includes(key))
})
