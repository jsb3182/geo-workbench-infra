import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {jobs,valid} from '../traffic-model.mjs'

const hour=3600000
const schema=readFileSync(new URL('./sqlite.sql',import.meta.url),'utf8')
export function openStore(path){
  const db=new DatabaseSync(path)
  try{
    db.exec(schema)
    if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('적재 DB 무결성 오류')
    return db
  }catch(error){db.close();throw error}
}

// 월 예산과 직전 시각을 원자적으로 예약한 후에만 외부 수집을 시작한다.
export function reserveJobs(db,at){
  const kst=at+9*hour,month=new Date(kst).toISOString().slice(0,7)
  const take=db.prepare(`INSERT INTO traffic_budget(month,layer,calls) VALUES (?,?,?)
    ON CONFLICT(month,layer) DO UPDATE SET calls=calls+excluded.calls WHERE calls+excluded.calls<=900`)
  const last=db.prepare('SELECT attempted,success FROM traffic_attempt WHERE id=?')
  const reserve=db.prepare('INSERT OR REPLACE INTO traffic_attempt VALUES(?,?,0)')
  let limited=0
  const queue=[]
  db.exec('BEGIN IMMEDIATE')
  try{
    for(const job of jobs){
      const prior=last.get(job.id)
      const interval=(prior?.success?job.period:6)*hour
      if(prior&&Math.floor((prior.attempted+9*hour)/interval)>=Math.floor(kst/interval))continue
      if(!take.run(month,job.layer,job.layer==='camera'?2:1).changes){limited++;continue}
      reserve.run(job.id,at)
      queue.push(job)
    }
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
  return {queue,limited}
}

export function resultWriter(db){
  const save=db.prepare(`INSERT INTO traffic_snapshot VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET at=excluded.at,body=excluded.body WHERE excluded.at>traffic_snapshot.at`)
  const done=db.prepare('UPDATE traffic_attempt SET success=1 WHERE id=? AND attempted=?')
  return (id,at,data)=>{
    db.exec('BEGIN IMMEDIATE')
    try{
      const applied=done.run(id,at).changes
      if(applied)save.run(id,at,JSON.stringify(data))
      db.exec('COMMIT')
      return applied
    }catch(error){db.exec('ROLLBACK');throw error}
  }
}

export function storedRows(db){
  return db.prepare(`SELECT s.id,s.at,s.body,a.success FROM traffic_snapshot s
    JOIN traffic_attempt a ON a.id=s.id`).iterate()
}

export function recordCount(db){
  return db.prepare('SELECT count(*) AS n FROM traffic_snapshot').get().n
}

export function dump(db){
  return {records:db.prepare('SELECT id,at,body FROM traffic_snapshot ORDER BY id').all(),
    stats:db.prepare('SELECT * FROM traffic_budget').all(),
    attempts:db.prepare('SELECT * FROM traffic_attempt').all()}
}
export function restore(db,{records,stats,attempts=[]}){
  const byId=new Map(jobs.map(job=>[job.id,job]))
  const row=db.prepare(`INSERT INTO traffic_snapshot VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET at=excluded.at,body=excluded.body WHERE excluded.at>traffic_snapshot.at`)
  const attempted=db.prepare(`INSERT INTO traffic_attempt VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET attempted=excluded.attempted,success=excluded.success WHERE excluded.attempted>traffic_attempt.attempted`)
  const budget=db.prepare(`INSERT INTO traffic_budget VALUES(?,?,?)
    ON CONFLICT(month,layer) DO UPDATE SET calls=max(calls,excluded.calls)`)
  db.exec('BEGIN IMMEDIATE')
  try{
    for(const r of records){
      const job=byId.get(r.id)
      if(!job||!Number.isSafeInteger(r.at)||r.at>Date.now()+300000||!valid(job,JSON.parse(r.body)))throw Error('저장본 오류')
      row.run(r.id,r.at,r.body)
      attempted.run(r.id,r.at,1)
    }
    for(const a of attempts){
      if(!byId.has(a.id)||!Number.isSafeInteger(a.attempted))throw Error('수집 이력 오류')
      attempted.run(a.id,a.attempted,a.success)
    }
    for(const b of stats){
      if(!/^\d{4}-\d\d$/.test(b.month)||!Number.isInteger(b.calls)||b.calls<0||b.calls>900)throw Error('사용량 오류')
      budget.run(b.month,b.layer,b.calls)
    }
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
}
