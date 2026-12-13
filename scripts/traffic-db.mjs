import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {zones,sections} from './traffic-keys.mjs'
import {collect} from './collect-its.mjs'
export {zones,sections,collect}

const hour=3600000
export const jobs=[
  ...['event','safe','camera'].map(layer=>({layer,id:layer,period:6})),
  ...Object.keys(zones).map(code=>({layer:'flow',code,id:'flow-'+code,period:24})),
  ...sections.map(code=>({layer:'forecast',code,id:'forecast-'+code,period:144}))
]
const keys=new Set(jobs.map(j=>j.id))

export function openStore(path){
  const db=new DatabaseSync(path)
  db.exec(`
    PRAGMA trusted_schema=OFF;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS traffic_snapshot(
      id TEXT PRIMARY KEY, at INTEGER NOT NULL CHECK(at>0), body TEXT NOT NULL CHECK(json_valid(body))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS traffic_attempt(
      id TEXT PRIMARY KEY, attempted INTEGER NOT NULL, success INTEGER NOT NULL CHECK(success IN(0,1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS traffic_budget(
      month TEXT NOT NULL, layer TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(month,layer)
    ) STRICT;
  `)
  if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('적재 DB 무결성 오류')
  return db
}
export function valid(job,data){
  if(job.layer==='forecast')return /^\d{8}$/.test(data?.date)&&/^(?:[01]\d|2[0-3])$/.test(data.hour)
    &&[data.main,data.detour].every(n=>n===null||Number.isFinite(n)&&n>=0&&n<=250)
  if(!Array.isArray(data?.items))return false
  if(job.layer==='flow')return Number.isInteger(data.count)&&data.count>=data.items.length&&data.items.length<=8
  return data.items.every(p=>p.x>=124&&p.x<=132&&p.y>=33&&p.y<=39&&p.id&&p.name)
}
// 한국 시간의 수집 구간이 바뀔 때만 시도한다. 외부 응답을 기다리며 쓰기 잠금을 잡지 않는다.
export async function runBatch(db,at,read){
  const kst=at+9*hour,month=new Date(kst).toISOString().slice(0,7)
  const take=db.prepare(`INSERT INTO traffic_budget(month,layer,calls) VALUES (?,?,?)
    ON CONFLICT(month,layer) DO UPDATE SET calls=calls+excluded.calls WHERE calls+excluded.calls<=900`)
  const last=db.prepare('SELECT attempted,success FROM traffic_attempt WHERE id=?')
  const reserve=db.prepare('INSERT OR REPLACE INTO traffic_attempt VALUES(?,?,0)')
  const save=db.prepare(`INSERT INTO traffic_snapshot VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET at=excluded.at,body=excluded.body WHERE excluded.at>traffic_snapshot.at`)
  const done=db.prepare('UPDATE traffic_attempt SET success=1 WHERE id=? AND attempted=?')
  const result={saved:0,failed:0,limited:0}
  const queue=[]
  db.exec('BEGIN IMMEDIATE')
  try{
    for(const job of jobs){
      const prior=last.get(job.id)
      const interval=(prior?.success?job.period:6)*hour
      if(prior&&Math.floor((prior.attempted+9*hour)/interval)>=Math.floor(kst/interval))continue
      if(!take.run(month,job.layer,job.layer==='camera'?2:1).changes){result.limited++;continue}
      reserve.run(job.id,at)
      queue.push(job)
    }
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
  async function consume(){
    while(queue.length){
      const job=queue.shift()
      let data
      try{
        data=await read(job,at)
        if(!valid(job,data))throw Error()
      }catch{result.failed++;continue}
      db.exec('BEGIN IMMEDIATE')
      try{
        if(done.run(job.id,at).changes){
          save.run(job.id,at,JSON.stringify(data))
          result.saved++
        }
        db.exec('COMMIT')
      }catch(error){db.exec('ROLLBACK');throw error}
    }
  }
  await Promise.all([consume(),consume()])
  return result
}
export function slot(x,y){
  return Math.floor((y-32.75)*2)*17+Math.floor((x-123.75)*2)
}
export function exportRows(db,dir){
  return writeRows(db.prepare(`SELECT s.id,s.at,s.body,a.success FROM traffic_snapshot s
    JOIN traffic_attempt a ON a.id=s.id`).iterate(),dir)
}
export function writeRows(rows,dir){
  mkdirSync(dir,{recursive:true})
  const write=(id,value)=>writeFileSync(join(dir,id+'.json'),JSON.stringify(value))
  let count=0
  for(const row of rows){
    if(!keys.has(row.id))throw Error('허용하지 않은 자료 구분')
    const meta={at:row.at,previous:!row.success}
    const data=JSON.parse(row.body)
    if(row.id==='safe'||row.id==='camera'){
      const tiles=Array.from({length:221},()=>[])
      for(const p of data.items)tiles[slot(p.x,p.y)].push(p)
      tiles.forEach((items,i)=>write(row.id+'-'+i,{...meta,items}))
    }else write(row.id,{...data,...meta})
    count++
  }
  return count
}
