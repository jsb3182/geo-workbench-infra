import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {checkBundle,routes} from '../scripts/check-web-bundle.mjs'

const revision='a'.repeat(40)
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'geo-workbench-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const put=(key,text)=>writeFileSync(join(dir,key),text)
  put('revision.txt',revision+'\n')
  put('index.html','<title>스냅 검수</title>')
  put('_headers',"/*\n  Content-Security-Policy: frame-ancestors 'self'; object-src 'none'; base-uri 'none'")
  put('_routes.json',JSON.stringify(routes))
  return {dir,put}
}

test('게시할 묶음의 웹 버전과 라우팅이 일치해야 한다',t=>{
  const {dir,put}=fixture(t)
  checkBundle(dir,revision)
  for(const value of ['',revision.slice(1),'b'.repeat(40)])assert.throws(()=>checkBundle(dir,value))
  put('_routes.json',JSON.stringify({...routes,include:['/*']}))
  assert.throws(()=>checkBundle(dir,revision),/경로/)
})

test('서버 코드, 환경 파일, 키와 소스맵은 정적 배포에서 제외한다',t=>{
  const {dir,put}=fixture(t)
  mkdirSync(join(dir,'assets'))
  for(const file of ['_worker.js','assets/.env.local','assets/debug.js.map','service.pem','db.sqlite','dump.sql']){
    put(file,'시험')
    assert.throws(()=>checkBundle(dir,revision),/허용/)
    rmSync(join(dir,file))
  }
  mkdirSync(join(dir,'functions'))
  assert.throws(()=>checkBundle(dir,revision),/허용/)
})

test('홈 대신 오류 문서가 들어 있거나 보안 정책이 누락되면 실패한다',t=>{
  const {dir,put}=fixture(t)
  put('_headers',"/*\n  Content-Security-Policy: frame-ancestors 'self' *; object-src 'none'; base-uri 'none'")
  assert.throws(()=>checkBundle(dir,revision),/헤더/)
  put('_headers','/*')
  assert.throws(()=>checkBundle(dir,revision),/헤더/)
  put('_headers',"/*\n  Content-Security-Policy: frame-ancestors 'self'; object-src 'none'; base-uri 'none'")
  put('index.html','404')
  assert.throws(()=>checkBundle(dir,revision),/시작/)
})
