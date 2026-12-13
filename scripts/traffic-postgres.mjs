import {X509Certificate} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {jobs,valid,zones} from './traffic-db.mjs'

const byId=new Map(jobs.map(job=>[job.id,job]))
const layers=new Set(jobs.map(job=>job.layer))
const pointLayers=['event','safe','camera']
function ensure(ok){
  if(!ok)throw Error('교통 자료 또는 권한 검증 실패')
}
export async function openClient(options){
  const {default:postgres}=await import('postgres')
  return postgres(options)
}
export function connection(env){
  const {TRAFFIC_POOL_HOST:host,TRAFFIC_DB_PASSWORD:password,SEOUL_HEALTH_PROJECT:project}=env
  ensure(/^aws-\d+-ap-northeast-2\.pooler\.supabase\.com$/.test(host)&&/^[a-z]{20}$/.test(project)&&password?.length>=24)
  const ca=env.TRAFFIC_DB_CA?.trim()
  ensure(ca&&new X509Certificate(ca).ca)
  return {host,port:5432,user:'geo_traffic_sync.'+project,password,database:'postgres',
    max:1,prepare:false,ssl:{ca,rejectUnauthorized:true},connect_timeout:12,idle_timeout:10,onnotice:()=>{}}
}
function fields(row,allowed){
  ensure(row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).every(k=>allowed.includes(k)))
}
function text(v,n){
  return typeof v==='string'&&v.length<=n
}
function checkBody(job,data){
  ensure(valid(job,data))
  const layer=job.layer
  if(layer==='forecast'){
    fields(data,['date','hour','main','detour'])
    ensure(typeof data.date==='string'&&typeof data.hour==='string')
    return
  }
  if(layer==='flow'){
    fields(data,['area','items','count'])
    ensure(data.area===zones[job.code][0])
    for(const item of data.items){
      fields(item,['road','speed','time','link'])
      ensure(text(item.road,60)&&Number.isFinite(item.speed)&&item.speed>=0&&item.speed<=250
        &&/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(item.time)&&typeof item.link==='string'&&/^\d{1,18}$/.test(item.link))
    }
    return
  }
  fields(data,['items'])
  if(layer==='camera')ensure(data.items.length>0)
  const keys=['x','y','kind','name','id']
  if(layer==='camera')keys.push('url')
  else keys.push('detail')
  if(layer==='event')keys.push('blocked')
  for(const [i,p] of data.items.entries()){
    fields(p,keys)
    ensure(Number.isFinite(p.x)&&Number.isFinite(p.y)&&text(p.name,483)&&p.id===layer+':'+i)
    if(layer==='event')ensure(['work','accident','other'].includes(p.kind)&&typeof p.blocked==='boolean')
    else ensure(p.kind===layer)
    if(layer!=='camera')ensure(text(p.detail,240))
    else if(p.url!==undefined){
      ensure(text(p.url,2048))
      const url=new URL(p.url)
      ensure(url.origin==='https://cctvsec.ktict.co.kr'&&!url.search&&!url.hash&&!url.username&&!url.password)
    }
  }
}
export function checkBatch({records,attempts,stats}){
  const now=Date.now()+300000
  const stamp=n=>Number.isSafeInteger(n)&&n>0&&n<=now
  const at=new Map()
  for(const row of records){
    const job=byId.get(row.id)
    ensure(job&&!at.has(row.id)&&stamp(row.at))
    at.set(row.id,row.at)
    checkBody(job,JSON.parse(row.body))
  }
  ensure(at.size===jobs.length)
  for(const a of attempts){
    ensure(stamp(a.attempted)&&a.attempted>=at.get(a.id)&&[0,1].includes(a.success))
    at.delete(a.id)
  }
  ensure(!at.size)
  const used=new Set()
  for(const b of stats){
    const key=b.month+'-'+b.layer
    ensure(layers.has(b.layer)&&/^\d{4}-(0[1-9]|1[0-2])$/.test(b.month)&&!used.has(key)
      &&Number.isInteger(b.calls)&&b.calls>=0&&b.calls<=900)
    used.add(key)
  }
  ensure(new Set(stats.map(b=>b.layer)).size===layers.size)
}

