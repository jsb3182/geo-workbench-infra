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
  check(index.version===1 && (terrain?keys.length===1088:
    Number.isSafeInteger(index.count)&&index.count>=10000&&Number.isSafeInteger(index.skipped)&&
    index.skipped>=0&&keys.length>0&&keys.length<=6800))
  for(const [key,sha] of keys){
    const [x,y]=key.split('-').map(Number)
    check(Number.isInteger(x)&&Number.isInteger(y)&&key===x+'-'+y&&x>=124*scale&&x<132.5*scale&&
      y>=32*scale&&y<40*scale&&typeof sha==='string'&&/^[a-f0-9]{64}$/.test(sha))
  }
}

// 36초 간격의 축소판을 한 장으로 제공해 위치를 고르기 전에는 원본 타일을 요청하지 않는다.
export function overviewTile(out,key,data){
  const [x,y]=key.split('-').map(Number)
  const bytes=gunzipSync(data,{maxOutputLength:901*901*2})
  check(bytes.length===901*901*2)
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
      check(size<=500*MB)
      if(prepare&&layer==='terrain')overviewTile(overview,key,bytes)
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
