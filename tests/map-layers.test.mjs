import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collect} from '../scripts/collect-its.mjs'
const key=crypto.randomUUID()
const options=(layer,code)=>({layer,code})
const at=Date.parse('2026-12-13T14:10:00Z')
const read=rows=>async()=>Response.json({header:{resultCode:0},body:{items:rows}})
test('공사 통제 표시와 해제 구분, 원본 필드 제거',async()=>{
  const data=await collect(options('event'),at,key,read([
    {coordX:127,coordY:38,eventType:'공사',message:'공사로 통제',secret:key},
    {coordX:127,coordY:37,eventType:'교통사고',message:'통제 해제'},
    {coordX:null,coordY:38}]))
  assert.equal(data.items.length,2)
  assert.equal(data.items[0].kind,'work')
  assert.ok(data.items[0].blocked)
  assert.ok(!data.items[1].blocked)
  assert.ok(!JSON.stringify(data).includes(key))
})
test('카메라 두 유형을 합치고 HTTPS 공식 주소만 허용',async()=>{
  const data=await collect(options('camera'),at,key,async url=>Response.json({response:{data:[{coordx:127,coordy:37.5,cctvname:new URL(url).searchParams.get('type'),
    cctvurl:new URL(url).searchParams.get('type')==='ex'?'https://cctvsec.ktict.co.kr/video':'https://example.org/'}]}}))
  assert.equal(data.items.length,2)
  assert.equal(data.items.filter(t=>t.url).length,1)
})
test('한국 시각 자정의 본선 우회 예측과 다른 구간·시각 분리',async()=>{
  const row={fcastDate:'20261214',fcastHour:0,sectionId:1}
  const data=await collect(options('forecast',1),at,key,read([{...row,sectionType:'M',speed:75},{...row,sectionType:'D',speed:40},{...row,sectionId:2,sectionType:'M',speed:1}]))
  assert.deepEqual(data,{date:'20261214',hour:'00',main:75,detour:40})
})
test('주의운전 전국 범위와 중복 제거',async()=>{
  const row={startX:127,startY:37.5,routeName:'도로',outbrkType:'정체',occrrncId:42}
  const result=await collect(options('safe'),at,key,async url=>{
    assert.equal(new URL(url).searchParams.get('minX'),'124')
    return read([row,row])()
  })
  assert.equal(result.items.length,1)
})