// 수집 순서가 바뀌어도 이전 성공본과 월 사용량이 후퇴하지 않는다.
export async function saveAndRead(sql,batch){
  checkBatch(batch)
  return sql.begin(async tx=>{
    await tx`set local statement_timeout='30s'`
    await tx`set local lock_timeout='5s'`
    const [role]=await tx`select current_user as name,
      set_config('search_path','pg_catalog,'||extnamespace::regnamespace::text,true)
      from pg_extension where extname='postgis'`
    ensure(role?.name==='geo_traffic_sync')
    const [privilege]=await tx`select not (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication or rolinherit)
      and not exists (select from pg_auth_members where member=pg_roles.oid)
      and not has_schema_privilege(current_user,'traffic_private','create')
      and not has_schema_privilege('anon','traffic_private','usage')
      and not has_schema_privilege('authenticated','traffic_private','usage') as restricted
      from pg_roles where rolname=current_user`
    ensure(privilege?.restricted)
    const [access]=await tx`select count(*)::int as n,
      bool_and(relrowsecurity and not has_table_privilege(current_user,oid,'TRUNCATE')
        and not has_table_privilege('anon',oid,'SELECT')
        and not has_table_privilege('authenticated',oid,'SELECT')) as locked
      from pg_class where relnamespace='traffic_private'::regnamespace and relkind='r'`
    ensure(access.n===4&&access.locked)
    await tx`select pg_advisory_xact_lock(48210492)`
    const changed=await tx`insert into traffic_private.snapshot as s(id,at,body)
      select id,at,body::jsonb from jsonb_to_recordset(${tx.json(batch.records)}) as v(id text,at bigint,body text)
      on conflict(id) do update set at=excluded.at,body=excluded.body where excluded.at>s.at returning id`
    await tx`insert into traffic_private.attempt as a
      select * from jsonb_to_recordset(${tx.json(batch.attempts)}) as v(id text,attempted bigint,success smallint)
      on conflict(id) do update set attempted=excluded.attempted,success=excluded.success where excluded.attempted>a.attempted`
    await tx`insert into traffic_private.budget as b
      select * from jsonb_to_recordset(${tx.json(batch.stats)}) as v(month text,layer text,calls integer)
      on conflict(month,layer) do update set calls=excluded.calls where excluded.calls>b.calls`
    for(const {id} of changed){
      if(!pointLayers.includes(id))continue
      await tx`delete from traffic_private.point where layer=${id}`
      await tx`insert into traffic_private.point
        select s.id,p.id,st_setsrid(st_makepoint(p.x,p.y),4326)
        from traffic_private.snapshot s, jsonb_to_recordset(s.body->'items') as p(id text,x float8,y float8)
        where s.id=${id}`
    }
    const records=await tx`select id,at::float8 as at,body::text as body from traffic_private.snapshot order by id`
    const attempts=await tx`select id,attempted::float8 as attempted,success from traffic_private.attempt order by id`
    const stats=await tx`select month,layer,calls from traffic_private.budget order by month,layer`
    checkBatch({records,attempts,stats})
    let points=0
    const source=new Map(batch.records.map(r=>[r.id,r]))
    for(const row of records){
      const before=source.get(row.id)
      const data=JSON.parse(row.body)
      ensure(row.at>before.at||row.at===before.at&&isDeepStrictEqual(data,JSON.parse(before.body)))
      if(pointLayers.includes(row.id))points+=data.items.length
    }
    for(const a of batch.attempts){
      const saved=attempts.find(v=>v.id===a.id)
      ensure(saved.attempted>a.attempted||saved.attempted===a.attempted&&saved.success===a.success)
    }
    for(const b of batch.stats)ensure(stats.some(v=>v.month===b.month&&v.layer===b.layer&&v.calls>=b.calls))
    const [geo]=await tx`select (select count(*)::int from traffic_private.point) as n,count(*)::int as matched
      from traffic_private.snapshot s
      cross join lateral jsonb_to_recordset(s.body->'items') as p(id text,x float8,y float8)
      join traffic_private.point g on g.layer=s.id and g.feature_id=p.id
        and st_x(g.geom)=p.x and st_y(g.geom)=p.y
      where s.id in ('event','safe','camera')`
    ensure(points===geo.n&&points===geo.matched)
    return {records,attempts,stats,points,changed:changed.length}
  })
}
