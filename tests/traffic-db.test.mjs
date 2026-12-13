import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openStore,runBatch,exportRows,collect,slot,sections,zones} from '../scripts/traffic-db.mjs'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const now=Date.parse('2026-12-13T14:02:00Z')
const event={items:[{name:'고속도로',kind:'work',id:'event:0',x:127,y:37.5}]}
const load=async job=>job.layer==='flow'?{area:job.code,count:0,items:[]}:
  job.layer==='forecast'?{main:65,detour:42,date:'20261214',hour:'00'}:
  {items:event.items.map(p=>({...p,kind:job.layer==='event'?'work':job.layer}))}
test('빈 DB를 채우고 같은 시각에 다시 실행해도 추가 호출하지 않는다',async t=>{
  const db=openStore(':memory:')
  t.after(()=>db.close())
  let count=0
  const read=async job=>{count++;return load(job)}
  await runBatch(db,now,read)
  assert.equal(count,3+24+140)
  await runBatch(db,now+100,read)
  assert.equal(count,167)
  assert.equal(db.prepare('select count(*) n from traffic_snapshot').get().n,167)
  assert.equal(db.prepare('pragma integrity_check').get().integrity_check,'ok')
})
test('오류·잘못된 응답은 마지막 성공 시각과 자료를 그대로 유지하고 유효한 빈 결과와 구분',async t=>{
  const db=openStore(':memory:')
  t.after(()=>db.close())
  await runBatch(db,now,load)
  const next=now+7*3600000
  const result=await runBatch(db,next,async job=>{
    if(job.layer==='safe')throw Error('외부 오류')
    if(job.layer==='event')return {items:[]}
    return null
  })
  const get=k=>db.prepare('select * from traffic_snapshot where id=?').get(k)
  assert.equal(get('safe').at,now)
  assert.equal(get('camera').at,now)
  assert.equal(get('event').at,next)
  assert.deepEqual(JSON.parse(get('event').body).items,[])
  assert.ok(result.failed>=2)
  await runBatch(db,now,load)
  assert.equal(get('event').at,next)
})
test('권역 경계에 걸린 CCTV는 한 번만 저장하고 0건 권역도 내보낸다',async t=>{
  assert.equal(slot(127,37.5),159)
  assert.equal(slot(127.25,37.5),160)
  const db=openStore(':memory:'),dir=mkdtempSync(join(tmpdir(),'traffic-check-'))
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  await runBatch(db,now,load)
  exportRows(db,dir)
  const read=id=>JSON.parse(readFileSync(join(dir,id+'.json'),'utf8'))
  assert.equal(read('camera-159').items.length,1)
  assert.equal(read('safe-160').items.length,0)
  assert.equal(read('flow-seoul').at,now)
  assert.equal(read('forecast-1').main,65)
})
test('최대 31일간 자동 수집 횟수는 서비스별 한도 안에 든다',async t=>{
  assert.equal(sections.length,140)
  assert.equal(Object.keys(zones).length,24)
  const db=openStore(':memory:'),n={}
  t.after(()=>db.close())
  for(let i=0;i<31*4;i++)await runBatch(db,Date.UTC(2026,11,31,15)+i*21600000,async job=>{
    n[job.layer]=(n[job.layer]||0)+(job.layer==='camera'?2:1)
    return load(job)
  })
  assert.ok(Object.values(n).every(x=>x<1000),JSON.stringify(n))
  assert.equal(n.flow,744)
  assert.ok(n.forecast>=700)
})
test('ITS 오류나 좌표가 모두 깨진 응답은 0건으로 저장하지 않는다',async()=>{
  const key=crypto.randomUUID()
  for(const data of [{header:{resultCode:1}},{header:{resultCode:0},body:{items:[{coordX:0}]}}]){
    await assert.rejects(collect({layer:'event'},now,key,async()=>Response.json(data)))
  }
})

test('반복 장애 시 월별 호출 예산을 넘지 않고 900번째까지만 예약',async t=>{
  const db=openStore(':memory:')
  t.after(()=>db.close())
  for(let i=0;i<10;i++)await runBatch(db,Date.UTC(2027,0,1)+i*21600000,async()=>{throw Error('오류')})
  assert.equal(db.prepare("select calls from traffic_budget where layer='forecast'").get().calls,900)
  assert.equal(db.prepare('select count(*) n from traffic_snapshot').get().n,0)
})
