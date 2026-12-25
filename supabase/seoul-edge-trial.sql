begin;
-- 운영자가 서울 DB 안에서 이번 무인증 기관 연결 점검 한 건만 허용한다.
create table if not exists traffic_jobs.edge_trial(
  singleton boolean primary key check(singleton),
  expires bigint not null,
  signature bytea not null
);
alter table traffic_jobs.edge_trial enable row level security;
revoke all on traffic_jobs.edge_trial from public,anon,authenticated,service_role,geo_traffic_sync;
with t as (select floor(extract(epoch from clock_timestamp()))::bigint+240 as expires)
insert into traffic_jobs.edge_trial
select true,expires,extensions.hmac('seoul-its:probe:'||expires,guard_hash,'sha256')
from t cross join traffic_jobs.reader
on conflict(singleton) do update set expires=excluded.expires,signature=excluded.signature
returning to_timestamp(expires) at time zone 'Asia/Seoul' as until_kst;
commit;
