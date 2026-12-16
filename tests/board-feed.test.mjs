import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from '../functions/board-feed.js'

const origin='https://geo-workbench-33r.pages.dev'
const base=origin+'/board-feed'
const headers={'sec-fetch-site':'same-origin',referer:origin+'/','x-map-client':'geo-workbench'}
const env={BOARD_GATE:'d'.repeat(64),BOARD_PUBLISHABLE:'sb_publishable_'+'x'.repeat(20)}
const req=(url=base,init={headers})=>({request:new Request(url,init),env})
const draft={kind:'post',title:'질문',body:'내용'}
const entry={...draft,id:1,mine:true,updated:'2026-12-16',version:1}
const cookie='__Host-gw-board='+'e'.repeat(64)
const write=(data,extra={})=>req(base,{headers:{...headers,origin,cookie,'content-type':'application/json',...extra},
  method:'POST',body:JSON.stringify(data)})

test('등록 출처와 허용 메서드 이외에는 DB와 연결하지 않는다',async()=>{
  let calls=0
  for(const ctx of [req(base+'?q=test'),req(base.replace('33r','other')),req(base,{}),req(base,{headers,method:'DELETE'}),
    write(draft,{origin:'https://other.invalid'}),req(base,{headers:{...headers,'sec-fetch-site':'cross-site'}}),
    req(base,{headers:{...headers,referer:headers.referer+'other'}})]){
    assert.equal((await onRequest(ctx,()=>calls++)).status,404)
  }
  assert.equal(calls,0)
})

test('공개 읽기에서만 보안 쿠키를 발급하고 작성 키나 DB 내부값을 반환하지 않는다',async()=>{
  let params
  const response=await onRequest(req(),async(url,options)=>{
    assert.equal(url,'https://zuthutyiuxhrduypdiay.supabase.co/rest/v1/rpc/gw_board')
    assert.equal(options.headers.apikey,env.BOARD_PUBLISHABLE)
    assert.equal(options.redirect,'manual')
    params=JSON.parse(options.body)
    assert.equal(params.p_gate,env.BOARD_GATE)
    assert.deepEqual(params.p_payload,{})
    return Response.json({items:[{...entry,owner_hash:'내부'}],admin:false,debug:env.BOARD_GATE})
  })
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),{admin:false,items:[entry]})
  assert.equal(response.headers.get('cache-control'),'private, no-store')
  const set=response.headers.get('set-cookie')
  assert.match(set,/^__Host-gw-board=[a-f0-9]{64}; Max-Age=31536000; Path=\/; Secure; HttpOnly; SameSite=Strict$/)
  const saved=set.split(';')[0]
  assert.notEqual(params.p_owner,saved.split('=')[1])
  const result=await onRequest(write(draft,{cookie:saved}),async(_,options)=>{
    const body=JSON.parse(options.body)
    assert.equal(params.p_owner,body.p_owner)
    assert.deepEqual(body.p_payload,draft)
    return Response.json(entry)
  })
  assert.equal(result.status,200)
  assert.equal(result.headers.get('set-cookie'),null)
  assert.deepEqual(await result.json(),entry)
})

test('RPC가 리디렉션을 보내면 다른 위치에 인증값을 보내거나 쿠키를 발급하지 않는다',async()=>{
  for(const status of [301,302,303,307,308]){
    let calls=0
    const out=await onRequest(req(),async(_,options)=>{
      calls++
      assert.equal(options.redirect,'manual')
      return Response.json({items:[],admin:false},{status,headers:{Location:'https://other.invalid/'}})
    })
    assert.equal(calls,1)
    assert.equal(out.status,503)
    assert.equal(out.headers.get('location'),null)
    assert.equal(out.headers.get('set-cookie'),null)
    assert.equal(await out.text(),'')
  }
})

test('인증 정보 누락·관리자 위조·과대 입력·버전 누락을 접속 전에 거부한다',async()=>{
  let calls=0
  const pending=await onRequest({...req(),env:{}},()=>calls++)
  assert.deepEqual(await pending.json(),{readonly:true})
  for(const [ctx,status] of [[{...write(draft),env:{}},503],[{...req(),env:{BOARD_GATE:env.BOARD_GATE}},503],[write(draft,{cookie:''}),403],[write(draft,{'content-type':'text/plain'}),400],
    [write({...draft,mine:true}),400],[write({...draft,admin:true}),400],[write({...draft,id:1}),400],
    [write({...draft,body:' '}),400],[write({...draft,body:'가'.repeat(2001)}),400],[write({...draft,title:'x'.repeat(20000)}),400]]){
    assert.equal((await onRequest(ctx,()=>calls++)).status,status)
  }
  assert.equal(calls,0)
})

test('편집 충돌과 권한 부족을 구분하며 실패 본문을 전달하지 않는다',async()=>{
  for(const [error,status] of [['forbidden',403],['invalid',400],['conflict',409],['limited',429],['내부',503]]){
    const out=await onRequest(write({...draft,id:1,version:1}),async()=>Response.json({error,internal:env.BOARD_GATE}))
    assert.equal(out.status,status)
    assert.equal(await out.text(),'')
  }
  for(const response of [new Response('DB 오류',{status:500}),Response.json({admin:false,items:[{...entry,version:0}]})]){
    const result=await onRequest(req(),async()=>response)
    assert.equal(result.status,503)
    assert.equal(await result.text(),'')
  }
})
