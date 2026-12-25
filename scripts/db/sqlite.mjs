import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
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
  const last=db.prepare(`SELECT s.at,a.attempted,a.success FROM (SELECT ? AS id) j
    LEFT JOIN traffic_snapshot s ON s.id=j.id LEFT JOIN traffic_attempt a ON a.id=j.id`)
  const recover=db.prepare('INSERT INTO traffic_attempt VALUES(?,?,1)')
  const reserve=db.prepare('INSERT OR REPLACE INTO traffic_attempt VALUES(?,?,0)')
  let limited=0
  const queue=[]
  db.exec('BEGIN IMMEDIATE')
  try{
    for(const job of jobs){
      const {at:saved,attempted,success}=last.get(job.id)
      // 이력만 사라졌다면 성공본에서 복구한다. 진행 중이거나 실패한 예약은 6시간 구간을 지킨다.
      if(saved!==null&&attempted===null)recover.run(job.id,saved)
      const interval=(success===0?6:job.period)*hour
      const previous=success===0?attempted:saved
      if(previous!==null&&Math.floor((previous+9*hour)/interval)>=Math.floor(kst/interval))continue
      if(attempted!==null&&attempted>at)continue
      if(!take.run(month,job.layer,job.layer==='camera'?2:1).changes){limited++;continue}
      reserve.run(job.id,at)
      queue.push(job)
    }
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
  return {queue,limited}
}

// 기관 응답의 순번은 매번 달라진다. 남아 있는 기존 칸을 속성·명칭·좌표 순으로 맞춘다.
function alignPoints(layer,previous,items){
  const slots=new Array(items.length),used=new Uint8Array(items.length)
  const limit=Math.min(previous.length,items.length)
  let matched=0
  for(const key of [
    p=>JSON.stringify([p.x,p.y,p.name,p.kind,p.detail,p.blocked,p.url]),
    p=>JSON.stringify([p.x,p.y,p.name]),
    p=>JSON.stringify([p.x,p.y])
  ]){
    if(matched===limit)break
    const positions=new Map()
    for(let i=limit-1;i>=0;i--){
      if(slots[i])continue
      const k=key(previous[i])
      if(!positions.has(k))positions.set(k,[])
      positions.get(k).push(i)
    }
    for(let i=0;i<items.length;i++){
      if(used[i])continue
      const pos=positions.get(key(items[i]))?.pop()
      if(pos===undefined)continue
      slots[pos]=items[i]
      used[i]=1
      matched++
    }
  }
  let next=0
  for(let i=0;i<slots.length;i++){
    if(!slots[i]){
      while(used[next])next++
      slots[i]=items[next++]
    }
    slots[i]={...slots[i],id:layer+':'+i}
  }
  return slots
}

// 쓰기 트랜잭션 안에서만 사용한다. 시각은 마지막 성공을 뜻하며 JSON 키 순서는 변경이 아니다.
function snapshotWriter(db){
  const current=db.prepare('SELECT at,body FROM traffic_snapshot WHERE id=?')
  const touch=db.prepare('UPDATE traffic_snapshot SET at=? WHERE id=?')
  const save=db.prepare(`INSERT INTO traffic_snapshot VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET at=excluded.at,body=excluded.body`)
  return (id,at,body,fresh)=>{
    const prior=current.get(id)
    if(prior&&prior.at>=at)return
    if(prior?.body===body)return touch.run(at,id)
    const previous=prior&&JSON.parse(prior.body)
    if(fresh&&['event','safe','camera'].includes(id)){
      const items=alignPoints(id,previous?.items??[],fresh.items)
      body=JSON.stringify({...fresh,items})
    }
    if(prior&&(prior.body===body||isDeepStrictEqual(previous,JSON.parse(body))))touch.run(at,id)
    else save.run(id,at,body)
  }
}

export function resultWriter(db){
  const save=snapshotWriter(db)
  const done=db.prepare('UPDATE traffic_attempt SET success=1 WHERE id=? AND attempted=?')
  return (id,at,data)=>{
    db.exec('BEGIN IMMEDIATE')
    try{
      const applied=done.run(id,at).changes
      if(applied)save(id,at,JSON.stringify(data),data)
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

// 수집 작업과 전송본을 비교할 때 세 테이블을 같은 읽기 트랜잭션으로 묶는다.
export function readStore(path){
  const db=new DatabaseSync(path,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('적재 DB 무결성 오류')
    return dump(db)
  }finally{db.close()}
}

export function dump(db){
  return {records:db.prepare('SELECT id,at,body FROM traffic_snapshot ORDER BY id').all(),
    stats:db.prepare('SELECT * FROM traffic_budget').all(),
    attempts:db.prepare('SELECT * FROM traffic_attempt').all()}
}
export function restore(db,{records,stats,attempts=[]}){
  const byId=new Map(jobs.map(job=>[job.id,job]))
  const save=snapshotWriter(db)
  const attempted=db.prepare(`INSERT INTO traffic_attempt VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET attempted=excluded.attempted,success=excluded.success WHERE excluded.attempted>traffic_attempt.attempted`)
  const budget=db.prepare(`INSERT INTO traffic_budget VALUES(?,?,?)
    ON CONFLICT(month,layer) DO UPDATE SET calls=excluded.calls WHERE excluded.calls>traffic_budget.calls`)
  db.exec('BEGIN IMMEDIATE')
  try{
    for(const r of records){
      const job=byId.get(r.id)
      if(!job||!Number.isSafeInteger(r.at)||r.at>Date.now()+300000||!valid(job,JSON.parse(r.body)))throw Error('저장본 오류')
      save(r.id,r.at,r.body)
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
