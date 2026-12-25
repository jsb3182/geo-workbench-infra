-- 카탈로그와 지도 확인값을 원본 테이블 및 외부 공개 스키마에서 분리한다.
revoke all on schema traffic_jobs from public,anon,authenticated,service_role,geo_traffic_sync;
create table if not exists traffic_jobs.catalog(
  id text primary key,layer text not null,period integer not null check(period between 1 and 144),
  box text not null,area text not null
);
create table if not exists traffic_jobs.reader(
  singleton boolean primary key check(singleton),guard_hash text not null check(guard_hash ~ '^[a-f0-9]{64}$')
);
-- 첫 연결과 통신 장애 후에는 인증값을 보내기 전에 공식 주소의 응답을 확인한다.
create table if not exists traffic_jobs.link(
  singleton boolean primary key check(singleton),checked_at bigint not null,reachable boolean not null
);
insert into traffic_jobs.link values(true,0,false) on conflict do nothing;
alter table traffic_jobs.link enable row level security;
alter table traffic_jobs.reader enable row level security;
alter table traffic_jobs.catalog enable row level security;
revoke all on all tables in schema traffic_jobs from public,anon,authenticated,service_role,geo_traffic_sync;
insert into traffic_jobs.catalog
  select * from jsonb_to_recordset('__CATALOG__'::jsonb) as x(id text,layer text,period integer,box text,area text)
  on conflict(id) do update set layer=excluded.layer,period=excluded.period,box=excluded.box,area=excluded.area;
do $$begin
  if (select count(*) from traffic_jobs.catalog)<>167 then raise exception '수집 목록 확인';end if;
end$$;

-- 운영 전송 역할이 기존 비밀값을 최초 1회 입력한다. 조회·교체·삭제 권한은 부여하지 않는다.
create or replace function traffic_private.install_traffic(p_key text,p_hash text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(48210492);
  if p_key is null or p_key!~'^[a-fA-F0-9]{32}$' or p_hash is null or p_hash!~'^[a-f0-9]{64}$'
    or exists(select from traffic_jobs.reader)
    or exists(select from vault.decrypted_secrets where name='gw_traffic_its') then
    raise insufficient_privilege using message='기존 설정 보존';
  end if;
  perform vault.create_secret(p_key,'gw_traffic_its');
  insert into traffic_jobs.reader values(true,p_hash);
end$$;
revoke all on function traffic_private.install_traffic(text,text) from public,anon,authenticated,service_role;
-- 갱신 적용 시 회수했던 최초 등록 권한이 다시 열리지 않게 한다.
do $$begin
  if not exists(select from traffic_jobs.reader) then
    grant execute on function traffic_private.install_traffic(text,text) to geo_traffic_sync;
  else
    revoke execute on function traffic_private.install_traffic(text,text) from geo_traffic_sync;
  end if;
end$$;

-- 서울의 월별 사용량과 진행 중인 예약을 먼저 확정한다. 이미 끝난 시점으로 되돌리지 않는다.
create or replace function traffic_jobs.reserve(ms bigint)
returns text language plpgsql set search_path='' as $$
declare
  j record;
  ym text:=to_char(to_timestamp(ms/1000.0) at time zone 'Asia/Seoul','YYYY-MM');
begin
  if pg_database_size(current_database())>=420000000 then return null; end if;
  perform pg_advisory_xact_lock(48210492);
  if not exists(select from traffic_jobs.reader)
    or (select count(*) from traffic_private.snapshot)<>167 or
    (select count(*) from traffic_private.attempt)<>167 then return null;end if;
  for j in
    select c.id,c.layer,case when c.layer='camera' then 2 else 1 end as cost
    from traffic_jobs.catalog c join traffic_private.snapshot s using(id) join traffic_private.attempt a using(id)
    where ms>=greatest(s.at,a.attempted)+3600000::bigint*
      case when a.success=0 then least(6,c.period) else c.period end
    order by case when c.layer='event' then 0 when c.layer in ('safe','camera') then 1
      when c.layer='flow' then 2 else 3 end,a.attempted,c.id
  loop
    insert into traffic_private.budget as b(month,layer,calls) values(ym,j.layer,j.cost)
      on conflict(month,layer) do update set calls=b.calls+excluded.calls where b.calls+excluded.calls<=900;
    if found then
      update traffic_private.attempt set attempted=ms,success=0 where id=j.id;
      return j.id;
    end if;
  end loop;
  return null;
end$$;
