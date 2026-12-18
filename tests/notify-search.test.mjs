import test from 'node:test'
import assert from 'node:assert/strict'
import {notifySearch} from '../scripts/notify-search.mjs'

const host='geo-workbench-33r.pages.dev',base='https://'+host+'/'
const key='a'.repeat(32),proof=base+key+'.txt',endpoint='https://searchadvisor.naver.com/indexnow'
const slugs=['home','geocoding','excel-geocoding','coordinates','gis-data','spatial-analysis','chat','distance-review','about','creator']
const pages=slugs.map(s=>s==='home'?base:base+'guides/'+s+'/')
const xml=list=>'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+
  list.map((u,i)=>'<url><loc>'+u+'</loc>'+(i%2?'<lastmod>2026-01-01</lastmod>':'')+'</url>').join('')+'</urlset>'
const html=url=>'<html><head><link rel="canonical" href="'+url+'"></head><body></body></html>'
const response=(body,type='text/plain')=>new Response(body,{headers:{'content-type':type}})

// 모든 통신은 메모리에서 처리한다. 실패 시에도 요청 주소나 본문을 테스트 출력에 넣지 않는다.
function fixture(replace=()=>undefined){
  const calls=[]
  const request=async(url,options)=>{
    calls.push({url,options})
    const changed=replace(url)
    if(changed)return changed
    if(url===proof)return response(key)
    if(url===base+'sitemap.xml')return response(xml([...pages,base+'api/',base+'?x=1']),'application/xml')
    if(pages.includes(url))return response(html(url),'text/html')
    if(url===endpoint)return new Response(null,{status:202})
    throw Error('허용하지 않은 요청')
  }
  return {calls,run:(args,value=key)=>notifySearch(args,value,request)}
}

test('기본 검증은 홈과 가이드 9개만 읽고 제출하지 않는다',async()=>{
  const {calls,run}=fixture()
  const result=await run([])
  assert.ok(result.ok&&!result.submitted&&result.count===10)
  assert.equal(calls.length,12)
  assert.ok(calls.every(({url,options})=>url.startsWith(base)&&options.method==='GET'&&
    options.redirect==='error'&&options.credentials==='omit'&&options.referrerPolicy==='no-referrer'))
  assert.ok([proof,base+'sitemap.xml',...pages].every(url=>calls.some(c=>c.url===url)))
  const small=fixture()
  const selected=await small.run(['distance-review'])
  assert.ok(selected.ok&&!selected.submitted&&selected.count===1)
  assert.equal(small.calls.length,3)
})

test('명시한 공개 페이지만 모두 확인한 뒤 네이버에 한 번 제출한다',async()=>{
  for(const status of [200,202]){
    const {calls,run}=fixture(url=>url===endpoint?new Response(null,{status}):undefined)
    const result=await run(['--submit','home','distance-review'])
    assert.ok(result.ok&&result.submitted&&result.count===2&&result.status===status)
    assert.equal(calls.length,5)
    assert.equal(calls.filter(c=>c.options.method==='POST').length,1)
    const {url,options}=calls.at(-1)
    assert.ok(url===endpoint&&options.method==='POST'&&options.redirect==='error'&&
      options.credentials==='omit'&&options.referrerPolicy==='no-referrer')
    assert.ok(new Headers(options.headers).get('content-type')?.startsWith('application/json'))
    const body=JSON.parse(options.body)
    assert.ok(Object.keys(body).sort().join(',')==='host,key,keyLocation,urlList')
    assert.ok(body.host===host&&body.key===key&&body.keyLocation===proof)
    assert.ok(body.urlList.length===2&&body.urlList[0]===base&&body.urlList[1]===base+'guides/distance-review/')
  }
})

test('잘못된 인자·확인값은 첫 요청 전 거부한다',async()=>{
  const {calls,run}=fixture()
  for(const args of [['--submit'],['--submit','home','home'],['--submit','home','--submit'],
    ['home','--submit'],['--submit',''],['--submit','__proto__'],['--submit','constructor'],
    ['--submit','../home'],['--submit','home?x=1'],['--submit','main'],['--submit','chat#map'],
    ['--submit','파일.xlsx'],['--submit','127,37'],['--submit',base],['--submit','https://example.invalid/']]){
    assert.ok(!(await run(args)).ok)
  }
  for(const bad of [null,'',key.toUpperCase(),key+'\n',key.slice(1),'../',key+'0'])
    assert.ok(!(await run(['--submit','home'],bad)).ok)
  assert.equal(calls.length,0)
})

test('확인 파일·사이트맵·대표 주소·색인 허용 중 하나라도 다르면 제출하지 않는다',async()=>{
  const sitemap=base+'sitemap.xml'
  for(const [target,content] of [
    [proof,()=>response(key+'\n')],[proof,()=>response('\uFEFF'+key)],
    [sitemap,()=>response(xml([base]),'text/xml')],
    [sitemap,()=>response(xml([]).replace('</urlset>','<!--'+xml(pages)+'--></urlset>'),'text/xml')],
    [base,()=>response(html(base+'other/'),'text/html')],
    [base,()=>response(html(base),'text/plain')],
    [base,()=>response(html(base).replace('<head>','<head><meta name="robots" content="noindex">'),'text/html')],
    [base,()=>new Response(html(base),{headers:{'Content-Type':'text/html','X-Robots-Tag':'noindex'}})],
    [pages[1],()=>new Response(null,{status:404})],
    [pages[1],()=>response(html(pages[1]).replace('<head>','<head><link rel="canonical" href="/">'),'text/html')]
  ]){
    const {calls,run}=fixture(url=>url===target?content():undefined)
    assert.ok(!(await run(['--submit','home','geocoding'])).ok)
    assert.ok(!calls.some(c=>c.options.method==='POST'))
  }
})

test('리디렉션과 접수 실패를 재시도하지 않으며 원문 예외와 응답을 노출하지 않는다',async()=>{
  for(const target of [proof,base+'sitemap.xml',base,endpoint]){
    for(const status of [302,403,429,500,0]){
      const {calls,run}=fixture(url=>{
        if(url!==target)return
        if(!status)throw Error(proof)
        return new Response(proof,{status,headers:{location:'https://example.invalid/'}})
      })
      const result=await run(['--submit','home'])
      assert.ok(!result.ok&&!result.submitted&&result.count===0&&result.status===status)
      assert.ok(!JSON.stringify(result).includes(key))
      assert.equal(calls.filter(c=>c.options.method==='POST').length,target===endpoint?1:0)
    }
  }
})

test('사이트맵 바깥에 있거나 닫히지 않은 주소는 허용하지 않는다',async()=>{
  for(const text of [xml([])+'<url><loc>'+base+'</loc></url>',xml([base]).replace('</url>','')]){
    const {calls,run}=fixture(url=>url===base+'sitemap.xml'?response(text,'text/xml'):undefined)
    assert.ok(!(await run(['--submit','home'])).ok)
    assert.ok(!calls.some(c=>c.options.method==='POST'))
  }
})

test('접수 상태가 확인된 뒤 응답을 닫다 실패해도 같은 주소를 다시 전송하지 않는다',async()=>{
  const {calls,run}=fixture(url=>url===endpoint?new Response(new ReadableStream({
    cancel(){throw Error('본문 오류')}
  }),{status:202}):undefined)
  const result=await run(['--submit','home'])
  assert.ok(result.ok&&result.status===202&&result.count===1)
  assert.equal(calls.filter(c=>c.options.method==='POST').length,1)
})
