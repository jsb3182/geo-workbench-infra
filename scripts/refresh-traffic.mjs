import {openStore,runBatch,collect,exportRows} from './traffic-db.mjs'
import {setTimeout as pause} from 'node:timers/promises'
const [path,target]=process.argv.slice(2)
const key=process.env.ITS_API_KEY?.trim()
if(!path||!target||!/^[a-f\d]{32}$/i.test(key||''))throw Error('적재 설정 누락')
const db=openStore(path)
try{
  let failures=0
  const failureTypes=new Set()
  const result=await runBatch(db,Date.now(),async(job,at)=>{
    if(failures>=8)throw Error('연속 실패 중단')
    await pause(400)
    try{
      const data=await collect(job,at,key)
      if(JSON.stringify(data).includes(key))throw Error('인증 정보 포함')
      failures=0
      return data
    }catch(error){
      failures++
      const kind=error.name==='TimeoutError'?'시간초과':error.name==='TypeError'?'연결':error.name==='SyntaxError'?'응답 형식':'자료 검증'
      failureTypes.add(job.layer+' '+kind)
      throw Error('수집 실패')
    }
  })
  const count=exportRows(db,target)
  const stats=db.prepare("SELECT CASE WHEN id LIKE 'flow-%' THEN 'flow' WHEN id LIKE 'forecast-%' THEN 'forecast' ELSE id END AS category,count(*) AS n FROM traffic_snapshot GROUP BY category").all()
  console.log('저장',result.saved,'오류',result.failed,'한도 보류',result.limited,'유효 자료',count,stats.map(s=>s.category+'='+s.n).join(' '))
  if(result.failed||result.limited)console.log('::warning::수집 누락 · 기존 정상 자료 유지',Array.from(failureTypes).join(', '))
  if(stats.length<5||count<100)throw Error('수집 미완료 · 기존 배포를 유지합니다.')
}finally{db.close()}
