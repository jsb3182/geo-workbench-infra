import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {jobs,zones,seoulPeriod} from './traffic-model.mjs'
// 국내 고정 범위와 구간은 기존 수집기와 한 목록을 쓴다. 실행 파일에 인증값은 넣지 않는다.
const catalog=jobs.map(job=>{
  const {layer,code,id}=job
  const range=zones[code]
  const box=range?'minX='+(range[1]-.02).toFixed(3)+'&maxX='+(range[1]+.02).toFixed(3)+
    '&minY='+(range[2]-.02).toFixed(3)+'&maxY='+(range[2]+.02).toFixed(3):''
  return {id,layer,period:seoulPeriod(job),box,area:range?.[0]||''}
})
if(catalog.length!==167||JSON.stringify(catalog).includes("'"))throw Error('목록 확인')
const read=f=>readFileSync(new URL('../supabase/'+f+'.sql',import.meta.url),'utf8').trim()
const main=['seoul-jobs','seoul-normalize','seoul-sync','seoul-map'].map(read).join('\n\n')
  .replace('__CATALOG__',JSON.stringify(catalog))
const build=new URL('../build/',import.meta.url)
mkdirSync(build,{recursive:true})
const write=(name,body)=>writeFileSync(new URL(name,build),body+'\n','utf8')
write('traffic-main.sql',main)
write('traffic-install.txt','\uFEFFbegin;\n'+read('seoul-modules')+'\n'+main+'\ncommit;\n'+
  "select count(*) as jobs from traffic_jobs.catalog;")
write('traffic-schedule.txt','\uFEFF'+read('seoul-schedule'))
console.log('서울 수집과 조회 SQL 생성',catalog.length)
