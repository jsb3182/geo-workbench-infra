import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from '../scripts/read-traffic.mjs'

const root='https://geo-workbench-33r.pages.dev'
const env={BOARD_PUBLISHABLE:'sb_publishable_'+'x'.repeat(20),BOARD_GATE:'d'.repeat(64),
  ASSETS:{fetch:async()=>Response.json({at:10,items:[]})}}
const headers={'sec-fetch-site':'same-origin',referer:root+'/','x-map-client':'geo-workbench',cookie:'private=test'}
const get=(q,send,h={})=>onRequest({request:new Request(root+'/map-layers?layer='+q,{headers:{...headers,...h}}),env},send)
test('서울 저장본만 조회하고 쿠키, 게시판 인증값, 질의 원문을 보내지 않는다',async()=>{
  let count=0,at=Date.now()-3000
  const read=async(url,init)=>{
    count++
    assert.equal(url,'https://zuthutyiuxhrduypdiay.supabase.co/rest/v1/rpc/gw_traffic')
    assert.equal(init.redirect,'manual')
    assert.equal('credentials' in init,false)
    assert.equal(new Headers(init.headers).get('content-profile'),'board_api')
    assert.doesNotMatch(JSON.stringify(init),/private=test|dddddddddddddddddddd/)
    const body=JSON.parse(init.body)
    assert.deepEqual(Object.keys(body).sort(),['p_guard','p_id'])
    assert.match(body.p_guard,/^[a-f0-9]{64}$/)
    assert.equal(body.p_id,'event')
    return Response.json({at,items:[],previous:false})
  }
  assert.equal((await get('event&x=1',read)).status,404)
  assert.equal((await get('event',read,{referer:'https://invalid.local/'})).status,404)
  assert.equal(count,0)
  const r=await get('event',read)
  assert.equal((await r.json()).at,at)
  const condition={'if-none-match':r.headers.get('etag')}
  assert.equal((await get('event',read,condition)).status,304)
  at++
  assert.equal((await get('event',read,condition)).status,200)
})
test('리디렉션 제한을 지원하지 않는 구형 런타임에서도 쿠키 없이 변경 시각을 조회한다',async()=>{
  let calls=0
  const v={camera:[6,false],event:[4,true],safe:[5,false]}
  const legacy=async(url,init)=>{
    if(init.redirect!=='manual'||'credentials' in init)throw TypeError('호환되지 않는 요청 옵션')
    assert.deepEqual([...new Headers(init.headers).keys()],['apikey','content-profile','content-type'])
    calls++
    return Response.json(v)
  }
  const response=await get('versions',legacy)
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),v)
  assert.equal(calls,1)
})
test('서버는 리디렉션을 따르지 않으며 정상 형식의 본문이 있어도 3xx를 거부한다',async()=>{
  for(const status of [301,302,303,307,308]){
    const modes=[]
    const redirected=await get('versions',async(url,init)=>{
      modes.push(init.redirect)
      return Response.json({camera:[6,false],event:[4,true],safe:[5,false]},
        {status,headers:{Location:'https://example.invalid/not-allowed'}})
    })
    assert.deepEqual(modes,['manual'])
    assert.equal(redirected.status,503)
    assert.equal(await redirected.text(),'')
  }
})
test('원격 장애 시 마지막 게시본만 이전 자료로 제공하고 버전은 지어내지 않는다',async()=>{
  const offline=async()=>new Response('',{status:503})
  assert.deepEqual(await (await get('event',offline)).json(),{at:10,items:[],previous:true})
  assert.equal((await get('versions',offline)).status,503)
  const unsafe=async()=>Response.json({at:Date.now(),previous:false,items:[],key:'비공개'})
  assert.deepEqual(await (await get('event',unsafe)).json(),{at:10,items:[],previous:true})
  const state={event:[120,false],safe:[130,false],camera:[140,true]}
  assert.deepEqual(await (await get('versions',async()=>Response.json(state))).json(),state)
})
test('정상 빈 CCTV 타일을 인정하고 다른 타일과 임의 주소는 거절한다',async()=>{
  const tile='camera&tile=142'
  const read=items=>async()=>Response.json({at:Date.now()-12000,previous:false,items})
  assert.equal((await (await get(tile,read([]))).json()).previous,false)
  const row={kind:'camera',x:127,y:37,id:'camera:197',name:'시험'}
  assert.deepEqual((await (await get(tile,read([row]))).json()).items,[row])
  for(const patch of [{x:129},{url:'https://example.org/'},{id:'camera:-1'},{extra:1}]){
    assert.equal((await (await get(tile,read([{...row,...patch}]))).json()).previous,true)
  }
})
test('작업 브랜치나 다른 서버, 자동 실행에서는 운영 초기화 연결을 열지 않는다',async()=>{
  const {provision}=await import('../scripts/provision-traffic.mjs')
  let calls=0
  const options={GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'jsb3182/geo-workbench-infra',
    SEOUL_HEALTH_PROJECT:'zuthutyiuxhrduypdiay',BOARD_GATE:'d'.repeat(64),ITS_API_KEY:'a'.repeat(32)}
  for(const key of Object.keys(options)){
    await assert.rejects(provision({...options,[key]:'other'},()=>{calls++},()=>{}))
  }
  assert.equal(calls,0)
})
test('큰 지도 응답은 변경 시각이 같을 때 재사용하고 갱신이나 실패 시 즉시 분리한다',async()=>{
  const {remoteRow}=await import('../scripts/remote-row.mjs')
  const memory=new Map()
  const cache={match:async id=>memory.get(id)?.clone(),put:async(id,value)=>memory.set(id,value)}
  let reads=0,at=Date.now()-2000,previous=false
  const rpc=async(_,init)=>{
    if(JSON.parse(init.body).p_id==='versions')return Response.json({event:[at,previous],camera:[10,false],safe:[10,false]})
    reads++
    return Response.json({at,previous,items:[]})
  }
  const read=async()=>{
    for(const k of memory.keys())if(k.includes('versions'))memory.delete(k)
    return (await remoteRow('event',env,rpc,cache)).json()
  }
  await read()
  await read()
  assert.equal(reads,1)
  at++
  assert.equal((await read()).at,at)
  previous=true
  assert.equal((await read()).previous,true)
  assert.equal(reads,3)
  assert.ok([...memory.keys()].every(k=>!k.includes(env.BOARD_GATE)&&!k.includes('sb_publishable')))
})
