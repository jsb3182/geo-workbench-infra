import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {openClient} from '../scripts/db/access.mjs'

const hex=()=>randomBytes(32).toString('hex')
const gate=hex(),building=hex(),a=randomUUID(),b=randomUUID(),sa=randomUUID(),sb=randomUUID()
const list={op:'list'},create={op:'add',building,topic:'kit',status:0,id:randomUUID()}
const edit={op:'edit',id:create.id,version:1,topic:'damage',status:1}
const remove={op:'delete',id:create.id,version:1}
const port=process.env.TEST_BOARD_PORT

test('점검 이력의 사용자 분리와 동시성',{skip:!port},async t=>{
  assert.match(port,/^[0-9]{1,5}$/)
  assert.ok(process.env.TEST_BOARD_PASS)
  const db=await openClient({host:'127.0.0.1',port:Number(port),database:'gw_fire_test',
    user:'postgres',password:process.env.TEST_BOARD_PASS,max:5,onnotice:()=>{}})
  t.after(()=>db.end())
  const [info]=await db`select current_database() as name,to_regnamespace('auth') is null as fresh`
  assert.equal(info.name,'gw_fire_test')
  assert.ok(info.fresh)
  const apply=async name=>{
    const client=await db.reserve()
    try{await client.unsafe(readFileSync(new URL('../supabase/'+name+'.sql',import.meta.url),'utf8')).simple()}
    finally{client.release()}
  }
  // 로컬에서만 검증된 토큰의 DB 세션과 두 사용자를 재현한다.
  await db.unsafe(`
    create schema auth;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean default false);
    create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $$ select current_setting('request.jwt.claims',true)::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
  `).simple()
  await db`insert into auth.users(id,email_confirmed_at) values (${a},now()),(${b},null)`
  await db`insert into auth.sessions values (${sa},${a},null),(${sb},${b},null)`
  await apply('board')
  await db`insert into board_private.config(gate_hash) values (${createHash('sha256').update(gate).digest('hex')})`
  await apply('inspection')
  await apply('inspection')
  await apply('board')
  const call=(op,who=a,sid=who===a?sa:sb,key=gate)=>db.begin(async tx=>{
    await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:who,session_id:sid})},true)`
    await tx`set local role authenticated`
    const [r]=await tx`select board_api.gw_inspection(${key}::text,${tx.json(op)}::jsonb) as data`
    return r.data
  })
  await t.test('직접 접근 차단과 이전 게시판 권한 유지',async()=>{
    const acl=await db`select rolname as role,has_schema_privilege(rolname,'inspection_private','usage') as access,
      has_table_privilege(rolname,'inspection_private.entries','select,insert,update,delete') as raw,
      has_function_privilege(rolname,'board_api.gw_inspection(text,jsonb)','execute') as history,
      has_function_privilege(rolname,'board_api.gw_board(text,text,jsonb)','execute') as board
      from pg_roles where rolname in ('anon','authenticated','service_role')`
    assert.equal(acl.length,3)
    for(const r of acl)assert.deepEqual([r.access,r.raw,r.history,r.board],[false,false,r.role==='authenticated',r.role==='anon'])
    assert.ok((await db`select relrowsecurity from pg_class where oid='inspection_private.entries'::regclass`)[0].relrowsecurity)
    await assert.rejects(db.begin(async tx=>{await tx`set local role authenticated`;await tx`select * from inspection_private.entries`}),{code:'42501'})
    await assert.rejects(db.begin(async tx=>{await tx`set local role anon`;await tx`select board_api.gw_inspection(null,null)`}),{code:'42501'})
  })
  await t.test('게이트 오류, 미인증 이메일, 만료·교차 세션, 소유자 주입 차단',async()=>{
    for(const result of [await call(list,a,sa,hex()),await call(list,b),await call(list,a,sb),await call(list,a,null)])
      assert.deepEqual(result,{error:'forbidden'})
    await db`update auth.users set email_confirmed_at=now() where id=${b}`
    await db`update auth.sessions set not_after=now() where id=${sb}`
    assert.deepEqual(await call(create,b),{error:'forbidden'})
    await db`update auth.sessions set not_after=null where id=${sb}`
    for(const bad of [{...list,owner:a},{...create,topic:null},{...create,status:'1'},{...create,building:'x'},
      {...create,id:null},{...create,coords:[]},{...edit,building},{...edit,version:0},{...remove,status:1},[],{}])
      assert.deepEqual(await call(bad),{error:'invalid'})
  })
  await t.test('같은 건물의 두 계정은 별개이며 타인과 없는 행은 같은 응답',async()=>{
    const {items}=await call(create)
    assert.equal(items.length,1)
    assert.deepEqual(Object.keys(items[0]).sort(),['building','created','id','status','topic','updated','version'])
    assert.deepEqual(await call(list,b),{items:[]})
    for(const bad of [edit,remove,{...edit,id:randomUUID()}])assert.deepEqual(await call(bad,b),{error:'conflict'})
    assert.deepEqual(await call(create),{error:'conflict'})
    assert.equal((await call({...create,id:randomUUID(),topic:'log'},b)).items.length,1)
    assert.equal((await call(list)).items[0].topic,'kit')
    const race=await Promise.all([call(edit),call(edit)])
    assert.equal(race.filter(x=>x.items?.[0]?.version===2).length,1)
    assert.equal(race.filter(x=>x.error==='conflict').length,1)
    assert.deepEqual(await call(remove),{error:'conflict'})
    assert.deepEqual(await call({...remove,version:2}),{items:[]})
    assert.equal((await call(list,b)).items[0].topic,'log')
    await db`delete from auth.sessions where id=${sb}`
    assert.deepEqual(await call(list,b),{error:'forbidden'})
    await db`delete from auth.users where id=${b}`
    assert.equal((await db`select count(*)::int as n from inspection_private.entries`)[0].n,0)
  })
  await t.test('병렬 저장 때에도 계정당 50건 상한 유지',async()=>{
    const result=await Promise.all(Array.from({length:52},()=>call({...create,id:randomUUID()})))
    assert.equal(result.filter(x=>x.error==='limited').length,2)
    assert.equal((await call(list)).items.length,50)
  })
})
