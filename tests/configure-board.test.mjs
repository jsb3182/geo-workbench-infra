import {test} from 'node:test'
import assert from 'node:assert/strict'
import {configureBoard} from '../scripts/configure-board.mjs'

test('운영 게시판에 두 비밀값만 등록하고 원본·토큰을 오류에 포함하지 않는다',async()=>{
  const entries={CLOUDFLARE_ACCOUNT_ID:'f'.repeat(32),CLOUDFLARE_API_TOKEN:'시험',
    BOARD_GATE:'b'.repeat(64),BOARD_PUBLISHABLE:'sb_publishable_'+'p'.repeat(20),UNRELATED:'다른 설정'}
  let calls=0
  const http=async(url,init)=>{
    calls++
    assert.equal(url,'https://api.cloudflare.com/client/v4/accounts/'+entries.CLOUDFLARE_ACCOUNT_ID+'/pages/projects/geo-workbench')
    assert.equal(init.redirect,'error')
    assert.equal(init.method,'PATCH')
    assert.deepEqual(JSON.parse(init.body),{deployment_configs:{production:{env_vars:{
      BOARD_GATE:{type:'secret_text',value:entries.BOARD_GATE},BOARD_PUBLISHABLE:{type:'secret_text',value:entries.BOARD_PUBLISHABLE}}}}})
    return Response.json({success:true})
  }
  assert.equal(await configureBoard({},http),false)
  await assert.rejects(configureBoard({...entries,BOARD_GATE:''},http),/설정 오류/)
  await assert.rejects(configureBoard({...entries,BOARD_PUBLISHABLE:'sb_secret_forbidden'},http),/설정 오류/)
  assert.equal(await configureBoard(entries,http),true)
  assert.equal(calls,1)
  await assert.rejects(configureBoard(entries,async()=>Response.json(entries,{status:403})),{message:'게시판 설정 등록 실패'})
})
