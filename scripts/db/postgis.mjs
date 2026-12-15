import {isDeepStrictEqual} from 'node:util'
import {checkBatch,ensure} from '../traffic-model.mjs'
import {requireTrafficRole} from './access.mjs'

const pointLayers=['event','safe','camera']

// 수집 순서가 바뀌어도 이전 성공본과 월 사용량이 후퇴하지 않는다.
export async function saveAndRead(sql,batch){
  checkBatch(batch)
  return sql.begin(async tx=>{
    await requireTrafficRole(tx)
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
