import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {onRequest} from '../functions/inspection-history.js'
import {routes} from '../scripts/check-web-bundle.mjs'

const origin='https://geo-workbench-33r.pages.dev',url=origin+'/inspection-history'
const env={BOARD_GATE:randomBytes(32).toString('hex'),BOARD_PUBLISHABLE:'sb_publishable_'+randomBytes(24).toString('hex')}
const token=Array.from({length:3},()=>randomBytes(16).toString('base64url')).join('.')
const headers={'X-Map-Client':'geo-workbench','Content-Type':'application/json','Sec-Fetch-Site':'same-origin',
  Origin:origin,Authorization:'Bearer '+token,Cookie:'board=private'}
const list={op:'list'},entry={id:randomUUID(),building:randomBytes(32).toString('hex'),topic:'mount',status:0}
const add={op:'add',...entry},row={...entry,version:1,created:new Date().toISOString(),updated:new Date().toISOString()}
const ctx=(op=list,extra={},target=url)=>({env,request:new Request(target,{headers:{...headers,...extra},method:'POST',body:JSON.stringify(op)})})

test('허용된 사이트에서만 로그인 토큰과 정해진 필드로 요청한다',async()=>{
  assert.ok(routes.include.includes('/inspection-history'))
  let sent=0
  for(const [request,code] of [
    [ctx(list,{},url+'?owner=other'),404],[ctx(list,{Origin:'https://example.org'}),404],
    [ctx(list,{'Sec-Fetch-Site':'cross-site'}),404],[ctx(list,{'X-Map-Client':''}),404],
    [ctx(list,{Authorization:''}),401],[ctx(list,{Authorization:'Bearer short'}),401],
    [ctx(add,{'Content-Type':'text/plain'}),400],[ctx({...list,owner:randomUUID()}),400],
    [ctx({...add,geometry:[]}),400],[ctx({...add,id:'x'}),400],[ctx({...add,status:-1}),400],
    [ctx({...add,topic:'임의 메모'}),400],[ctx({...add,building:'a'.repeat(2600)}),400],
    [ctx({...add,op:'edit',version:2}),400],[ctx({op:'delete',id:entry.id,version:0}),400],
    [ctx({op:'delete',id:entry.id,version:1,topic:'mark'}),400],[{...ctx(),env:{}},503]
  ]){
    const r=await onRequest(request,()=>{sent++})
    assert.equal(r.status,code)
    assert.equal(await r.text(),'')
    assert.match(r.headers.get('cache-control'),/no-store/)
    assert.equal(r.headers.get('access-control-allow-origin'),null)
  }
  assert.equal(sent,0)
})
test('인증된 호출을 한 함수로만 보내고 DB 내부 필드를 걸러낸다',async()=>{
  for(const op of [list,add,{op:'edit',id:row.id,topic:'log',status:2,version:1},{op:'delete',id:row.id,version:1}]){
    let target,options
    const res=await onRequest(ctx(op),(path,init)=>{
      target=path;options=init
      return Response.json({items:[{...row,owner:randomUUID()}],debug:env})
    })
    assert.equal(res.status,200)
    assert.equal(target,'https://zuthutyiuxhrduypdiay.supabase.co/rest/v1/rpc/gw_inspection')
    assert.equal(options.redirect,'manual')
    const fields=new Headers(options.headers)
    assert.equal(fields.get('authorization'),headers.Authorization)
    assert.equal(fields.get('content-profile'),'board_api')
    assert.equal(fields.get('cookie'),null)
    assert.equal(fields.get('apikey'),env.BOARD_PUBLISHABLE)
    assert.deepEqual(JSON.parse(options.body),{p_gate:env.BOARD_GATE,p_payload:op})
    assert.deepEqual(await res.json(),{items:[row]})
  }
})
test('만료와 수정 충돌을 구별하고 서버 오류, 리디렉션과 비정상 자료는 차단한다',async()=>{
  for(const [reply,expected] of [[Response.json(env,{status:401}),401],[Response.json(env,{status:403}),401],
    [Response.json({error:'forbidden'}),401],[Response.json({error:'conflict'}),409],[Response.json({error:'limited'}),429],
    [Response.json({items:[{...row,status:3}]}),503],[Response.json({items:Array(51).fill(row)}),503],
    [Response.redirect('https://example.org/'),503],[Response.json(env,{status:500}),503],[null,503]]){
    const res=await onRequest(ctx(),()=>reply)
    assert.equal(res.status,expected)
    assert.equal(await res.text(),'')
  }
})

test('로그인을 연 동일 출처에는 공개용 키만 보내고 비밀값·미설정·타 출처를 차단한다',async()=>{
  const get=(values,extra={})=>onRequest({env:values,request:new Request(url,{headers:{'X-Map-Client':'geo-workbench',
    'Sec-Fetch-Site':'same-origin',...extra}})},()=>assert.fail('설정이 DB 조회를 실행하면 안 됩니다.'))
  const r=await get(env)
  assert.equal(r.status,200)
  assert.match(r.headers.get('cache-control'),/no-store/)
  assert.deepEqual(await r.json(),{key:env.BOARD_PUBLISHABLE})
  for(const payload of [{}, {...env,BOARD_PUBLISHABLE:'sb_secret_'+randomUUID()},{...env,BOARD_PUBLISHABLE:env.BOARD_GATE}]){
    const bad=await get(payload)
    assert.equal(bad.status,503)
    assert.equal(await bad.text(),'')
  }
  assert.equal((await get(env,{'Sec-Fetch-Site':'cross-site'})).status,404)
  assert.equal((await get(env,{'X-Map-Client':''})).status,404)
  assert.equal((await get(env,{Origin:'https://example.org'})).status,404)
})
