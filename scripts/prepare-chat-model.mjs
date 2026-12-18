import {createHash} from 'node:crypto'
import {lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'

// 외부 입력과 환경변수로 모델이나 검증 기준을 바꿀 수 없도록 공개본 한 개만 고정한다.
const source='https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_K_M.gguf'
const origins=new Set(['https://huggingface.co','https://us.aws.cdn.hf.co','https://cas-bridge.xethub.hf.co'])
export const model=Object.freeze({
  bytes:396705472,partBytes:20*1024*1024,
  sha256:'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a'
})
const partName=index=>'part-'+String(index).padStart(2,'0')+'.bin'

class TemporaryError extends Error{}
async function download(get,signal,bytes){
  let url=new URL(source)
  for(let hop=0;hop<=3;hop++){
    let response
    try{
      response=await get(url,{signal,redirect:'manual',credentials:'omit',headers:{'accept-encoding':'identity'}})
    }catch{throw new TemporaryError()}
    if(response.status===200&&response.body){
      const size=response.headers.get('content-length')
      const encoding=response.headers.get('content-encoding')
      if((size===null||size===String(bytes))&&(!encoding||encoding==='identity'))return response.body
    }
    await response.body?.cancel().catch(()=>{})
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location')
      if(!location||!URL.canParse(location,url))break
      url=new URL(location,url)
      if(url.protocol!=='https:'||!origins.has(url.origin)||url.username||url.password)break
      continue
    }
    if(response.status===429||response.status>=500)throw new TemporaryError()
    throw Error('모델 응답 상태 또는 크기 오류')
  }
  throw Error('모델 다운로드 경로 오류')
}

// 연결이 끊겨도 요청에 쓰인 서명 주소는 오류에 포함하지 않는다.
async function* received(body){
  try{yield* body}catch{throw new TemporaryError()}
}

// 조각 하나만 메모리에 유지한다. 응답 길이를 명시하지 않은 서버도 같은 상한을 적용한다.
async function split(body,dir,{bytes,partBytes}){
  const part=Buffer.alloc(partBytes)
  let total=0,index=0,used=0
  for await(const data of received(body)){
    total+=data.length
    if(total>bytes)throw Error('모델 크기 초과')
    for(let offset=0;offset<data.length;){
      const count=Math.min(data.length-offset,partBytes-used)
      part.set(data.subarray(offset,offset+count),used)
      offset+=count
      used+=count
      if(used===partBytes){
        writeFileSync(join(dir,partName(index++)),part,{flag:'wx'})
        used=0
      }
    }
  }
  if(total!==bytes)throw Error('모델 크기 불일치')
  if(used)writeFileSync(join(dir,partName(index)),part.subarray(0,used),{flag:'wx'})
}

export function verifyParts(dir,{bytes,partBytes,sha256}){
  const count=Math.ceil(bytes/partBytes)
  const names=readdirSync(dir).sort()
  if(names.length!==count||names.some((n,i)=>n!==partName(i)))throw Error('모델 조각 목록 오류')
  const hash=createHash('sha256')
  for(const [i,name] of names.entries()){
    const path=join(dir,name),stat=lstatSync(path)
    if(!stat.isFile()||stat.size!==Math.min(partBytes,bytes-i*partBytes))throw Error('모델 조각 크기 오류')
    hash.update(readFileSync(path))
  }
  if(hash.digest('hex')!==sha256)throw Error('모델 해시 오류')
}

export async function prepareChatModel(dir,get=fetch,spec=model,sleep=pause){
  const root=join(dir,'chat-model')
  const target=join(root,'qwen3-'+spec.sha256.slice(0,8))
  if(!lstatSync(dir).isDirectory())throw Error('배포 폴더 오류')
  if(!lstatSync(root,{throwIfNoEntry:false}))mkdirSync(root)
  if(!lstatSync(root).isDirectory())throw Error('모델 폴더 오류')
  if(lstatSync(target,{throwIfNoEntry:false}))throw Error('이미 존재하는 모델 경로')
  for(let attempt=0;attempt<3;attempt++){
    if(attempt)await sleep(1000*attempt)
    const staging=mkdtempSync(join(root,'.download-'))
    try{
      const body=await download(get,AbortSignal.timeout(120000),spec.bytes)
      await split(body,staging,spec)
      verifyParts(staging,spec)
      renameSync(staging,target)
      return
    }catch(error){
      rmSync(staging,{recursive:true,force:true})
      if(!(error instanceof TemporaryError))throw error
    }
  }
  throw Error('모델 다운로드 재시도 한도 초과')
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]!=='dist')throw Error('배포 폴더 확인 필요')
  await prepareChatModel('dist')
  console.log('브라우저 챗봇 모델 조각과 SHA-256 검증 완료')
}
