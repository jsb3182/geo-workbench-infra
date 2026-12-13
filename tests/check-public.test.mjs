import test from 'node:test'
import assert from 'node:assert/strict'
import {checkHeaders,checkGuide} from '../scripts/check-public.mjs'

const headers={
  'content-security-policy':"frame-ancestors 'self'; object-src 'none'; base-uri 'none', script-src 'self' 'wasm-unsafe-eval' https://api.vworld.kr/req/; script-src-attr 'none'",
  'x-content-type-options':'nosniff','x-frame-options':'SAMEORIGIN',
  'strict-transport-security':'max-age=86400','referrer-policy':'strict-origin-when-cross-origin',
  'permissions-policy':'camera=(), microphone=(), geolocation=(), payment=()'
}
test('필수 공개 헤더 누락, 무효 HTTPS 설정, 임의 스크립트 허용 시 배포 검증 중단',()=>{
  checkHeaders(new Headers(headers))
  for(const key of Object.keys(headers)){
    const h=new Headers(headers)
    h.delete(key)
    assert.throws(()=>checkHeaders(h))
  }
  for(const variant of ["'unsafe-inline'","'unsafe-eval'",'*']){
    const h=new Headers(headers)
    h.set('content-security-policy',headers['content-security-policy'].replace("'wasm-unsafe-eval'",variant))
    assert.throws(()=>checkHeaders(h))
  }
  assert.throws(()=>checkHeaders(new Headers({...headers,'strict-transport-security':'max-age=0'})))
})
test('제작자 소개에서 스크립트·프레임·외부 통신을 허용하거나 기본 화면으로 대체하면 실패한다',()=>{
  const policy="frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'none', script-src 'none'; frame-src 'none'; connect-src 'none'"
  const html='<link rel="canonical" href="https://geo-workbench-33r.pages.dev/guides/creator/"><h1>제작자 소개</h1><a href="https://github.com/jsb3182">GitHub</a>'
  checkGuide(policy,html)
  for(const rule of policy.split(/[,;] /)){
    assert.throws(()=>checkGuide(policy.replace(rule,''),html))
  }
  assert.throws(()=>checkGuide(policy,'<h1>제작자 소개</h1>'))
  assert.throws(()=>checkGuide(policy,html+'<script src="/index.js"></script>'))
})
