// 방문자의 주소, 좌표, 질문은 받지 않는다. 각 지역은 공개된 고정 범위다.
export const zones={"seoul":["서울 도심",126.98,37.565],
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

export const sections=Array.from({length:71},(_,i)=>i+1).flatMap(n=>[66,68].includes(n)?[n]:[n,n*100+1])
export function lookup(path,query){
  if(path==='/traffic'&&query.startsWith('?zone=')){
    const zone=query.slice(6)
    if(Object.hasOwn(zones,zone))return 'flow-'+zone
  }
  if(path!=='/map-layers')return
  if(query==='?layer=versions')return 'versions'
  if(query==='?layer=event')return 'event'
  const match=query.match(/^\?layer=(safe|camera)&tile=(0|[1-9]\d{0,2})$/)
  if(match&&+match[2]<221)return match[1]+'-'+match[2]
  const section=query.match(/^\?layer=forecast&section=([1-9]\d{0,3})$/)
  if(section&&sections.includes(+section[1]))return 'forecast-'+section[1]
}
