// 방문자의 주소, 좌표, 질문은 받지 않는다. 각 지역은 공개된 고정 범위다.
const zones={"seoul":["서울 도심",126.98,37.565],
  "gangnam":["서울 강남",127.03,37.5],
  "yeouido":["서울 여의도",126.925,37.525],
  "incheon":["인천",126.706,37.456],
  "suwon":["수원",127.03,37.27],
  "seongnam":["성남",127.13,37.43],
  "goyang":["고양",126.83,37.66],
  "busan":["부산",129.075,35.18],
  "daegu":["대구",128.6,35.87],
  "daejeon":["대전",127.39,36.35],
  "gwangju":["광주광역시",126.87,35.15],
  "ulsan":["울산",129.31,35.54],
  "sejong":["세종",127.29,36.49],
  "gangneung":["강릉",128.9,37.755],
  "wonju":["원주",127.94,37.34],
  "chuncheon":["춘천",127.73,37.88],
  "cheongju":["청주",127.49,36.64],
  "cheonan":["천안",127.15,36.81],
  "jeonju":["전주",127.145,35.825],
  "mokpo":["목포",126.39,34.81],
  "pohang":["포항",129.36,36.02],
  "changwon":["창원",128.68,35.23],
  "jeju":["제주",126.52,33.5],
  "jejuSouth":["서귀포",126.56,33.25]}
const root='https://geo-workbench-33r.pages.dev'
const reject=(status,cause='invalid')=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Traffic-Status':cause}})
export async function onRequest({request,env}){
  const url=new URL(request.url)
  const code=url.searchParams.get('zone')
  if(request.method!=='GET'||!Object.hasOwn(zones,code)||request.url!==root+'/traffic?zone='+code||
     request.headers.get('sec-fetch-site')!=='same-origin'||request.headers.get('referer')!==root+'/'||
     request.headers.get('x-map-client')!=='geo-workbench')return reject(404)
  const cache=caches.default, id=new Request(url.href)
  const hit=await cache.match(id)
  if(hit)return hit
  if(!env.ITS_API_KEY)return reject(503)
  const [area,x,y]=zones[code]
  const args=new URLSearchParams({apiKey:env.ITS_API_KEY.trim(),type:'all',drcType:'all',getType:'json',
    minX:(x-.02).toFixed(3),maxX:(x+.02).toFixed(3),minY:(y-.02).toFixed(3),maxY:(y+.02).toFixed(3)})
  let phase='connect'
  try{
    const response=await fetch('https://openapi.its.go.kr:9443/trafficInfo?'+args,{redirect:'manual',headers:{Accept:'application/json'},signal:AbortSignal.timeout(12000)})
    if(!response.ok)return reject(502,'source-'+response.status)
    phase='decode'
    const data=await response.json()
    if(String(data.header?.resultCode)!=='0'||!data.body)return reject(502,'unavailable')
    phase='format'
    const rows=[]
    for(const r of data.body.items||[]){
      const date=String(r.createdDate),speed=Number(r.speed),link=String(r.linkId)
      if(!/^\d{14}$/.test(date)||!/^\d{1,18}$/.test(link)||!r.roadName||!String(r.speed??'').trim()||!(speed>=0&&speed<=250))continue
      const time=date.replace(/^(....)(..)(..)(..)(..)..$/,'$1-$2-$3 $4:$5')
      rows.push({road:String(r.roadName).slice(0,60),speed,time,link})
    }
    rows.sort((a,b)=>b.time.localeCompare(a.time)||a.speed-b.speed)
    const result=Response.json({area,count:rows.length,items:rows.slice(0,8)},
      {headers:{'Cache-Control':'public, max-age=1800','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}})
    await cache.put(id,result.clone()).catch(()=>{})
    return result
  }catch{return reject(502,phase)}
}
