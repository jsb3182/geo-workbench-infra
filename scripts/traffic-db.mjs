import {collect} from './collect-its.mjs'
import {valid} from './traffic-model.mjs'
import {reserveJobs,resultWriter,storedRows} from './db/sqlite.mjs'
import {writeRows} from './traffic-files.mjs'

export {openStore} from './db/sqlite.mjs'
export {jobs,zones,sections,valid} from './traffic-model.mjs'
export {slot,writeRows} from './traffic-files.mjs'
export {collect}

// 외부 응답을 기다리며 쓰기 잠금을 잡지 않는다.
export async function runBatch(db,at,read){
  const {queue,limited}=reserveJobs(db,at)
  const save=resultWriter(db)
  const result={saved:0,failed:0,limited}
  async function consume(){
    while(queue.length){
      const job=queue.shift()
      let data
      try{
        data=await read(job,at)
        if(!valid(job,data))throw Error()
      }catch{result.failed++;continue}
      if(save(job.id,at,data))result.saved++
    }
  }
  await Promise.all([consume(),consume()])
  return result
}

export function exportRows(db,dir){
  return writeRows(storedRows(db),dir)
}
