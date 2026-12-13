import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {unseal,restore} from './transfer.mjs'
import {openStore} from './traffic-db.mjs'

const packet=readFileSync(process.argv[2],'utf8').trim()
const key=process.env.ITS_API_KEY?.trim()
const data=unseal(packet,key)
const db=openStore(':memory:')
restore(db,data)
const count=db.prepare('SELECT count(*) AS n FROM traffic_snapshot').get().n
db.close()
if(count<100)throw Error('첫 수집본 완성 필요')
const pieces=packet.match(/.{1,44000}/g)
if(pieces.length>32)throw Error('암호화 전송 용량 초과')
const repo='jsb3182/geo-workbench-infra'
function run(args,input){
  const env={...process.env}
  delete env.ITS_API_KEY
  execFileSync('gh',[...args,'--repo',repo],{env,input,stdio:['pipe','ignore','inherit'],windowsHide:true,timeout:60000})
}
function set(name,value){
  run(['secret','set',name,'--env','production'],value)
}
for(const [i,value] of pieces.entries())set('ITS_DATA_'+String(i).padStart(2,'0'),value)
set('ITS_PARTS',String(pieces.length))
console.log('검증 및 암호화 전송 완료',count,'항목',pieces.length,'조각')
if(process.argv.includes('--publish'))run(['workflow','run','deploy-web.yml','--ref','main'])
