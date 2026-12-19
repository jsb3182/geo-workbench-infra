import test from 'node:test'
import assert from 'node:assert/strict'
import {coverage} from '../scripts/check-settlements.mjs'

test('타일 경계에 걸친 외곽은 한 번만 세고 가정값을 위성 추정치와 구분한다',()=>{
  const a=[1,0,0,[[127000032,36800172]],1,8.4]
  const b=[2,0,0,[[126999701,36799999]],0,0]
  const c=[3,0,0,[[126999701,36802172]],1,13.2]
  const samples=coverage(127,36.8,()=>[a,b,c])
  assert.deepEqual(samples,{total:2,publicExtra:1,satellite:1})
  assert.throws(()=>coverage(127,36.8,()=>[[1,0,0,[],0,0]]))
  assert.throws(()=>coverage(127,36.8,()=>[[1,0,0,[[127000032,36800172]],1,-10]]))
})
