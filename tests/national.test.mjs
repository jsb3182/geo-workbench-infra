import test from 'node:test'
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import {validate,overviewTile,digest,checkLand} from '../scripts/check-national.mjs'

test('지형 경계와 건물 타일 경로·버전·크기를 엄격히 검사한다',()=>{
  const checksum=digest('정상')
  const ok={version:2,count:4300000,skipped:0,release:'2026-12-16.0',tiles:{'1293-360':checksum},
    heights:{record:80000,floors:220000,satellite:2000000,assumed:2000000},
    footprints:{osm:1300000,eastAsia:3000000,overture:0}}
  assert.doesNotThrow(()=>validate(ok,'buildings'))
  for(const k of ['../x','1239-375','1270-400','1270-375.bin','0000-0']){
    assert.throws(()=>validate({...ok,tiles:{[k]:checksum}},'buildings'))
  }
  for(const extra of [{count:0},{version:1},{tiles:{'1293-360':'x'}},{tiles:{}},
    {heights:{...ok.heights,satellite:0}},{footprints:{...ok.footprints,osm:-1}},
    {release:'unverified'},{tiles:{'1270-375':checksum}}]){
    assert.throws(()=>validate({...ok,...extra},'buildings'))
  }
  assert.throws(()=>validate({version:1,tiles:{'508-150':checksum}},'terrain'))
})
test('송도처럼 옛 해저로만 기록된 대표 지역은 배포를 차단한다',()=>{
  const bytes=Buffer.alloc(901*901*2)
  const key='506-149'
  assert.throws(()=>checkLand(key,bytes))
  for(let row=0;row<901;row++)bytes.writeInt16LE(6,row*1802)
  assert.doesNotThrow(()=>checkLand(key,bytes))
})
test('전국 축소판은 북서쪽부터 배열하고 행별 누적값을 복원한다',()=>{
  const bytes=Buffer.alloc(901*901*2),out=Buffer.alloc(850*800*2)
  bytes.writeInt16LE(52,0)
  bytes.writeInt16LE(-9,2)
  bytes.writeInt16LE(3,36*901*2)
  overviewTile(out,'496-159',gzipSync(bytes))
  assert.equal(out.readInt16LE(0),52)
  assert.equal(out.readInt16LE(2),43)
  assert.equal(out.readInt16LE(1700),3)
  assert.throws(()=>overviewTile(out,'496-159',gzipSync(Buffer.alloc(20))))
})
