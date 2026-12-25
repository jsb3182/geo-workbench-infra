import {createHash} from 'node:crypto'

// 전송 자료가 달라지면 재게시 전에 원본 DB와 비교할 수 있는 요약값도 달라진다.
export function digest(batch){
  const sorted=(rows,key)=>rows.map(key).sort()
  return createHash('sha256').update(JSON.stringify([
    sorted(batch.records,r=>[r.id,r.at,r.body]),sorted(batch.attempts,r=>[r.id,r.attempted,r.success]),
    sorted(batch.stats,r=>[r.month,r.layer,r.calls])
  ])).digest('hex')
}

// 일반화된 요약 정보만 운영 로그에 남긴다. 위치·링크·요청 본문은 출력하지 않는다.
export function reportTimes({records,attempts},jobs,now=Date.now()){
  const attempted=new Map(attempts.map(row=>[row.id,row.success]))
  const times=new Map(records.map(row=>[row.id,row.at]))
  const delayed=jobs.filter(job=>now-times.get(job.id)>=job.period*3600000)
  const failed=jobs.filter(job=>!attempted.get(job.id))
  console.log('교통 자료',records.length,'항목 · 갱신 지연',delayed.length,'· 직전 실패',failed.length)
  if(delayed.length||failed.length)console.warn('교통 자료의 수집 시각을 확인하세요. 배포만으로 기관 자료를 갱신할 수 없습니다.')
}
