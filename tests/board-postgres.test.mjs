import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {openClient} from '../scripts/db/access.mjs'

const token=()=>randomBytes(32).toString('hex')
const gate=token(),owner=token(),other=token(),admin=token()
const post={kind:'post',title:'좌표계 설정',body:'공간자료의 좌표계를 확인합니다.'}
const notice={...post,kind:'notice',title:'점검 안내'}
const port=process.env.TEST_BOARD_PORT

// 로컬 임시 클러스터에 별도로 생성한 빈 DB에서만 실행한다.
test('비공개 게시판의 역할·입력·한도·동시 수정 검증',{skip:!port},async t=>{
  assert.match(port,/^[0-9]{1,5}$/)
  assert.ok(process.env.TEST_BOARD_PASS)
  const sql=await openClient({host:'127.0.0.1',port:Number(port),database:'gw_board_test',
    user:'postgres',password:process.env.TEST_BOARD_PASS,max:4,onnotice:()=>{}})
  t.after(()=>sql.end())
  const [db]=await sql`select current_database() as name,to_regnamespace('board_private') is null as fresh`
  assert.equal(db.name,'gw_board_test')
  assert.ok(db.fresh,'이미 게시판이 있는 DB에서는 검사하지 않습니다.')
  const migration=readFileSync(new URL('../supabase/board.sql',import.meta.url),'utf8')
  const seed=readFileSync(new URL('../supabase/board-notices.sql',import.meta.url),'utf8')
  async function applyScript(script){
    const session=await sql.reserve()
    try{await session.unsafe(script).simple()}finally{session.release()}
  }
  await applyScript(migration)

  const call=(who=null,data={},secret=gate)=>sql.begin(async tx=>{
    await tx`set local role anon`
    const [r]=await tx`select board_api.gw_board(${secret}::text,${who}::text,${tx.json(data)}::jsonb) as result`
    return r.result
  })
  await t.test('기존 공개 함수는 전용 스키마로 이동하며 다른 테이블을 노출하지 않는다',async()=>{
    await sql`alter function board_api.gw_board(text,text,jsonb) set schema public`
    await sql`grant all on schema board_api to authenticated,service_role`
    await applyScript(migration)
    const [info]=await sql`select to_regprocedure('public.gw_board(text,text,jsonb)') is null as moved,
      (select count(*)::int from pg_class where relnamespace='board_api'::regnamespace) as relations,
      (select count(*)::int from pg_proc where pronamespace='board_api'::regnamespace) as functions`
    assert.deepEqual([info.moved,info.relations,info.functions],[true,0,1])
    const access=await sql`select rolname as name,has_schema_privilege(rolname,'board_api','usage') as usage,
      has_schema_privilege(rolname,'board_api','create') as can_create
      from pg_roles where rolname in ('anon','authenticated','service_role') order by rolname`
    assert.deepEqual(access.map(r=>[r.name,r.usage,r.can_create]),[
      ['anon',true,false],['authenticated',false,false],['service_role',false,false]
    ])
    assert.deepEqual(await call(),{error:'forbidden'})
  })
  await t.test('초기 설정 누락·잘못된 게이트는 비공개이며 재적용 후에도 권한을 유지',async()=>{
    assert.deepEqual(await call(),{error:'forbidden'})
    const hash=createHash('sha256').update(gate).digest('hex')
    await sql`insert into board_private.config(gate_hash) values (${hash})`
    await sql`insert into board_private.admins(owner_hash) values (${admin})`
    await sql`grant usage on schema board_private to authenticated`
    await sql`grant select on board_private.posts to authenticated`
    await sql`grant execute on function board_api.gw_board(text,text,jsonb) to authenticated`
    await applyScript(migration)
    for(const key of [null,'',token(),'A'.repeat(64)]){
      assert.deepEqual(await call(null,{},key),{error:'forbidden'})
      assert.deepEqual(await call(admin,notice,key),{error:'forbidden'})
    }
    const [proc]=await sql`select prosecdef,proconfig from pg_proc where oid='board_api.gw_board(text,text,jsonb)'::regprocedure`
    assert.ok(proc.prosecdef&&proc.proconfig.includes('search_path=""'))
    const roles=await sql`select rolname as name,has_schema_privilege(rolname,'board_private','usage') as usage,
      has_function_privilege(rolname,'board_api.gw_board(text,text,jsonb)','execute') as rpc,
      (select bool_and(relrowsecurity and not has_table_privilege(rolname,oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
        from pg_class where relnamespace='board_private'::regnamespace and relkind='r') as locked
      from pg_roles where rolname in ('anon','authenticated','service_role') order by rolname`
    assert.deepEqual(roles.map(r=>[r.name,r.usage,r.rpc,r.locked]),[
      ['anon',false,true,true],['authenticated',false,false,true],['service_role',false,false,true]
    ])
    await assert.rejects(sql.begin(async tx=>{
      await tx`set local role anon`
      await tx`select * from board_private.posts`
    }),{code:'42501'})
    assert.deepEqual(await call(),{admin:false,items:[]})
    assert.deepEqual(await call(admin),{admin:true,items:[]})
  })
  await t.test('임의 소유자·알 수 없는 필드·잘못된 형식·길이·공지 우회 거부',async()=>{
    for(const who of [null,'','A'.repeat(64),'관리자'])assert.deepEqual(await call(who,post),{error:'forbidden'})
    assert.deepEqual(await call(owner,notice),{error:'forbidden'})
    for(const data of [null,[],1,{title:'제목'},{...post,admin:true},{...post,owner_hash:other},{...post,kind:'admin'},
      {...post,title:'  '},{...post,title:'A\nB'},{...post,title:'한'.repeat(101)},{...post,body:'내용'.repeat(1001)},
      {...post,body:1},{...post,kind:null},{...post,version:1},{...post,id:1},{...post,id:'1',version:1},
      {...post,id:1,version:0},{...post,id:1e30,version:1},{...post,id:1,version:1e30}]){
      assert.deepEqual(await call(owner,data),{error:'invalid'})
    }
    assert.equal((await call()).items.length,0)
  })
  await t.test('작성자 보호·동시 수정 충돌·공지 권한·숨김과 차단',async()=>{
    const created=await call(owner,post)
    assert.deepEqual(created,{...post,id:created.id,updated:created.updated,mine:true,version:1})
    assert.ok(Number.isSafeInteger(created.id))
    assert.match(created.updated,/^\d{4}-\d\d-\d\d$/)
    assert.deepEqual(await call(),{admin:false,items:[{...created,mine:false}]})
    await sql`update board_private.posts set updated_at='2026-01-01 15:00:00+00' where id=${created.id}`
    assert.equal((await call(owner)).items[0].updated,'2026-01-02')
    const edit={...post,id:created.id,version:1}
    assert.deepEqual(await call(other,edit),{error:'forbidden'})
    assert.deepEqual(await call(owner,{...edit,kind:'notice'}),{error:'forbidden'})
    const results=await Promise.all(['수정 가','수정 나'].map(body=>call(owner,{...edit,body})))
    assert.equal(results.filter(v=>v.version===2).length,1)
    assert.equal(results.filter(v=>v.error==='conflict').length,1)
    const pinned=await call(admin,notice)
    assert.equal(pinned.kind,'notice')
    const revise={...notice,id:pinned.id,version:1,body:'변경된 안내'}
    assert.deepEqual(await call(owner,{...revise,kind:'post'}),{error:'forbidden'})
    assert.deepEqual(await call(admin,{...revise,kind:'post'}),{error:'forbidden'})
    assert.equal((await call(admin,revise)).version,2)
    await sql`update board_private.posts set hidden=true where id=${created.id}`
    assert.deepEqual(await call(owner,{...edit,version:2}),{error:'forbidden'})
    assert.deepEqual((await call()).items.map(v=>v.id),[pinned.id])
    await sql`insert into board_private.blocked(owner_hash) values (${admin})`
    assert.deepEqual(await call(admin,post),{error:'forbidden'})
    assert.deepEqual(await call(admin,{...revise,version:2}),{error:'forbidden'})
  })
  await t.test('동시 중복 등록 방지와 소유자별 작성 한도',async()=>{
    const writer=token()
    const attempts=await Promise.all([call(writer,post),call(writer,post)])
    assert.equal(attempts.filter(v=>v.error==='limited').length,1)
    assert.equal(attempts.filter(v=>v.version===1).length,1)
    for(let i=0;i<4;i++)assert.ok((await call(writer,{...post,title:'자료 '+i})).id)
    assert.deepEqual(await call(writer,{...post,title:'추가'}),{error:'limited'})
    await sql`update board_private.posts set created_at=now()-interval '2 hours' where owner_hash=${writer}`
    assert.deepEqual(await call(writer,post),{error:'limited'})
    assert.ok((await call(writer,{...post,title:'추가'})).id)
    assert.ok((await call(other,{...post,title:'가'.repeat(100),body:'나'.repeat(2000)})).id)
  })
  await t.test('다른 소유자의 동시 등록도 분당 20건으로 제한하고 공지는 허용',async()=>{
    await sql`update board_private.posts set created_at=now()-interval '2 hours'`
    await sql`insert into board_private.posts(owner_hash,kind,title,body,hidden)
      select ${owner},'post','시험 '||n,'내용',n=1 from generate_series(1,18) n`
    const results=await Promise.all(Array.from({length:5},()=>call(token(),post)))
    assert.equal(results.filter(v=>v.error==='limited').length,3)
    assert.equal(results.filter(v=>v.id).length,2)
    const publisher=token()
    await sql`insert into board_private.admins(owner_hash) values (${publisher})`
    assert.deepEqual(await call(publisher,post),{error:'limited'})
    assert.ok((await call(publisher,notice)).id)
    await sql`update board_private.posts set created_at=now()-interval '61 seconds' where kind='post'`
    assert.ok((await call(token(),post)).id)
  })
  await t.test('공지 5건과 일반글 45건만 최신순으로 노출하고 내부 식별자는 제외',async()=>{
    await sql`insert into board_private.posts(owner_hash,kind,title,body)
      select ${other},k,k||n,'검사' from (values ('notice'),('post')) kinds(k),generate_series(1,51) n`
    const {items}=await call()
    assert.equal(items.length,50)
    assert.equal(items[0].title,'notice51')
    assert.equal(items[4].title,'notice47')
    assert.equal(items[5].title,'post51')
    assert.equal(items.at(-1).title,'post7')
    for(const item of items)assert.deepEqual(Object.keys(item).sort(),['body','id','kind','mine','title','updated','version'])
  })
  await t.test('이미 공지가 있으면 초기 공지를 추가하거나 기존 글을 바꾸지 않는다',async()=>{
    const before=await call()
    assert.ok(before.items.some(p=>p.kind==='notice'))
    const [count]=await sql`select count(*) as n from board_private.posts`
    await applyScript(seed)
    assert.deepEqual(await call(),before)
    const [after]=await sql`select count(*) as n from board_private.posts`
    assert.equal(after.n,count.n)
  })
  await t.test('빈 게시판에 공지 두 건을 한 번만 만들고 수정·숨김 처리를 보존한다',async()=>{
    // 검사를 위해 새로 만든 전용 DB의 합성 글만 비운다.
    await sql`delete from board_private.posts where current_database()='gw_board_test'`
    assert.deepEqual((await call()).items,[])
    await applyScript(seed)
    const {items}=await call()
    assert.equal(items.length,2)
    assert.ok(items.every(p=>p.kind==='notice'&&!p.mine&&p.version===1))
    assert.ok(items.some(p=>p.title.includes('교통 지도')))
    assert.ok(items.some(p=>p.title.includes('필지 이력')))
    await applyScript(seed)
    assert.deepEqual((await call()).items,items)

    const editor=token()
    await sql`insert into board_private.admins(owner_hash) values (${editor})`
    const revised=await call(editor,{...notice,id:items[0].id,version:1,title:'수정한 공지'})
    assert.equal(revised.version,2)
    assert.equal(revised.title,'수정한 공지')
    await sql`update board_private.posts set hidden=true where id=${items[1].id}`
    await applyScript(seed)
    assert.deepEqual((await call()).items,[revised])
    const [hidden]=await sql`select count(*)::int as n from board_private.posts where hidden and id=${items[1].id}`
    assert.equal(hidden.n,1)
  })
})
