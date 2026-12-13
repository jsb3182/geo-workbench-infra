import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../scripts/traffic-db.mjs'
import {seal,unseal,restore,packetFrom} from '../scripts/transfer.mjs'
const key=crypto.randomUUID().replaceAll('-','')
const at=Date.now()
const rows={records:[{id:'event',at,body:'{"items":[]}'}],stats:[]}
test('전송본 위변조, 다른 키, 조각 누락을 모두 차단',()=>{
  const packet=seal(rows,key)
  assert.deepEqual(unseal(packet,key),rows)
  assert.throws(()=>unseal(packet,'0'.repeat(32)))
  const bytes=Buffer.from(packet,'base64')
  bytes[3]^=2
  assert.throws(()=>unseal(bytes.toString('base64'),key))
  assert.throws(()=>packetFrom({ITS_PARTS:'2',ITS_DATA_00:packet}))
  assert.equal(packetFrom({ITS_PARTS:'1',ITS_DATA_00:packet,ITS_DATA_01:'이전 조각'}),packet)
})
test('저장본 복원은 원자적으로 수행하고 오래된 전송본 재적용 방지',t=>{
  const db=openStore(':memory:')
  t.after(()=>db.close())
  assert.throws(()=>restore(db,{...rows,records:[...rows.records,{...rows.records[0],id:'../other'}]}))
  assert.equal(db.prepare('select count(*) n from traffic_snapshot').get().n,0)
  restore(db,rows)
  restore(db,{...rows,records:[{...rows.records[0],at:at-1}]})
  assert.equal(db.prepare('select at from traffic_snapshot').get().at,at)
})
