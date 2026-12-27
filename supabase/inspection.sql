-- 서울 Supabase 관리자 전용. 게시판과 같은 서버 게이트를 사용하되 사용자와 기록은 분리한다.
begin;
do $check$
begin
  if not exists(select from board_private.config where id)
    or not exists(select from pg_namespace where nspname='board_api' and nspowner=current_user::regrole)
    or exists(select from pg_namespace where nspname='inspection_private' and nspowner<>current_user::regrole)
    or exists(select from pg_proc where pronamespace='board_api'::regnamespace and proname='gw_inspection'
      and (proowner<>current_user::regrole or oid is distinct from to_regprocedure('board_api.gw_inspection(text,jsonb)')))
    then raise exception '서버 인증과 전용 스키마 소유권 확인 필요'; end if;
  -- 관리형 인증 테이블 계약이 바뀌면 공개 전 중단한다.
  perform u.id,u.email_confirmed_at,u.deleted_at,u.banned_until,u.is_anonymous,s.id,s.not_after
    from auth.users u join auth.sessions s on s.user_id=u.id where false;
end
$check$;
create schema if not exists inspection_private;
revoke all on schema inspection_private from public,anon,authenticated,service_role;
create table if not exists inspection_private.entries(
  owner_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  building text not null check(building ~ '^[0-9a-f]{64}$'),
  topic text not null check(topic in ('corrosion','damage','mark','kit','mount','spray','closer','blocked','held_open','log')),
  status smallint not null check(status between 0 and 2),
  version integer not null default 1 check(version>0),
  created timestamptz not null default now(),
  updated timestamptz not null default now(),
  primary key(owner_id,id)
);
alter table inspection_private.entries enable row level security;
revoke all on inspection_private.entries from public,anon,authenticated,service_role;

create or replace function board_api.gw_inspection(p_gate text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $body$
declare
  who constant uuid:=auth.uid();
  op constant text:=p_payload->>'op';
  invalid constant jsonb:='{"error":"invalid"}';
  stale constant jsonb:='{"error":"conflict"}';
  target uuid;
  expected integer;
  items jsonb;
begin
  if who is null or p_gate is null or p_gate !~ '^[0-9a-f]{64}$'
    or not exists(select from board_private.config where id and gate_hash=encode(sha256(convert_to(p_gate,'UTF8')),'hex'))
    or not exists(select from auth.users u join auth.sessions s on s.user_id=u.id
      where u.id=who and s.id=(auth.jwt()->>'session_id')::uuid and u.email_confirmed_at is not null
        and u.deleted_at is null and u.is_anonymous is false and (u.banned_until is null or u.banned_until<=now())
        and (s.not_after is null or s.not_after>now()))
    then return '{"error":"forbidden"}'; end if;
  if jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>1024
    or op is null or op not in ('list','add','edit','delete') then return invalid; end if;
  if op='list' then
    if p_payload<>'{"op":"list"}' then return invalid; end if;
  else
    if coalesce(p_payload->>'id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return invalid; end if;
    target:=(p_payload->>'id')::uuid;
    if op in ('add','edit') and (coalesce(p_payload->>'topic','') not in
      ('corrosion','damage','mark','kit','mount','spray','closer','blocked','held_open','log')
      or coalesce((p_payload->'status')::text,'') not in ('0','1','2')) then return invalid; end if;
    if op='add' then
      if p_payload-array['op','id','building','topic','status']<>'{}'
        or jsonb_typeof(p_payload->'building') is distinct from 'string'
        or (p_payload->>'building') !~ '^[0-9a-f]{64}$' then return invalid; end if;
      -- 같은 시점의 마지막 한 자리도 한 요청에만 배정한다.
      perform pg_advisory_xact_lock(178614072,1);
      if (select count(*) from inspection_private.entries where owner_id=who)>=50
        or (select count(*) from inspection_private.entries)>=50000 then return '{"error":"limited"}'; end if;
      insert into inspection_private.entries(owner_id,id,building,topic,status)
        values(who,target,p_payload->>'building',p_payload->>'topic',(p_payload->>'status')::smallint)
        on conflict do nothing;
    else
      if coalesce((p_payload->'version')::text,'') !~ '^[1-9][0-9]{0,8}$' then return invalid; end if;
      expected:=(p_payload->>'version')::integer;
      if op='edit' then
        if p_payload-array['op','id','topic','status','version']<>'{}' then return invalid; end if;
        update inspection_private.entries set topic=p_payload->>'topic',status=(p_payload->>'status')::smallint,
          updated=clock_timestamp(),version=version+1 where owner_id=who and id=target and version=expected;
      else
        if p_payload-array['op','id','version']<>'{}' then return invalid; end if;
        delete from inspection_private.entries where owner_id=who and id=target and version=expected;
      end if;
    end if;
    if not found then return stale; end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'building',building,'topic',topic,'status',status,
    'version',version,'created',created,'updated',updated) order by created desc,id),'[]'::jsonb)
    into items from inspection_private.entries where owner_id=who;
  return jsonb_build_object('items',items);
end
$body$;
revoke all on function board_api.gw_inspection(text,jsonb) from public,anon,authenticated,service_role;
grant usage on schema board_api to authenticated;
grant execute on function board_api.gw_inspection(text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
