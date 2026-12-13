import {openStore,exportRows} from './traffic-db.mjs'
import {packetFrom,restore,unseal} from './transfer.mjs'
const [path,target]=process.argv.slice(2)
const db=openStore(path)
try{
  const incoming=unseal(packetFrom(process.env),process.env.ITS_API_KEY?.trim())
  restore(db,incoming)
  const count=exportRows(db,target)
  const stats=db.prepare("SELECT CASE WHEN id LIKE 'flow-%' THEN 'flow' WHEN id LIKE 'forecast-%' THEN 'forecast' ELSE id END AS category,count(*) AS n FROM traffic_snapshot GROUP BY category").all()
  console.log('저장 검증',count,stats.map(s=>s.category+'='+s.n).join(' '))
  if(stats.length<5||count<100)throw Error('수집 미완료 · 기존 배포를 유지합니다.')
}finally{db.close()}
