import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {pathToFileURL} from 'node:url'

const MB=1024**2
export const digest=data=>createHash('sha256').update(data).digest('hex')
function check(ok){if(!ok)throw Error('전국 지형·건물의 형식 또는 무결성 검사 실패')}

export function validate(index,layer){
  const terrain=layer==='terrain',scale=terrain?4:10
  const keys=Object.entries(index.tiles)
  if(!terrain){
    check(/^20\d{2}-\d{2}-\d{2}\.\d{1,2}$/.test(index.release))
    check(Object.hasOwn(index.tiles,'1293-360')&&index.count>1403529)
    for(const [group,fields] of [[index.heights,['record','floors','satellite','assumed']],
      [index.footprints,['osm','eastAsia','overture']]]){
      check(fields.every(k=>Number.isSafeInteger(group[k])&&group[k]>=0))
      check(fields.reduce((sum,k)=>sum+group[k],0)===index.count)
    }
    check(index.footprints.osm>1000000&&index.footprints.eastAsia>100000&&index.heights.satellite>100000)
  }
  check(index.version===(terrain?1:2) && (terrain?keys.length===1088:
    Number.isSafeInteger(index.count)&&index.count>=10000&&Number.isSafeInteger(index.skipped)&&
    index.skipped>=0&&keys.length>0&&keys.length<=6800))
  for(const [key,sha] of keys){
    const [x,y]=key.split('-').map(Number)
    check(Number.isInteger(x)&&Number.isInteger(y)&&key===x+'-'+y&&x>=124*scale&&x<132.5*scale&&
      y>=32*scale&&y<40*scale&&typeof sha==='string'&&/^[a-f0-9]{64}$/.test(sha))
  }
}

// 17개 시도 대표 지점과 추가 도시·섬의 320m 범위에 양의 표고가 하나도 없으면 게시하지 않는다.
const places=[
  [126.97838,37.56661],[129.1603,35.1587],[128.595,35.869],[126.6381,37.3924],[126.8515,35.1601],
  [127.3845,36.3504],[129.31,35.54],[127.258,36.4865],[127.03,37.27],[127.73,37.88],
  [127.49,36.64],[127.15,36.81],[127.145,35.825],[126.39,34.81],[129.36,36.02],[128.68,35.23],
  [126.52,33.5],[128.9,37.755],[130.9057,37.4845],[126.56,33.25],[131.86957,37.23991]
]
export function checkLand(key,bytes){
  for(const [lon,lat] of places){
    const x=Math.floor(lon*4),y=Math.floor(lat*4)
    if(key!==x+'-'+y)continue
    const cx=Math.round((lon*4-x)*900),cy=Math.round((y+1-lat*4)*900)
    let land=false
    for(let j=Math.max(0,cy-5);j<=Math.min(900,cy+5);j++){
      let height=0
      for(let i=0;i<=Math.min(900,cx+6);i++){
        height=(height+bytes.readInt16LE((j*901+i)*2))<<16>>16
        if(i>=cx-6&&height>0&&height<=4000)land=true
      }
    }
    if(!land)throw Error(key+' 대표 구역의 육지 표고 누락')
  }
}

// 36초 간격의 축소판을 한 장으로 제공해 위치를 고르기 전에는 원본 타일을 요청하지 않는다.
export function overviewTile(out,key,data){
  const [x,y]=key.split('-').map(Number)
  const bytes=gunzipSync(data,{maxOutputLength:901*901*2})
  check(bytes.length===901*901*2)
  checkLand(key,bytes)
  for(let row=0;row<25;row++){
    let height=0
    const base=((159-y)*25+row)*850+(x-496)*25
    for(let col=0;col<900;col++){
      height=(height+bytes.readInt16LE((row*36*901+col)*2))<<16>>16
      if(col%36===0)out.writeInt16LE(height,(base+col/36)*2)
    }
  }
}

function contents(folder,files){
  check(lstatSync(folder).isDirectory())
  check(JSON.stringify(readdirSync(folder).sort())===JSON.stringify(files.sort()))
}
function read(path,limit,sha){
  const file=lstatSync(path)
  check(file.isFile()&&file.size>0&&file.size<=limit)
  const bytes=readFileSync(path)
  if(sha)check(digest(bytes)===sha)
  return bytes
}
function verify(dir,expected){
  const prepare=expected==='--prepare'
  contents(dir,prepare?['terrain','buildings']:['terrain','buildings','index.json','overview.bin'])
  const meta=prepare?{version:1,built:new Date().toISOString().slice(0,10)}:
    JSON.parse(read(join(dir,'index.json'),1024,expected))
  check(meta.version===1&&/^\d{4}-\d{2}-\d{2}$/.test(meta.built))
  const overview=Buffer.alloc(850*800*2)
  let size=0
  for(const layer of ['terrain','buildings']){
    const folder=join(dir,layer)
    check(lstatSync(folder).isDirectory())
    const index=read(join(folder,'index.json'),MB)
    if(prepare)meta[layer]=digest(index)
    check(meta[layer]===digest(index))
    const data=JSON.parse(index)
    validate(data,layer)
    const keys=Object.keys(data.tiles)
    contents(folder,['index.json',...keys.map(k=>k+'.bin')])
    for(const key of keys){
      const bytes=read(join(folder,key+'.bin'),layer==='terrain'?2*MB:24*MB,data.tiles[key])
      size+=bytes.length
      check(size<=1200*MB)
      if(prepare&&layer==='terrain')overviewTile(overview,key,bytes)
      if(layer==='buildings'&&key==='1293-360'){
        // 포항 대표점 320m 내 실제 보완 외곽과 높이 추정값을 각각 확인한다.
        const rows=JSON.parse(gunzipSync(bytes,{maxOutputLength:64*MB}))
        const local=rows.filter(row=>row.length===6&&row[4]===1&&
          Math.abs(row[3][0][0]-129360000)<1750&&Math.abs(row[3][0][1]-36020000)<1440)
        const known=local.filter(row=>row[5]>=2&&row[5]<=300)
        check(local.length>=30&&known.length>0)
        console.log('포항 외곽 첫 점 표본',local.length,'위성 높이',known.length)
      }
    }
    console.log(layer,keys.length,'타일',data.count||'')
  }
  if(prepare){
    const compressed=gzipSync(overview)
    writeFileSync(join(dir,'overview.bin'),compressed,{flag:'wx'})
    writeFileSync(join(dir,'index.json'),JSON.stringify({...meta,overview:digest(compressed)}),{flag:'wx'})
  }else check(digest(read(join(dir,'overview.bin'),2*MB))===meta.overview)
  console.log('합계',Math.ceil(size/MB),'MiB')
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [dir,expected]=process.argv.slice(2)
  check(expected==='--prepare'||/^[a-f0-9]{64}$/.test(expected))
  verify(dir,expected)
}
