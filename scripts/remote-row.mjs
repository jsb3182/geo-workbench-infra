import {jobs,checkBody} from './traffic-model.mjs'

const rpc='https://zuthutyiuxhrduypdiay.supabase.co/rest/v1/rpc/gw_traffic'
const stamp=at=>Number.isSafeInteger(at)&&at>0&&at<=Date.now()+300000
const valid=(v,id)=>{
  if(!v||typeof v!=='object')return false
  if(id==='versions')return Object.keys(v).length===3&&['event','safe','camera'].every(layer=>{
    const a=v[layer]
    return Array.isArray(a)&&a.length===2&&stamp(a[0])&&typeof a[1]==='boolean'
  })
  const {at,previous,...data}=v
  if(!stamp(at)||typeof previous!=='boolean')return false
  const tile=/^(safe|camera)-(\d+)$/.exec(id)
  const job=jobs.find(j=>j.id===(tile?tile[1]:id))
  if(!job)return false
  checkBody(job,data,!!tile)
  if(tile&&data.items.some(p=>Math.floor((p.y-32.75)*2)*17+Math.floor((p.x-123.75)*2)!==Number(tile[2])))return false
  return true
}

// 수집 계정은 사용하지 않는다. 지도 전용 확인값은 서버 안에서만 파생하고 원래 값과 다른 용도로 쓴다.
export async function mapGuard(gate){
  const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('geo-workbench:traffic-read:1:'+gate))
  return Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('')
}
export async function remoteRow(id,env,http,cache=globalThis.caches?.default){
  const {BOARD_GATE:gate,BOARD_PUBLISHABLE:key}=env
  if(!/^[0-9a-f]{64}$/.test(gate)||!/^sb_publishable_[\w-]{10,200}$/.test(key))throw Error()
  const layer=id.split('-')[0]
  let version
  if(cache&&['event','safe','camera'].includes(layer)){
    const summary=await (await remoteRow('versions',env,http,cache)).json()
    version=summary[layer]
  }
  // 수집 시각과 직전 실패 여부가 바뀌면 기존 타일을 읽지 않는다. 주소에는 공개 코드만 쓴다.
  const suffix=version?'-'+version[0]+'-'+Number(version[1]):''
  const path='https://geo-workbench-33r.pages.dev/traffic-data/db-v1/'+id+suffix+'.json'
  const hit=await cache?.match(path).catch(()=>null)
  if(hit)return hit
  const res=await http(rpc,{method:'POST',headers:{apikey:key,'Content-Type':'application/json','Content-Profile':'board_api'},
    // Pages의 이전 호환 날짜에서도 3xx를 따라가지 않는다. 방문자의 요청 헤더는 복사하지 않는다.
    body:JSON.stringify({p_id:id,p_guard:await mapGuard(gate)}),redirect:'manual',signal:AbortSignal.timeout(6500)})
  if(res.status!==200){
    await res.body?.cancel().catch(()=>{})
    throw Error()
  }
  if(!/^application\/json(?:\s*;|$)/i.test(res.headers.get('content-type'))||
    Number(res.headers.get('content-length'))>8000000)throw Error()
  const data=await res.json()
  if(!valid(data,id))throw Error()
  if(version&&data.at<version[0])throw Error()
  const out=Response.json(data,{headers:{'Cache-Control':'public,max-age='+(version?21600:15)}})
  // 버전을 읽는 사이에 수집이 완료된 응답은 예전 번호로 캐시하지 않는다.
  if(!version||data.at===version[0]&&data.previous===version[1])
    await cache?.put(path,out.clone()).catch(()=>{})
  return out
}
