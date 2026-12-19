import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {gunzipSync} from 'node:zlib'
import {digest,validate} from './check-national.mjs'

// 읍·면과 외곽의 고정 표본이다. 운영자의 조사 좌표나 브라우저 입력을 받지 않는다.
const sites={
 '강원 평창읍':[128.3901,37.3708],'인제읍':[128.1703,38.0696],'보은읍':[127.7177,36.4844],'부여읍':[126.9098,36.2756],
 '곡성읍':[127.2918,35.282],'영양읍':[129.1124,36.6669],'하동읍':[127.7513,35.0672],'구좌읍':[126.851,33.523],
 '문산읍':[126.785,37.855],'대관령면':[128.7083,37.6737],'산청읍':[127.8735,35.4154],'광주 외곽':[126.7443,35.1384]
}

export function coverage(lon,lat,load){
  const dx=160/(111320*Math.cos(lat*Math.PI/180)),dy=160/111000
  const ids=new Set()
  let publicExtra=0,satellite=0
  // 첫 꼭짓점 기준 표본이다. 화면은 외곽 전체와의 교차로 판정하므로 개수가 다를 수 있다.
  for(let x=Math.floor((lon-dx)*10);x<=Math.floor((lon+dx)*10);x++){
    for(let y=Math.floor((lat-dy)*10);y<=Math.floor((lat+dy)*10);y++){
      for(const [id,height,floors,rings,source,estimate] of load(x+'-'+y)){
        const [u,v]=rings[0]
        if(!Number.isInteger(u)||!Number.isInteger(v)||!Number.isSafeInteger(id)||id<1||
          ![0,1,2].includes(source)||!Number.isFinite(estimate)||
          (estimate!==0&&(estimate<2||estimate>300||height!==0||floors!==0)))throw Error('표본 형식 확인 필요')
        if(Math.abs(u/1e6-lon)>dx||Math.abs(v/1e6-lat)>dy||ids.has(id))continue
        ids.add(id)
        if(source)publicExtra++
        if(estimate)satellite++
      }
    }
  }
  return {total:ids.size,publicExtra,satellite}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  // 전체 디렉터리와 해시를 검사한 뒤 같은 검증본의 표본만 압축 해제한다.
  const folder=join(process.argv[2],'buildings')
  const index=JSON.parse(readFileSync(join(folder,'index.json')))
  validate(index,'buildings')
  function load(key){
    if(!Object.hasOwn(index.tiles,key))return []
    const raw=readFileSync(join(folder,key+'.bin'))
    if(raw.length>24*1024**2||digest(raw)!==index.tiles[key])throw Error('표본 무결성 확인 필요')
    return JSON.parse(gunzipSync(raw,{maxOutputLength:64*1024**2}))
  }
  let added=0,estimated=0
  for(const [name,p] of Object.entries(sites)){
    const {total,publicExtra,satellite}=coverage(...p,load)
    console.log(name,'표본 외곽',total,'추가 출처',publicExtra,'위성 높이',satellite)
    if(!total)console.warn('::warning::'+name+' 주변 표본에 건물이 없습니다.')
    if(publicExtra)added++
    if(satellite)estimated++
  }
  if(!added||!estimated)throw Error('읍·면 지역 외곽 또는 추정치 전체 누락')
}
