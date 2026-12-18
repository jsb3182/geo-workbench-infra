import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {model,prepareChatModel,verifyParts} from '../scripts/prepare-chat-model.mjs'

const source='https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_K_M.gguf'
const sample=Buffer.from('GGUF-12345')
const fixture={bytes:sample.length,partBytes:4,sha256:createHash('sha256').update(sample).digest('hex')}
function workspace(t){
  const dir=mkdtempSync(join(tmpdir(),'gis-test-chat-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=join(dir,'chat-model')
  mkdirSync(root)
  writeFileSync(join(root,'LICENSE.txt'),'출처')
  return {dir,root,target:join(root,'qwen3-'+fixture.sha256.slice(0,8))}
}

test('모델 버전과 Pages 조각 크기를 고정하고 복원 순서를 보존한다',async t=>{
  assert.deepEqual(model,{bytes:396705472,partBytes:20*1024*1024,sha256:'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a'})
  assert.equal(Math.ceil(model.bytes/model.partBytes),19)
  const {dir,root,target}=workspace(t)
  const cdn='https://us.aws.cdn.hf.co/xet-bridge-us/sample'
  const urls=[]
  await prepareChatModel(dir,async(url,options)=>{
    urls.push(String(url))
    assert.equal(options.redirect,'manual')
    assert.equal(options.credentials,'omit')
    assert.equal(options.headers['accept-encoding'],'identity')
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(urls.length<=2,true)
    return urls.length===1?Response.redirect(cdn,302):new Response(sample,{headers:{'content-length':String(sample.length)}})
  },fixture)
  assert.deepEqual(urls,[source,cdn])
  assert.deepEqual(readdirSync(root).sort(),['LICENSE.txt',target.split(/[\\/]/).at(-1)])
  assert.deepEqual(readdirSync(target).sort(),['part-00.bin','part-01.bin','part-02.bin'])
  assert.deepEqual(readdirSync(target).sort().map(n=>readFileSync(join(target,n),'utf8')),['GGUF','-123','45'])
  assert.throws(()=>verifyParts(target,model),/조각/)
  writeFileSync(join(target,'part-02.bin'),'54')
  assert.throws(()=>verifyParts(target,fixture),/해시/)
  writeFileSync(join(target,'part-02.bin'),'5')
  assert.throws(()=>verifyParts(target,fixture),/크기/)
  await assert.rejects(prepareChatModel(dir,async()=>new Response(sample),fixture),/이미/)
  assert.equal(readFileSync(join(target,'part-02.bin'),'utf8'),'5')
})

test('허용되지 않은 리디렉션은 후속 요청 없이 중단하고 서명 주소를 출력하지 않는다',async t=>{
  const {dir,root}=workspace(t)
  for(const host of ['http://us.aws.cdn.hf.co','https://us.aws.cdn.hf.co.invalid','https://x@huggingface.co','https://huggingface.co:9000','blob:https://huggingface.co']){
    let calls=0
    await assert.rejects(prepareChatModel(dir,async()=>{
      calls++
      return Response.redirect(host+'/?token=비공개',302)
    },fixture),/^Error: 모델 다운로드 경로 오류$/)
    assert.equal(calls,1)
  }
  let calls=0
  await assert.rejects(prepareChatModel(dir,async()=>{
    calls++
    return Response.redirect(source)
  },fixture),/경로/)
  assert.ok(calls<=4)
  assert.deepEqual(readdirSync(root),['LICENSE.txt'])
})

test('크기·해시 불일치, 부분 응답과 압축 응답은 파일을 게시하지 않는다',async t=>{
  const {dir,root}=workspace(t)
  for(const response of [
    new Response(sample,{status:206}),new Response(null,{status:404}),
    new Response(sample,{headers:{'content-encoding':'gzip'}}),
    new Response(sample,{headers:{'content-length':'100000000000'}}),
    new Response('짧음'),new Response('GGUF-123456'),new Response('GGUF-12346')
  ]){
    await assert.rejects(prepareChatModel(dir,async()=>response,fixture),/모델/)
    assert.deepEqual(readdirSync(root),['LICENSE.txt'])
  }
})

test('일시 오류와 끊긴 전송만 제한된 횟수로 재시도한다',async t=>{
  const {dir,target}=workspace(t)
  let calls=0
  const pause=async()=>{}
  await assert.rejects(prepareChatModel(dir,async()=>{
    calls++
    throw new TypeError('공개하지 않을 서명 주소')
  },fixture,pause),/^Error: 모델 다운로드 재시도 한도 초과$/)
  assert.equal(calls,3)
  calls=0
  await prepareChatModel(dir,async()=>{
    calls++
    if(calls===1)return new Response(null,{status:503})
    if(calls===2)return new Response(new ReadableStream({start(c){c.error(new Error('전송 중단 및 서명 주소'))}}))
    return new Response(new ReadableStream({start(c){
      for(const b of sample)c.enqueue(Uint8Array.of(b))
      c.close()
    }}))
  },fixture,pause)
  assert.equal(calls,3)
  verifyParts(target,fixture)
})

test('배포 전에 모의 시험을 거치고 운영 비밀값 없이 모델을 준비한 뒤 공개 묶음을 다시 검사한다',()=>{
  const flow=readFileSync(new URL('../.github/workflows/deploy-web.yml',import.meta.url),'utf8')
  const [verify,publish]=flow.split('\n  publish:')
  assert.ok(verify.includes('tests/chat-model.test.mjs'))
  assert.ok(!verify.includes('node scripts/prepare-chat-model.mjs'))
  const check='node scripts/check-web-bundle.mjs dist'
  const build=publish.indexOf('node scripts/prepare-chat-model.mjs dist')
  assert.ok(publish.indexOf(check)>=0&&publish.indexOf(check)<build&&build<publish.lastIndexOf(check))
  assert.ok(publish.lastIndexOf(check)<publish.indexOf('secrets.'))
  assert.ok(publish.lastIndexOf(check)<publish.indexOf('pages deploy dist'))
})
