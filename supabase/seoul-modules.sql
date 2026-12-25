create schema if not exists traffic_jobs;
revoke all on schema traffic_jobs from public,anon,authenticated,service_role,geo_traffic_sync;
create extension if not exists pg_cron;
create extension if not exists http with schema traffic_jobs;
do $$begin
  if not exists(select from pg_extension where extname='http' and extnamespace='traffic_jobs'::regnamespace)
    or to_regclass('vault.decrypted_secrets') is null or to_regclass('cron.job') is null
    or to_regclass('traffic_private.snapshot') is null then raise exception '서울 확장과 기존 DB 확인';end if;
end$$;
