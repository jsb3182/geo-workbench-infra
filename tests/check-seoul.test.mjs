import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkSeoul} from '../scripts/check-seoul.mjs'
import {mapGuard} from '../scripts/remote-row.mjs'
import {zones} from '../scripts/traffic-keys.mjs'

const env={BOARD_GATE:'d'.repeat(64),BOARD_PUBLISHABLE:'sb_publishable_'+'t'.repeat(24)}
const gate=await mapGuard(env.BOARD_GATE)
const fake=(fault='')=>async (url,options)=>{
  assert.equal(new URL(url).hostname,'zuthutyiuxhrduypdiay.supabase.co')
  const {p_guard,p_id}=JSON.parse(options.body)
  if(p_guard!==gate){
    if(fault==='timeout')throw Error()
    if(fault!=='open')return new Response(null,{status:200})
  }
  if(p_id==='versions')return Response.json({event:[5,true],camera:[3,false],safe:[1,false]})
  if(p_id==='event')return Response.json({at:5,previous:fault!=='changed',items:[]})
  if(p_id.startsWith('forecast-'))return Response.json({at:4,previous:false,date:'20261225',hour:'06',main:null,detour:23})
  if(p_id.startsWith('flow-'))return Response.json({at:2,previous:false,area:zones[p_id.slice(5)][0],count:0,items:[]})
  return Response.json({at:p_id.startsWith('camera-')?3:1,previous:false,items:[]})
}
test('다섯 종류가 검증된 경우에만 직전 자료와 시각을 보고한다',async()=>{
  const warnings=[]
  assert.deepEqual(await checkSeoul(env,fake(),m=>warnings.push(m)),{at:5,previous:true,events:0})
  assert.equal(warnings.length,1)
  assert.match(warnings[0],/돌발 이전 자료/)
  assert.doesNotMatch(warnings[0],/sb_publishable|https?:|[a-f0-9]{32}/)
})
for(const fault of ['timeout','open','changed'])test('운영 검증을 통과시키지 않는 조건 '+fault,async()=>{
  await assert.rejects(checkSeoul(env,fake(fault)))
})
