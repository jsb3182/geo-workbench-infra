import {pathToFileURL} from 'node:url'
import {checkMapRow,ensure,seoulPeriod,zones} from './traffic-model.mjs'
import {lookup} from './traffic-keys.mjs'

// 공개 사이트와 서울 DB 직접 검사에서 똑같은 고정 경로를 조회한다.
const root='https://geo-workbench-33r.pages.dev/'
const headers={'Sec-Fetch-Site':'same-origin','X-Map-Client':'geo-workbench',Referer:root}
const samples=['map-layers?layer=event','map-layers?layer=camera&tile=142','map-layers?layer=safe&tile=142',
  'traffic?zone=seoul','traffic?zone=busan','traffic?zone=jeju','map-layers?layer=forecast&section=1']
const labels={event:'돌발',camera:'CCTV',safe:'주의운전',forecast:'교통예측'}

function warning(message){
  console.warn((process.env.GITHUB_ACTIONS==='true'?'::warning::':'경고 · ')+message)
}

export async function checkLive(http=fetch,warn=warning,now=Date.now()){
  async function read(path,tag){
    const res=await http(root+path,{redirect:'error',signal:AbortSignal.timeout(15000),
      headers:tag?{...headers,'If-None-Match':tag}:headers})
    const h=res.headers
    ensure(res.status===(tag?304:200)&&h.get('cache-control')==='private, no-store'&&
      h.get('cross-origin-resource-policy')==='same-origin'&&h.get('x-content-type-options')==='nosniff')
    if(tag){
      ensure(h.get('etag')===tag)
      return
    }
    ensure(/^application\/json(?:\s*;|$)/i.test(h.get('content-type')))
    const {pathname,search}=new URL(path,root)
    const id=lookup(pathname,search)
    const data=await res.json()
    const job=checkMapRow(id,data,now)
    return {path,job,data,etag:h.get('etag')}
  }

  const {data:versions}=await read('map-layers?layer=versions')
  const rows=await Promise.all(samples.map(path=>read(path)))
  const notices=[]
  for(const {job,data} of rows){
    const {layer}=job
    if(Object.hasOwn(versions,layer)){
      const [at,previous]=versions[layer]
      ensure(data.at===at&&data.previous===previous)
    }
    // 지도 전달 여부와 기관 수집 상태는 독립적이다. 이전 자료도 본문·시각 검사를 생략하지 않는다.
    const label=layer==='flow'?zones[job.code][0]+' 소통':labels[layer]
    const delayed=now-data.at>=seoulPeriod(job)*3600000
    if(data.previous||delayed)notices.push(label+(data.previous?' 이전 자료':'')+(delayed?' 갱신 지연':''))
  }
  const {path,data:event,etag}=rows.find(row=>row.job.layer==='event')
  ensure(/^(?:W\/)?"[A-Za-z0-9._:-]{1,128}"$/.test(etag))
  await read(path,etag)
  if(notices.length)warn('교통 자료 확인 필요 · '+notices.join(', '))
  return {at:event.at,previous:event.previous,count:event.items.length}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  // 수집과 게시 캐시가 바뀌는 짧은 구간은 전체 대조를 다시 수행한다.
  for(let i=0;i<3;i++){
    try{
      const result=await checkLive()
      console.log('운영 주소 교통 5종 응답·변경 시각·캐시 일치',result)
      break
    }catch{
      if(i<2)await new Promise(done=>setTimeout(done,17000))
      else{console.error('운영 주소에서 교통 자료와 변경 시각을 대조하지 못했습니다.');process.exitCode=1}
    }
  }
}
