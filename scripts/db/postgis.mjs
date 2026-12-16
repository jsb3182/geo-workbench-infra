import {isDeepStrictEqual} from 'node:util'
import {checkBatch,ensure} from '../traffic-model.mjs'
import {requireTrafficRole} from './access.mjs'

const pointLayers=['event','safe','camera']

// 잠금 후 시각을 먼저 대조한다. 같은 내용은 확인 시각만 갱신하고 변경 건수에서 제외한다.
async function syncSnapshots(tx,records){
  const versions=await tx`select id,at::float8 as at from traffic_private.snapshot`
  const latest=new Map(versions.map(r=>[r.id,r.at]))
  const pending=records.filter(r=>!latest.has(r.id)||r.at>latest.get(r.id))
  if(!pending.length)return {changed:0,layers:[]}
  const changed=await tx`with incoming as materialized (
      select id,at,body::jsonb as body from jsonb_to_recordset(${tx.json(pending)}) as v(id text,at bigint,body text)
    ), checked as (
      update traffic_private.snapshot s set at=i.at from incoming i
      where s.id=i.id and s.at<i.at and s.body=i.body returning s.id
    )
    insert into traffic_private.snapshot as s(id,at,body)
    select id,at,body from incoming where id not in (select id from checked)
    on conflict(id) do update set at=excluded.at,body=excluded.body where excluded.at>s.at returning id`
  return {changed:changed.length,layers:pending.map(row=>row.id).filter(id=>pointLayers.includes(id))}
}

// 공간점은 UPDATE 권한 없이 삭제·이동·누락만 반영한다. 재전송본으로 좌표 오류를 덮지 않는다.
async function syncPoints(tx,layers){
  if(!layers.length)return
  await tx`with incoming as materialized (
      select s.id as layer,p.id,p.x,p.y from traffic_private.snapshot s
      cross join lateral jsonb_to_recordset(s.body->'items') as p(id text,x float8,y float8)
      where s.id in ${tx(layers)}
    )
    delete from traffic_private.point g where g.layer in ${tx(layers)} and not exists (
      select from incoming p where p.layer=g.layer and p.id=g.feature_id
        and p.x=st_x(g.geom) and p.y=st_y(g.geom)
    )`
  await tx`insert into traffic_private.point(layer,feature_id,geom)
    select s.id,p.id,st_setsrid(st_makepoint(p.x,p.y),4326)
    from traffic_private.snapshot s
    cross join lateral jsonb_to_recordset(s.body->'items') as p(id text,x float8,y float8)
    where s.id in ${tx(layers)}
      and not exists (select from traffic_private.point g where g.layer=s.id and g.feature_id=p.id)`
}

// 수집 순서가 바뀌어도 이전 성공본과 월 사용량이 후퇴하지 않는다.
export async function saveAndRead(sql,batch){
  checkBatch(batch)
  return sql.begin(async tx=>{
    await requireTrafficRole(tx)
    await tx`select pg_advisory_xact_lock(48210492)`
    const {changed,layers}=await syncSnapshots(tx,batch.records)
    await tx`insert into traffic_private.attempt as a
      select * from jsonb_to_recordset(${tx.json(batch.attempts)}) as v(id text,attempted bigint,success smallint)
      where not exists (select from traffic_private.attempt old where old.id=v.id and old.attempted>=v.attempted)
      on conflict(id) do update set attempted=excluded.attempted,success=excluded.success where excluded.attempted>a.attempted`
    await tx`insert into traffic_private.budget as b
      select * from jsonb_to_recordset(${tx.json(batch.stats)}) as v(month text,layer text,calls integer)
      where not exists (select from traffic_private.budget old where old.month=v.month and old.layer=v.layer and old.calls>=v.calls)
      on conflict(month,layer) do update set calls=excluded.calls where excluded.calls>b.calls`
    await syncPoints(tx,layers)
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
    return {records,attempts,stats,points,changed}
  })
}
