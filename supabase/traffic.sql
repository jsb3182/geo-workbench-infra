-- 서울 프로젝트의 SQL Editor에서 관리자 권한으로 실행한다. 접속 암호는 별도로 설정한다.
begin;
do $$
declare gis_schema name;
begin
  if not exists (select from pg_roles where rolname='geo_traffic_sync') then
    create role geo_traffic_sync nologin noinherit connection limit 2;
  elsif exists (select from pg_roles r where rolname='geo_traffic_sync'
      and (rolsuper or rolcreaterole or rolcreatedb or rolbypassrls or rolreplication or rolinherit
           or exists (select from pg_auth_members where member=r.oid))) then
    raise exception '전용 역할 권한 확인 필요';
  end if;
  select n.nspname into strict gis_schema from pg_extension e
    join pg_namespace n on e.extnamespace=n.oid where e.extname='postgis';
  execute format('grant usage on schema %I to geo_traffic_sync',gis_schema);
end $$;

-- 프로젝트마다 PostGIS가 설치된 스키마가 다를 수 있다.
select set_config('search_path','pg_catalog,'||extnamespace::regnamespace::text,true)
  from pg_extension where extname='postgis';
create schema if not exists traffic_private;
revoke all on schema traffic_private from public,anon,authenticated,service_role,geo_traffic_sync;
grant usage on schema traffic_private to geo_traffic_sync;

create table if not exists traffic_private.snapshot(
  id text primary key check(id ~ '^(camera|event|safe|flow-[A-Za-z]+|forecast-[0-9]{1,4})$'),
  at bigint not null check(at>0),
  body jsonb not null check(jsonb_typeof(body)='object')
);
create table if not exists traffic_private.attempt(
  id text primary key references traffic_private.snapshot(id),
  attempted bigint not null check(attempted>0),
  success smallint not null check(success in (0,1))
);
create table if not exists traffic_private.budget(
  month text check(month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  layer text check(layer in ('camera','event','safe','flow','forecast')),
  calls integer not null check(calls between 0 and 900),
  primary key(month,layer)
);
create table if not exists traffic_private.point(
  layer text references traffic_private.snapshot(id) check(layer in ('camera','event','safe')),
  feature_id text not null,
  geom geometry(Point,4326) not null check(st_x(geom) between 124 and 132 and st_y(geom) between 33 and 39),
  primary key(layer,feature_id)
);
create index if not exists traffic_point_geo on traffic_private.point using gist(geom);

do $$
declare t text;
begin
  foreach t in array array['snapshot','attempt','budget','point'] loop
    execute format('alter table traffic_private.%I enable row level security',t);
    execute format('revoke all on traffic_private.%I from public,anon,authenticated,service_role,geo_traffic_sync',t);
    execute format('drop policy if exists traffic_batch on traffic_private.%I',t);
    execute format('create policy traffic_batch on traffic_private.%I for all to geo_traffic_sync using (true) with check (true)',t);
  end loop;
end $$;
grant select,insert,update on traffic_private.snapshot,traffic_private.attempt,traffic_private.budget to geo_traffic_sync;
grant select,insert,delete on traffic_private.point to geo_traffic_sync;
commit;
