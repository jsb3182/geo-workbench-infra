import proj4 from 'proj4'
import {writeFile} from 'node:fs/promises'
import {isAbsolute,extname} from 'node:path'
import {pathToFileURL} from 'node:url'

// 웹과 같은 잠금 버전과 좌표계를 사용한다. 외부에 변환 요청을 보내지 않는다.
const crs='+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs'
const invalid=()=>Error('통합건물 응답이 비었거나 거리 보기 범위를 초과합니다.')
export function gridFor(center){
  const [lon,lat]=center
  if(center.length!==2||!center.every(Number.isFinite)||lon<124||lon>132.5||lat<32||lat>40)throw invalid()
  const [e,n]=proj4(crs,center)
  const corners=[[-160,-160],[160,-160],[-160,160],[160,160]].map(([x,y])=>proj4(crs,'EPSG:4326',[e+x,n+y]))
  const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1])
  const bbox=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)].map(v=>Number(v.toFixed(7)))
  const col=lon=>Math.floor((lon+180)*262144/360)
  const row=lat=>Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*131072)
  const tiles=[]
  for(let x=col(bbox[0]);x<=col(bbox[2]);x++)
    for(let y=row(bbox[3]);y<=row(bbox[1]);y++)tiles.push({x,y})
  return {bbox,tiles}
}

async function read(response,type,limit){
  if(!response.ok||!response.body||!response.headers.get('content-type')?.toLowerCase().startsWith(type))
    throw Error('GeoServer 응답 형식을 확인하세요. HTTP '+response.status)
  const chunks=[]
  let size=0
  for await(const bytes of response.body){
    size+=bytes.length
    if(size>limit)throw invalid()
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

function featuresOf(json,[west,south,east,north]){
  if(json.type!=='FeatureCollection'||!Array.isArray(json.features)||!json.features.length||
    json.features.length>=650||Number(json.totalFeatures)>=650)throw invalid()
  let faces=0,points=0
  return json.features.map(({geometry,properties})=>{
    const {coordinates,type}=geometry
    const polys=type==='Polygon'?[coordinates]:type==='MultiPolygon'?coordinates:[]
    if(!polys.length||(faces+=polys.length)>650)throw invalid()
    let overlaps=false
    for(const polygon of polys){
      if(!polygon.length||polygon.length>40)throw invalid()
      for(const ring of polygon){
        if(ring.length<4||ring.length>1200||(points+=ring.length)>30000)throw invalid()
        let area=0
        for(const [i,p] of ring.entries()){
          if(p.length!==2||!p.every(Number.isFinite))throw invalid()
          if(i)area+=(ring[i-1][0]-west)*(p[1]-south)-(p[0]-west)*(ring[i-1][1]-south)
        }
        if(!area||ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw invalid()
      }
      const xs=polygon[0].map(p=>p[0]),ys=polygon[0].map(p=>p[1])
      if(Math.min(...xs)<=east&&Math.max(...xs)>=west&&Math.min(...ys)<=north&&Math.max(...ys)>=south)overlaps=true
    }
    if(!overlaps)throw invalid()
    const {height,usability,grnd_flr,ugrnd_flr}=properties
    return {type:'Feature',properties:{height,usability,grnd_flr,ugrnd_flr},geometry:{type,coordinates}}
  })
}

export async function buildCache(port,center,request=fetch){
  if(!Number.isInteger(port)||port<1024||port>65535)throw invalid()
  const {tiles,bbox}=gridFor(center)
  const get=(path,params)=>{
    const url=new URL('http://127.0.0.1:'+port+'/geoserver/'+path)
    url.search=new URLSearchParams(params)
    return request(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(30000)})
  }
  const layer='workbench:buildings'
  // 원래 도형을 한 번 읽어 타일 경계에서 건물이 잘리는 현상을 피한다.
  const start=performance.now()
  const response=await get('wfs',{service:'WFS',version:'1.0.0',request:'GetFeature',typeName:layer,
    outputFormat:'application/json',srsName:'EPSG:4326',maxFeatures:'650',bbox:bbox.join(',')+',EPSG:4326'})
  const features=featuresOf(JSON.parse(await read(response,'application/json',5*1024*1024)),bbox)
  const stats={wfsMs:Math.round(performance.now()-start),firstMs:0,repeatMs:0,hits:0,warm:0}
  const images=[]
  for(const {x,y} of tiles){
    const query={service:'WMTS',request:'GetTile',version:'1.0.0',layer,style:'',format:'image/png',
      tilematrixset:'EPSG:900913',tilematrix:'EPSG:900913:18',tilecol:String(x),tilerow:String(y)}
    let png
    for(const repeat of [false,true]){
      const t=performance.now()
      const res=await get('gwc/service/wmts',query)
      const bytes=await read(res,'image/png',512*1024)
      stats[repeat?'repeatMs':'firstMs']+=performance.now()-t
      if(bytes.length<33||bytes.readUInt32BE(0)!==0x89504e47||bytes.readUInt32BE(16)!==256||bytes.readUInt32BE(20)!==256)throw invalid()
      if(!repeat&&res.headers.get('geowebcache-cache-result')?.toUpperCase()==='HIT')stats.warm++
      if(repeat){
        if(res.headers.get('geowebcache-cache-result')?.toUpperCase()!=='HIT'||!bytes.equals(png))
          throw Error('두 번째 WMTS 응답의 GeoWebCache 적중 또는 타일 내용이 일치하지 않습니다.')
        stats.hits++
      }else png=bytes
    }
    images.push({x,y,png:png.toString('base64')})
  }
  for(const key of ['firstMs','repeatMs'])stats[key]=Math.round(stats[key]*10)/10
  const workbench={version:1,center,created:new Date().toISOString(),tiles:images}
  return {collection:{type:'FeatureCollection',features,workbench},stats}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [port,x,y,file]=process.argv.slice(2)
  try{
    if(!file||!isAbsolute(file)||/^(?:\\\\|\/\/)/.test(file)||extname(file).toLowerCase()!=='.geojson')throw invalid()
    const {collection,stats}=await buildCache(Number(port),[Number(x),Number(y)])
    const output=JSON.stringify(collection)
    if(Buffer.byteLength(output)>5*1024*1024)throw invalid()
    await writeFile(file,output,{flag:'wx',mode:0o600})
    console.log('건물 '+collection.features.length+'건, WFS '+stats.wfsMs+'ms, WMTS '+stats.hits+'장 재조회 적중, 최초 조회 중 적중 '+stats.warm+'장, 최초 '+stats.firstMs+'ms / 재조회 '+stats.repeatMs+'ms')
  }catch(e){
    console.error(/^(?:통합건물|두 번째|GeoServer)/.test(e.message)?e.message:'건물 캐시 생성을 중단했습니다. 입력과 신규 출력 경로를 확인하세요.')
    process.exitCode=1
  }
}
