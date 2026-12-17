import test from 'node:test'
import assert from 'node:assert/strict'
import {checkHeaders,checkGuide,getPublic} from '../scripts/check-public.mjs'

test('외부 조회는 일시적인 연결 오류만 재시도하며 차단 응답과 이동은 그대로 검사한다',async()=>{
  let tls=0
  await assert.rejects(getPublic('https://example.test/',async()=>{
    tls++
    throw new Error('인증서 오류',{cause:{code:'CERT_HAS_EXPIRED'}})
  },0),/인증서 오류/)
  assert.equal(tls,1)
  const pending=[new DOMException('','TimeoutError'),new Response(null,{status:503}),new Response(null,{status:200})]
  const request=async(url,init)=>{
    assert.equal(init.redirect,'manual')
    assert.equal(init.credentials,'omit')
    const step=pending.shift()
    if(step instanceof Error)throw step
    return step
  }
  assert.equal((await getPublic('https://example.test/',request,0)).status,200)
  for(const status of [301,403,404,500]){
    let count=0
    const response=await getPublic('https://example.test/',async()=>{count++;return new Response(null,{status})},0)
    assert.equal(response.status,status)
    assert.equal(count,status===500?3:1)
  }
})

const headers={
  'content-security-policy':"frame-ancestors 'self'; object-src 'none'; base-uri 'none', script-src 'self' 'wasm-unsafe-eval' https://api.vworld.kr/req/; script-src-attr 'none'",
  'x-content-type-options':'nosniff','x-frame-options':'SAMEORIGIN',
  'strict-transport-security':'max-age=86400','referrer-policy':'strict-origin-when-cross-origin',
  'permissions-policy':'camera=(), microphone=(), geolocation=(self), payment=()'
}
test('위치는 같은 출처만 허용하며 권한 누락·중복·외부 허용을 거부한다',()=>{
  const key='permissions-policy'
  const rules=headers[key].split(', ')
  const check=value=>checkHeaders(new Headers({...headers,[key]:value}))
  check([...rules].reverse().join(','))
  for(const rule of rules){
    const others=rules.filter(r=>r!==rule)
    assert.throws(()=>check(others.join(', ')))
    const duplicate=new Headers(headers)
    duplicate.append(key,rule)
    assert.throws(()=>checkHeaders(duplicate))
    const feature=rule.split('=')[0]
    const expanded=feature==='geolocation'?'(self "https://outside.example")':'(self)'
    for(const value of ['*','("https://outside.example")',expanded]){
      const unsafe=feature+'='+value
      assert.throws(()=>check([...others,unsafe].join(', ')))
      assert.throws(()=>check([...rules,unsafe].join(', ')))
    }
  }
  for(const value of ['()','(src)','(self self)','("self")']){
    assert.throws(()=>check(headers[key].replace('geolocation=(self)','geolocation='+value)))
  }
})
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
