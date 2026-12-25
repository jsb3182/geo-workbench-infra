import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {readStore,unseal,packetParts,verifyTransfer} from './transfer.mjs'
import {digest,reportTimes} from './traffic-proof.mjs'
import {jobs} from './traffic-model.mjs'

const packet=readFileSync(process.argv[2],'utf8').trim()
const key=process.env.ITS_API_KEY?.trim()
const batch=unseal(packet,key)
const count=verifyTransfer(batch)
const args=process.argv.slice(3)
const store=args.indexOf('--store')
const path=store>=0?args[store+1]:''
if(!path||args.length!==3||store!==0||!['--verify-only','--publish','--stage'].includes(args[2]))
  throw Error('기존 수집 DB와 전송 방식을 확인하세요.')
const proof=digest(batch)
if(digest(readStore(path))!==proof)throw Error('기존 DB와 전송본이 일치하지 않습니다.')
console.log('기존 DB와 전송본 일치',count)
console.log('검증한 전송본 SHA-256',proof)
reportTimes(batch,jobs)
if(args[2]!=='--verify-only')publish()

function publish(){
  const pieces=packetParts(packet)
  for(const [i,value] of pieces.entries())set('ITS_DATA_'+String(i).padStart(2,'0'),value)
  set('ITS_PARTS',String(pieces.length))
  console.log('검증 및 암호화 전송 완료',count,'항목',pieces.length,'조각')
  if(args[2]==='--publish')run(['workflow','run','deploy-web.yml','--ref','main'])
}

function run(args,input){
  const repo='jsb3182/geo-workbench-infra'
  const env={...process.env}
  delete env.ITS_API_KEY
  execFileSync('gh',[...args,'--repo',repo],{env,input,stdio:['pipe','ignore','inherit'],windowsHide:true,timeout:60000})
}
function set(name,value){
  run(['secret','set',name,'--env','production'],value)
}
