import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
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

test('실행판은 원본 없이 복원하고 공개 원본이 없는 상태로 Java 빌드를 시도하지 않는다',()=>{
  const flow=readFileSync(new URL('../.github/workflows/deploy-web.yml',import.meta.url),'utf8').replaceAll('\r','')
  const [verify,publish]=flow.split('\n  publish:')
  const binary=verify.indexOf('gh release download "web-$REVISION"')
  const restore=verify.indexOf('browser_release.py restore')
  assert.ok(verify.includes('test_browser_release.py') && verify.includes('browser_release.py revision'))
  assert.ok(binary>0 && binary<restore && restore<verify.indexOf('check-web-bundle.mjs web/dist'))
  assert.match(verify,/if: steps.web.outputs.mode == 'browser'[^]*?gh release download/)
  const source=verify.indexOf('repository: jsb3182/geo-workbench-web')
  assert.ok(verify.indexOf('.private == false')>0 && verify.indexOf('.private == false')<source)
  assert.ok(verify.includes('ref: ${{ steps.web.outputs.revision }}'))
  for(const block of verify.split(/\n      - /)){
    if(/repository: jsb3182\/geo-workbench-web|npm ci|npm run build|npm test/.test(block))
      assert.match(block,/if: steps.web.outputs.mode == 'source'/)
  }
  assert.doesNotMatch(verify,/secrets\./)
  assert.ok(publish.includes('browser_release.py revision') && publish.includes('GITHUB_SHA'))
  assert.ok(publish.indexOf('browser_release.py revision')<publish.indexOf('secrets.'))
  assert.ok(publish.includes('digest-mismatch: error'))
})

test('브라우저 실행 파일의 인라인 소스맵과 원본 매핑도 거부한다',t=>{
  const {dir,put}=fixture(t)
  mkdirSync(join(dir,'assets'))
  for(const marker of ['//# sourceMappingURL=data:application/json;base64,AA','{"sourcesContent":["비공개"]}']){
    put('assets/index.js',marker)
    assert.throws(()=>checkBundle(dir,revision),/소스/)
  }
})
