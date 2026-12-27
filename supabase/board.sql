-- 서울 DB 관리자 전용. 서버 게이트의 SHA-256 소문자 16진수만 config.gate_hash에 등록한다.
-- 운영자와 차단 대상은 admins 및 blocked의 owner_hash로 관리한다. 글을 숨기려면 hidden을 true로 바꾼다.
begin;
create schema if not exists board_private;
revoke all on schema board_private from public,anon,authenticated,service_role;
create table if not exists board_private.config(
  id boolean primary key default true check(id),
  gate_hash text not null check(gate_hash ~ '^[0-9a-f]{64}$')
);
create table if not exists board_private.admins(
  owner_hash text primary key check(owner_hash ~ '^[0-9a-f]{64}$')
);
create table if not exists board_private.blocked(
  owner_hash text primary key check(owner_hash ~ '^[0-9a-f]{64}$')
);
create table if not exists board_private.posts(
  id bigint generated always as identity primary key check(id between 1 and 9007199254740991),
  owner_hash text not null check(owner_hash ~ '^[0-9a-f]{64}$'),
  kind text not null check(kind in ('notice','post')),
  title text not null check(char_length(title) between 1 and 100),
  body text not null check(char_length(body) between 1 and 2000),
  version integer not null default 1 check(version>0),
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists board_feed on board_private.posts(kind,created_at desc,id desc) where not hidden;
create index if not exists board_history on board_private.posts(owner_hash,created_at desc);
create index if not exists board_post_rate on board_private.posts(created_at desc) where kind='post';
alter table board_private.config enable row level security;
alter table board_private.admins enable row level security;
alter table board_private.blocked enable row level security;
alter table board_private.posts enable row level security;
revoke all on all tables in schema board_private from public,anon,authenticated,service_role;
revoke all on all sequences in schema board_private from public,anon,authenticated,service_role;

-- Data API에는 전용 스키마 하나만 연결한다. 기존 함수는 권한과 식별자를 유지해 이동한다.
create schema if not exists board_api;
revoke all on schema board_api from public,anon,authenticated,service_role;
do $isolate$
begin
  if (select nspowner<>current_user::regrole from pg_namespace where nspname='board_api')
    or exists (select from pg_class where relnamespace='board_api'::regnamespace)
    or exists (select from pg_proc where pronamespace='board_api'::regnamespace
      and oid is distinct from to_regprocedure('board_api.gw_board(text,text,jsonb)')
      and not ((oid is not distinct from to_regprocedure('board_api.gw_inspection(text,jsonb)')
        or oid is not distinct from to_regprocedure('board_api.gw_traffic(text,text)'))
        and proowner=current_user::regrole and prosecdef and prorettype='jsonb'::regtype))
  then raise exception '운영 함수 전용 스키마 확인 필요'; end if;
  if to_regprocedure('public.gw_board(text,text,jsonb)') is not null then
    alter function public.gw_board(text,text,jsonb) set schema board_api;
  end if;
end
$isolate$;
grant usage on schema board_api to anon;
do $inspection$
begin
  if to_regprocedure('board_api.gw_inspection(text,jsonb)') is not null then
    grant usage on schema board_api to authenticated;
  end if;
end
$inspection$;

-- 서버에서 검증한 소유자 해시만 받는다. 게이트 설정 전에는 읽기도 허용하지 않는다.
create or replace function board_api.gw_board(p_gate text,p_owner text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  forbidden constant jsonb := '{"error":"forbidden"}';
  invalid constant jsonb := '{"error":"invalid"}';
  is_admin boolean;
  target bigint;
  item board_private.posts%rowtype;
  v_title text;
  v_body text;
  v_kind text;
  items jsonb;
begin
  if p_gate is null or p_gate !~ '^[0-9a-f]{64}$'
    or (p_owner is not null and p_owner !~ '^[0-9a-f]{64}$')
    or not exists (select from board_private.config where gate_hash=encode(sha256(convert_to(p_gate,'UTF8')),'hex'))
    or exists (select from board_private.blocked where owner_hash=p_owner)
  then return forbidden; end if;
  is_admin := exists (select from board_private.admins where owner_hash=p_owner);

  if jsonb_typeof(p_payload) is distinct from 'object' then return invalid; end if;
  if p_payload <> '{}'::jsonb then
    if p_owner is null then return forbidden; end if;
    if p_payload - array['title','body','kind','id','version'] <> '{}'::jsonb
      or jsonb_typeof(p_payload->'title') is distinct from 'string'
      or jsonb_typeof(p_payload->'body') is distinct from 'string'
      or jsonb_typeof(p_payload->'kind') is distinct from 'string'
      or char_length(p_payload->>'title')>100 or char_length(p_payload->>'body')>2000
    then return invalid; end if;
    v_title := btrim(p_payload->>'title',E' \t　');
    v_body := btrim(p_payload->>'body',E' \n\r\t　');
    v_kind := p_payload->>'kind';
    if v_title='' or v_body='' or v_kind not in ('notice','post')
      or v_title ~ '[[:cntrl:]]' or translate(v_body,E'\n\r\t','') ~ '[[:cntrl:]]'
    then return invalid; end if;
    if v_kind='notice' and not is_admin then return forbidden; end if;

    if p_payload ?| array['id','version'] then
      if jsonb_typeof(p_payload->'id') is distinct from 'number' or p_payload->>'id' !~ '^[1-9][0-9]{0,15}$'
        or jsonb_typeof(p_payload->'version') is distinct from 'number' or p_payload->>'version' !~ '^[1-9][0-9]{0,9}$'
      then return invalid; end if;
      target := (p_payload->>'id')::bigint;
      if target>9007199254740991 or (p_payload->>'version')::bigint>=2147483647 then return invalid; end if;
      select * into item from board_private.posts where id=target and not hidden for update;
      if not found or item.kind<>v_kind or (item.kind='post' and item.owner_hash<>p_owner)
        or (item.kind='notice' and not is_admin)
      then return forbidden; end if;
      if item.version<>(p_payload->>'version')::integer then return '{"error":"conflict"}'; end if;
      update board_private.posts set title=v_title,body=v_body,kind=v_kind,version=version+1,updated_at=now()
        where id=target;
    else
      -- 같은 소유자의 동시 요청을 직렬화한다. 숨김 글도 작성량에 포함한다.
      perform pg_advisory_xact_lock(hashtextextended('gw_board:'||p_owner,0));
      if (select count(*) filter (where created_at>now()-interval '1 hour')>=5 or bool_or(title=v_title and body=v_body)
          from board_private.posts where owner_hash=p_owner and created_at>now()-interval '24 hours')
      then return '{"error":"limited"}'; end if;
      -- 소유자가 달라도 일반 글은 1분에 20건까지다. 숨김 처리로 한도를 우회하지 않는다.
      if v_kind='post' then
        perform pg_advisory_xact_lock(42710,1);
        if (select count(*) from board_private.posts where kind='post' and created_at>now()-interval '1 minute')>=20
        then return '{"error":"limited"}'; end if;
      end if;
      insert into board_private.posts(owner_hash,kind,title,body)
        values(p_owner,v_kind,v_title,v_body) returning id into target;
    end if;
  end if;

  -- 목록과 글쓰기 응답에 같은 공개 필드만 사용한다. 해시와 관리용 상태는 반환하지 않는다.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'title',p.title,'body',p.body,'kind',p.kind,'version',p.version,
    'mine',coalesce(p.owner_hash=p_owner,false),
    'updated',to_char(p.updated_at at time zone 'Asia/Seoul','YYYY-MM-DD')
  ) order by (p.kind='notice') desc,p.created_at desc,p.id desc),'[]'::jsonb) into items
  from (values ('notice',5),('post',45)) as sections(kind,cap)
  cross join lateral (
    select * from board_private.posts
    where not hidden and kind=sections.kind and (target is null or id=target)
    order by created_at desc,id desc limit sections.cap
  ) p;
  if target is not null then return items->0; end if;
  return jsonb_build_object('items',items,'admin',is_admin);
end
$$;
revoke all on function board_api.gw_board(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function board_api.gw_board(text,text,jsonb) to anon;
notify pgrst, 'reload schema';
commit;
