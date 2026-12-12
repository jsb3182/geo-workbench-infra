import test from 'node:test'
import assert from 'node:assert/strict'
import {searchFiles} from '../scripts/search-files.mjs'

test('검색 소유 확인 파일은 원문과 파일명을 유지하고 사이트 내부에서만 연결한다',()=>{
  const google='google'+'a'.repeat(16)+'.html'
  const naver='naver'+'b'.repeat(32)+'.html'
  const env={GOOGLE_SITE_HTML:'google-site-verification: '+google,NAVER_SITE_HTML:'naver-site-verification: '+naver,INDEXNOW_KEY:'c'.repeat(32)}
  const files=searchFiles(env)
  assert.equal(files[google],env.GOOGLE_SITE_HTML)
  assert.equal(files[naver],env.NAVER_SITE_HTML)
  assert.equal(files[env.INDEXNOW_KEY+'.txt'],env.INDEXNOW_KEY)
  for(const file of [google,naver])assert.ok(files._redirects.includes('/'+file+' /'+file.slice(0,-5)+' 200\n'))
  assert.deepEqual(searchFiles({}),{})
})

test('잘못된 소유 확인 문구나 경로를 넣으면 게시 전에 중단한다',()=>{
  for(const env of [{GOOGLE_SITE_HTML:'../index.html'},{NAVER_SITE_HTML:'<script>'},{INDEXNOW_KEY:'../wrong'},
    {GOOGLE_SITE_HTML:'google-site-verification: google'+'0'.repeat(16)+'.html\n/ /bad 302'}])
    assert.throws(()=>searchFiles(env))
})
