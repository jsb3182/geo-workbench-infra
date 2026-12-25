import {test} from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {stripTypeScriptTypes} from 'node:module'
import {readFileSync} from 'node:fs'

const source=stripTypeScriptTypes(readFileSync(new URL('../supabase/functions/seoul-its/index.ts',import.meta.url),'utf8').replace(/^import postgres from "npm:postgres@3\.4\.7"/,''))
const url='https://example.invalid/seoul-its'
const post={method:'POST'}
const seoul='ap-northeast-2'
function build(ticket,fetch,region=seoul){
  let handler
  vm.runInNewContext(source,{Deno:{serve:fn=>{handler=fn},env:{get:k=>k==='SB_REGION'?region:'mock'}},
    postgres:()=>ticket,Response,URL,Error,AbortSignal,fetch})
  return handler
}

test('서울에서 서명 확인 한 번 후 기관 본문을 버리고 상태만 돌려준다',async()=>{
  let count=0,granted=true
  const check=build(async strings=>{
    assert.match(strings[0],/delete from traffic_jobs.edge_trial/)
    assert.match(strings[0],/extensions.hmac/)
    assert.doesNotMatch(strings[0],/vault|decrypted_secret/i)
    if(!granted)return []
    granted=false
    return [{}]
  },async(target,init)=>{
    assert.equal(target,'https://openapi.its.go.kr:9443/eventInfo?getType=json')
    assert.equal(init.redirect,'error')
    assert.equal(init.credentials,'omit')
    assert.equal(init.headers,undefined)
    count++
    return new Response('private',{status:401})
  })
  assert.deepEqual(await (await check(new Request(url,post))).json(),{state:'seoul-http-401'})
  assert.equal((await check(new Request(url,post))).status,403)
  assert.equal(count,1)
})
test('지역, 요청 형태 또는 DB 점검이 맞지 않으면 기관 호출이 없다',async()=>{
  let calls=0
  for(const [region,path,init,code] of [[seoul,'',{},404],['other','',post,409],[seoul,'?url=other',post,404],[seoul,'/x',post,404],[seoul,'',post,503]]){
    const check=build(()=>{throw Error('unavailable')},()=>{calls++},region)
    assert.equal((await check(new Request(url+path,init))).status,code)
  }
  assert.equal(calls,0)
})
test('오류 내용과 기관 키가 외부 응답에 포함되지 않는다',async()=>{
  for(const [name,state] of [['TimeoutError','seoul-timeout'],['TypeError','seoul-unavailable']]){
    const check=build(()=>[{}],()=>{throw Object.assign(Error('private'),{name})})
    assert.deepEqual(await (await check(new Request(url,post))).json(),{state})
  }
})
