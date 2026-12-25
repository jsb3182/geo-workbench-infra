import {pathToFileURL} from 'node:url'
import {ensure,checkBody} from './traffic-model.mjs'

// 실제 Pages 런타임을 거친다. 비밀값·브라우저 쿠키·사용자 위치를 쓰지 않는다.
const root='https://geo-workbench-33r.pages.dev/'
const headers={'Sec-Fetch-Site':'same-origin','X-Map-Client':'geo-workbench',Referer:root}
export async function checkLive(http=fetch){
  async function read(layer,tag){
    const res=await http(root+'map-layers?layer='+layer,{redirect:'error',signal:AbortSignal.timeout(15000),
      headers:tag?{...headers,'If-None-Match':tag}:headers})
    ensure(res.status===(tag?304:200)&&res.headers.get('cache-control')?.includes('no-store')&&
      res.headers.get('cross-origin-resource-policy')==='same-origin'&&res.headers.get('x-content-type-options')==='nosniff')
    return res
  }
  const versions=await (await read('versions')).json()
  ensure(Object.keys(versions).length===3)
  for(const key of ['event','safe','camera']){
    const pair=versions[key]
    ensure(Array.isArray(pair)&&pair.length===2&&Number.isSafeInteger(pair[0])&&pair[0]>0&&pair[0]<=Date.now()+300000&&typeof pair[1]==='boolean')
  }
  const response=await read('event')
  const etag=response.headers.get('etag')
  const {previous,at,...body}=await response.json()
  ensure(etag&&at===versions.event[0]&&previous===versions.event[1])
  checkBody({layer:'event'},body)
  ensure((await read('event',etag)).headers.get('etag')===etag)
  return {at,previous,count:body.items.length}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  // 교통 수집과 게시 캐시가 바뀌는 짧은 구간은 전체 시각 대조를 다시 수행한다.
  for(let i=0;i<3;i++){
    try{
      const result=await checkLive()
      console.log('운영 주소의 변경 시각·돌발·캐시 재검증 통과',result)
      break
    }catch{
      if(i<2)await new Promise(done=>setTimeout(done,17000))
      else{console.error('운영 주소에서 변경 시각과 돌발 자료를 대조하지 못했습니다.');process.exitCode=1}
    }
  }
}
