import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildCache,gridFor} from '../scripts/building-cache.mjs'

const center=[127,38]
const row={type:'Feature',id:'지번',properties:{height:12,usability:'12345',owner:'비공개',grnd_flr:3},
  geometry:{type:'Polygon',coordinates:[[[127,38],[127.0001,38],[127,38.0001],[127,38]]]}}
function fake({features=[row],hit=true,format='image/png'}={}){
  const requests=[]
  const png=Buffer.alloc(40)
  png.set([137,80,78,71,13,10,26,10])
  png.writeUInt32BE(256,16)
  png.writeUInt32BE(256,20)
  const request=async(url,opts)=>{
    requests.push(url)
    assert.equal(url.origin,'http://127.0.0.1:18765')
    assert.equal(opts.redirect,'error')
    if(url.pathname.endsWith('/wfs'))return Response.json({type:'FeatureCollection',features})
    assert.equal(url.pathname,'/geoserver/gwc/service/wmts')
    assert.equal(url.searchParams.get('tilematrix'),'EPSG:900913:18')
    return new Response(png,{headers:{'content-type':format,'geowebcache-cache-result':hit&&requests.length%2?'HIT':'MISS'}})
  }
  return {requests,request}
}
test('건물은 한 번만 읽고 18단계 타일 재요청에서 캐시 적중과 내용까지 확인',async()=>{
  const {requests,request}=fake()
  const {collection,stats}=await buildCache(18765,center,request)
  const {tiles,version}=collection.workbench
  assert.equal(version,1)
  assert.equal(tiles.length,gridFor(center).tiles.length)
  assert.equal(stats.hits,tiles.length)
  assert.equal(requests.length,2*tiles.length+1)
  assert.equal(requests[0].searchParams.get('typeName'),'workbench:buildings')
  assert.equal(requests[0].searchParams.get('maxFeatures'),'650')
  assert.ok(!JSON.stringify(collection).match(/비공개|지번|http:/))
  assert.equal(collection.features[0].properties.height,12)
  assert.ok(collection.features[0].properties.grnd_flr===3)
})
test('경계와 접한 구역의 모든 타일을 중복 없이 생성',()=>{
  const {tiles}=gridFor([126.5625,37.5])
  assert.equal(new Set(tiles.map(t=>t.x)).size,4)
  assert.ok(tiles.length>4&&tiles.length<=25)
})
test('빈 자료, 과다 응답, 잘못된 타일과 미적중은 내보내지 않음',async()=>{
  for(const o of [{features:[]},{features:Array(650).fill(row)},{hit:false},{format:'text/xml'}])
    await assert.rejects(()=>buildCache(18765,center,fake(o).request))
})
test('경위도 반올림으로 면이 무너지거나 범위에서 벗어나면 캐시를 쓰지 않는다',async()=>{
  for(const ring of [
    [[127,38],[127,38],[127,38],[127,38]],
    [[128,38],[128.0001,38],[128,38.0001],[128,38]],
    [[127,38],[127.0001,38],[127,38.0001],[127.0001,38.0001]]
  ]){
    const features=[{...row,geometry:{type:'Polygon',coordinates:[ring]}}]
    await assert.rejects(()=>buildCache(18765,center,fake({features}).request))
  }
})
test('국외, 주소로 변조된 포트, 무한값은 요청 전에 거절',async()=>{
  const {request,requests}=fake()
  for(const [p,c] of [['1234@other',center],[80,center],[18765,[NaN,37]],[18765,[0,0]]])
    await assert.rejects(()=>buildCache(p,c,request))
  assert.equal(requests.length,0)
})
