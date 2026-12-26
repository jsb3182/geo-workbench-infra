import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkLive} from '../scripts/check-live-traffic.mjs'
import {lookup,zones} from '../scripts/traffic-keys.mjs'

const now=Date.now()
const hour=3600000
const fixture=(issue,log=[],overrides={})=>async(url,{headers,redirect})=>{
  assert.equal(redirect,'error')
  assert.equal(headers['X-Map-Client'],'geo-workbench')
  assert.equal(headers['Sec-Fetch-Site'],'same-origin')
  assert.equal(headers.Referer,'https://geo-workbench-33r.pages.dev/')
  const u=new URL(url)
  assert.equal(u.origin,'https://geo-workbench-33r.pages.dev')
  const id=lookup(u.pathname,u.search)
  assert.ok(id)
  log.push(id)
  const h={'cache-control':'private, no-store','cross-origin-resource-policy':'same-origin',
    'x-content-type-options':'nosniff',etag:'W/"abc"'}
  if(issue==='headers')delete h['cross-origin-resource-policy']
  if(issue==='badetag')h.etag='*'
  if(issue==='public')h['cache-control']='public, x-no-store'
  if(issue==='html')h['content-type']='text/html'
  const meta={event:[now,false],safe:[now,false],camera:[now,false],...overrides}
  if(id==='versions'){
    const {event,safe,camera}=meta
    return Response.json({event,safe,camera},{status:issue==='missing'?503:200,headers:h})
  }
  if(headers['If-None-Match']===h.etag){
    assert.equal(id,'event')
    if(issue==='changed-tag')h.etag='W/"other"'
    return new Response(null,{status:issue==='etag'?200:304,headers:h})
  }
  const layer=id.split('-')[0]
  const [at,previous]=meta[id]??meta[layer]??[now,false]
  let body={at,previous,items:[]}
  if(layer==='flow')body={...body,area:zones[id.slice(5)][0],count:0}
  if(layer==='forecast')body={at,previous,date:'20261226',hour:'10',main:null,detour:30}
  if(id==='event'&&issue==='older')body.at--
  if(id==='event'&&issue==='fallback')body.previous=!previous
  if(id==='safe-142'&&issue==='safe')body.at--
  if(id==='camera-142'&&issue==='camera')body.previous=!previous
  if(id==='camera-142'&&issue==='tile')body.items.push({kind:'camera',id:'camera:1',x:129,y:37,name:'다른 칸'})
  if(id==='forecast-1'&&issue==='forecast')body.hour='25'
  if(id==='flow-jeju'&&issue==='flow')body.area=zones.seoul[0]
  if(id==='flow-busan'&&issue==='extra')body.unexpected='테스트'
  return Response.json(body,{headers:h})
}
test('공개 지도에서 변경 시각과 이전 표시, 보호 헤더·조건부 재검증을 함께 확인한다',async()=>{
  const messages=[]
  const result=await checkLive(fixture('',[],{event:[7,true],safe:[6,false],camera:[5,false]}),m=>messages.push(m),now)
  assert.deepEqual(result,{at:7,previous:true,count:0})
  for(const issue of ['missing','older','fallback','headers','etag','changed-tag','public','html','badetag'])
    await assert.rejects(checkLive(fixture(issue),()=>{},now),undefined,issue)
})
test('실제 주소에서 세 레이어 본문과 세 권역 소통·예측을 검증한다',async()=>{
  const calls=[],messages=[]
  await checkLive(fixture('',calls),m=>messages.push(m),now)
  assert.deepEqual(calls.sort(),['versions','event','event','camera-142','safe-142','flow-seoul','flow-busan','flow-jeju','forecast-1'].sort())
  assert.deepEqual(messages,[])
  for(const issue of ['camera','safe','tile','forecast','flow','extra'])
    await assert.rejects(checkLive(fixture(issue),()=>{},now),undefined,issue)
})
test('정상 응답도 수집 주기가 지나거나 이전 자료면 별도로 알린다',async()=>{
  const messages=[]
  const result=await checkLive(fixture('',[],{
    event:[now-hour,false],camera:[now-6*hour+1,false],safe:[now,true],
    'flow-seoul':[now-24*hour,false],'forecast-1':[now-144*hour,false]
  }),m=>messages.push(m),now)
  assert.deepEqual(result,{at:now-hour,previous:false,count:0})
  assert.equal(messages.length,1)
  assert.match(messages[0],/돌발.*지연/)
  assert.match(messages[0],/주의운전.*이전/)
  assert.match(messages[0],/서울 도심.*지연/)
  assert.match(messages[0],/예측.*지연/)
  assert.doesNotMatch(messages[0],/CCTV|부산|제주|https?:|\n/)
})
test('서비스별 최소 갱신 주기 직전과 경계를 구분하고 정상 0건을 허용한다',async()=>{
  for(const [key,period,label] of [['event',1,'돌발'],['safe',6,'주의운전'],['camera',6,'CCTV'],['flow-jeju',24,'제주'],['forecast-1',144,'교통예측']]){
    for(const delta of [-1,0,1]){
      const logs=[]
      const row=[now-period*hour-delta,false]
      await checkLive(fixture('',[],{[key]:row}),m=>logs.push(m),now)
      assert.equal(logs.length,delta<0?0:1)
      if(logs.length)assert.ok(logs[0].includes(label))
    }
  }
})
test('수집 시각의 5분 허용 경계를 넘거나 이전 자료 표시가 누락되면 거절한다',async()=>{
  for(const key of ['event','flow-busan']){
    for(const d of [-1,0,1]){
      const http=fixture('',[],{[key]:[now+300000+d,false]})
      if(d===1)await assert.rejects(checkLive(http,()=>{},now))
      else await checkLive(http,()=>{},now)
    }
    await assert.rejects(checkLive(fixture('',[],{[key]:[now,undefined]}),()=>{},now))
  }
})
