import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from '../functions/map-layers.js'
const root='https://geo-workbench-33r.pages.dev/'
const headers={'sec-fetch-site':'same-origin','x-map-client':'geo-workbench',referer:root}
const key=crypto.randomUUID().replaceAll('-','')
const call=(query,h=headers)=>onRequest({request:new Request(root+'map-layers?layer='+query,{headers:h}),env:{ITS_API_KEY:key}})
const cache=new Map()
globalThis.caches={default:{match:async id=>cache.get(id.url)?.clone(),put:async(id,value)=>cache.set(id.url,value)}}
test('좌표, 임의 구간, 외부 요청, 비표준 권역 차단',async()=>{
  for(const q of ['event&x=127','camera&tile=221','safe&tile=-1','camera&tile=222','camera&tile=03','forecast&section=6601','forecast&section=0','evil']){
    assert.equal((await call(q)).status,404)
  }
  assert.equal((await call('event',{})).status,404)
})
test('공사와 통제 속성을 함께 제공하고 서버 키와 원본 필드는 제외',async()=>{
  let count=0
  globalThis.fetch=async url=>{
    count++
    assert.equal(new URL(url).searchParams.get('minX'),'124')
    return Response.json({header:{resultCode:0},body:{items:[
      {coordX:127,coordY:38,eventType:'공사',message:'공사로 통제',secret:key},
      {coordX:127,coordY:37,eventType:'교통사고',message:'통제 해제'},
      {coordX:null,coordY:38}]}})
  }
  const data=await (await call('event')).json()
  assert.equal(data.items.length,2)
  assert.equal(data.items[0].kind,'work')
  assert.ok(data.items[0].blocked)
  assert.ok(!data.items[1].blocked)
  assert.ok(!JSON.stringify(data).includes(key))
  assert.equal((await call('event')).status,200)
  assert.equal(count,1)
})
test('카메라 두 유형과 공식 HTTPS 영상만 허용',async()=>{
  globalThis.fetch=async url=>Response.json({response:{data:[{coordx:127,coordy:37.5,cctvname:new URL(url).searchParams.get('type'),
    cctvurl:new URL(url).searchParams.get('type')==='ex'?'https://cctvsec.ktict.co.kr/video':'https://example.org/'}]}})
  const r=await (await call('camera&tile=159')).json()
  assert.equal(r.items.length,2)
  assert.equal(r.items.filter(t=>t.url).length,1)
})
test('예측은 본선과 우회를 구분하고 실패를 빈 통계로 바꾸지 않음',async()=>{
  globalThis.fetch=async url=>{
    const p=new URL(url).searchParams
    const row={fcastDate:p.get('fCastDate'),fcastHour:p.get('fCastHour'),sectionId:1}
    return Response.json({header:{resultCode:0},body:{items:[{...row,sectionType:'M',speed:75},{...row,sectionType:'D',speed:40}]}})
  }
  const data=await (await call('forecast&section=1')).json()
  assert.equal(data.main,75)
  assert.equal(data.detour,40)
  globalThis.fetch=async()=>Response.json({header:{resultCode:10}})
  assert.equal((await call('safe&tile=159')).status,502)
})
test('주의운전 권역은 지정된 고정 범위로만 변환',async()=>{
  const calls=[]
  globalThis.fetch=async url=>{
    const p=new URL(url).searchParams
    calls.push([p.get('minX'),p.get('maxX'),p.get('minY'),p.get('maxY')])
    return Response.json({header:{resultCode:0},body:{items:[{startX:127,startY:37.5,routeName:'도로',outbrkType:'정체'}]}})
  }
  const r=await call('safe&tile=159')
  assert.equal(r.status,200)
  assert.deepEqual(calls,[['126.75','127.25','37.25','37.75']])
  assert.equal((await r.json()).items.length,1)
})
