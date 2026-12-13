import test from 'node:test'
import assert from 'node:assert/strict'
import {checkHeaders} from '../scripts/check-public.mjs'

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
