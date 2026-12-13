import {openStore,runBatch,collect} from './traffic-db.mjs'
import {dump,seal} from './transfer.mjs'
import {writeFileSync,renameSync} from 'node:fs'
import {setTimeout as pause} from 'node:timers/promises'

const [path,target]=process.argv.slice(2)
const key=process.env.ITS_API_KEY?.trim()
if(!path||!target||!/^[a-f\d]{32}$/i.test(key||''))throw Error('적재 설정 누락')
const db=openStore(path)
try{
  let failures=0
  const result=await runBatch(db,Date.now(),async(job,at)=>{
    if(failures>=8)throw Error('연속 실패 중단')
    await pause(550)
    try{
      const data=await collect(job,at,key)
      if(JSON.stringify(data).includes(key))throw Error('인증 정보 포함')
      failures=0
      return data
    }catch{failures++;throw Error('수집 실패')}
  })
  const state=dump(db)
  console.log('저장',result.saved,'오류',result.failed,'한도 보류',result.limited,'유효 자료',state.records.length)
  if(state.records.length<100)throw Error('수집 미완료 · 기존 배포를 유지합니다.')
  writeFileSync(target+'.tmp',seal(state,key))
  renameSync(target+'.tmp',target)
}finally{db.close()}
