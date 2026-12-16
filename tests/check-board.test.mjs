import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkBoard} from '../scripts/check-board.mjs'

const headers={'Cache-Control':'no-store, private','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff',
  'Set-Cookie':'__Host-gw-board='+'a'.repeat(64)+'; Secure; HttpOnly; Path=/; Max-Age=31536000; SameSite=Strict'}
const sample={id:1,title:'게시판 이용',body:'예제 안내',kind:'notice',updated:'2026-12-16',version:1,mine:false}
const feed={admin:false,items:[sample]}
const run=(data=feed,changes={})=>checkBoard(async(url,options)=>{
  assert.equal(url,'https://geo-workbench-33r.pages.dev/board-feed')
  assert.equal(options.method??'GET','GET')
  assert.equal(options.credentials,'omit')
  assert.equal(options.redirect,'manual')
  assert.equal(options.headers['X-Map-Client'],'geo-workbench')
  return Response.json(data,{headers:{...headers,...changes}})
})

test('안내 전용 응답은 200이어도 게시판 연결 성공으로 보지 않는다',async()=>{
  assert.deepEqual(await run(),{notices:1,posts:0})
  await assert.rejects(run({readonly:true}),/DB 연결/)
})
test('처음 방문한 브라우저의 관리자·작성자 권한과 내부 필드 노출을 감지한다',async()=>{
  await assert.rejects(run({...feed,admin:true}),/방문자 권한/)
  for(const row of [{...sample,mine:true},{...sample,owner_hash:'예시'},{...sample,kind:'private'}]){
    await assert.rejects(run({admin:false,items:[row]}),/필드와 소유권/)
  }
})
test('공유 가능한 응답 또는 보호가 누락된 쿠키를 거부한다',async()=>{
  await assert.rejects(run(feed,{'Cache-Control':'public'}),/응답 보호/)
  for(const attr of ['Secure','HttpOnly','SameSite=Strict','Path=/']){
    await assert.rejects(run(feed,{'Set-Cookie':headers['Set-Cookie'].replace(attr,'')}),/작성자 쿠키/)
  }
})
