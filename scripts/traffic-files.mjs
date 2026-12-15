import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {jobs} from './traffic-model.mjs'

const keys=new Set(jobs.map(j=>j.id))
export function slot(x,y){
  return Math.floor((y-32.75)*2)*17+Math.floor((x-123.75)*2)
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
