import {pipeline} from 'node:stream/promises'
import {Readable} from 'node:stream'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {connection,openClient,requireTrafficRole} from './db/access.mjs'
import {mapGuard} from './remote-row.mjs'

// 수집 계정으로 한 번만 실행한다. DB 주소와 자격 정보는 매개변수나 로그에 남기지 않는다.
export async function provision(env,open=openClient,options=connection,authorize=requireTrafficRole){
  const {ITS_API_KEY:api,BOARD_GATE:gate}=env
  if(env.GITHUB_REPOSITORY!=='jsb3182/geo-workbench-infra'||env.GITHUB_REF!=='refs/heads/main'||
    env.GITHUB_EVENT_NAME!=='workflow_dispatch'||env.SEOUL_HEALTH_PROJECT!=='zuthutyiuxhrduypdiay'||
    !/^[0-9a-f]{32}$/i.test(api)||!/^[0-9a-f]{64}$/.test(gate))throw Error('수집 설정 확인')
  const token=createHash('sha256').update(await mapGuard(gate)).digest('hex')
  const sql=await open(options(env))
  try{
    await sql.begin(async tx=>{
      await authorize(tx)
      // 기록되는 명령문과 인수에 키를 포함시키지 않는다. 임시행은 트랜잭션 종료 시 사라진다.
      await tx`create temporary table gw_init(credential text, guard text) on commit drop`
      const copy=await tx`copy pg_temp.gw_init(credential,guard) from stdin`.writable()
      await pipeline(Readable.from([api+'\t'+token+'\n']),copy)
      await tx`select traffic_private.install_traffic(credential,guard) from pg_temp.gw_init`
    })
  }finally{await sql.end({timeout:3})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    await provision(process.env)
    console.log('서울 수집 비밀값 최초 등록 완료')
  }catch{console.error('서울 수집 설정과 일회성 실행 권한 확인 필요');process.exitCode=1}
}
