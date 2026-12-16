import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from '../functions/board-feed.js'

const base='https://geo-workbench-33r.pages.dev/board-feed'
const headers={'sec-fetch-site':'same-origin',referer:'https://geo-workbench-33r.pages.dev/','x-map-client':'geo-workbench'}
const req=(url=base,init={headers})=>({request:new Request(url,init)})
const entry={number:1,title:'통계 자료',updated_at:'2026-12-15T18:00:00Z',state:'open',comments:2,body_text:'공개 본문',
  user:{login:'작성자'},html_url:'https://example.org',body_html:'<img>'}

test('외부·설정 외 요청은 GitHub에 도달하지 않는다',async()=>{
  let calls=0
  for(const ctx of [req(base+'?q=test'),req(base.replace('33r','other')),req(base,{}),req(base,{headers,method:'POST'}),
    req(base,{headers:{...headers,'sec-fetch-site':'cross-site'}}),req(base,{headers:{...headers,referer:headers.referer+'other'}})]){
    assert.equal((await onRequest(ctx,null,()=>calls++)).status,404)
  }
  assert.equal(calls,0)
})

test('공개 이슈만 고정 경로에서 읽고 5분 이내 재사용, 이후 변경 여부만 재확인한다',async()=>{
  let stored,calls=0,writes=0
  const cache={match:async()=>stored?.clone(),put:async(key,response)=>{
    assert.equal(key,base)
    stored=response
    writes++
  }}
  const http=async(url,options)=>{
    calls++
    assert.equal(url,'https://api.github.com/repos/jsb3182/gis_search_retry_2/issues?state=all&sort=updated&direction=desc&per_page=30')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.Authorization,undefined)
    if(calls>=2)assert.equal(options.headers['If-None-Match'],'"v1"')
    if(calls===2)return new Response(null,{status:304})
    return Response.json([calls===1?entry:{...entry,title:'변경'},null,{...entry,pull_request:{}},{...entry,number:-1}],{headers:{etag:'"v1"'}})
  }
  const first=await onRequest(req(),cache,http)
  assert.equal(first.status,200)
  assert.equal(first.headers.get('x-source-etag'),null)
  assert.equal(first.headers.get('cache-control'),'private, no-store')
  const expected={items:[{number:1,title:'통계 자료',body:'공개 본문',state:'open',updated:'2026-12-16',comments:2}]}
  assert.deepEqual(await first.json(),expected)
  assert.deepEqual(await (await onRequest(req(),cache,http)).json(),expected)
  assert.equal(calls,1)
  stored.headers.set('X-Checked-At','0')
  assert.deepEqual(await (await onRequest(req(),cache,http)).json(),expected)
  assert.equal(writes,2)
  stored.headers.set('X-Checked-At','0')
  assert.equal((await (await onRequest(req(),cache,http)).json()).items[0].title,'변경')
})

test('목록 형식·크기·한도·재검증 오류 시 만료된 글과 내부 오류는 전달하지 않는다',async()=>{
  for(const r of [Response.json({}),Response.json(Array(31).fill(entry)),new Response(null,{status:304}),
    Response.json([],{headers:{'content-length':'5000000'}}),new Response('내부 정보',{status:403})]){
    const out=await onRequest(req(),null,async()=>r)
    assert.equal(out.status,503)
    assert.equal(await out.text(),'')
  }
  const result=await onRequest(req(),null,async()=>Response.json([{...entry,body_text:'가'.repeat(5000)}]))
  assert.equal((await result.json()).items[0].body.length,4001)
})
