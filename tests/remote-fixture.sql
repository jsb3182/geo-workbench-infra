-- 격리된 로컬 또는 CI의 합성 DB에서만 실행한다.
begin;
do $$begin
 if current_database()<>'gw_traffic_fixture' then raise exception '시험 전용 DB 확인';end if;
end$$;
create schema extensions;
create schema board_api;
grant usage on schema board_api to anon;
create schema vault;
create table vault.decrypted_secrets(name text unique,decrypted_secret text);
create function vault.create_secret(text,text) returns void language sql as $$
  insert into vault.decrypted_secrets values($2,$1);
$$;
create schema traffic_jobs;
create function extensions.http_reset_curlopt() returns boolean language sql as $$select true$$;
create function extensions.http_set_curlopt(text,text) returns boolean language sql as $$select true$$;
create function extensions.http_get(text) returns table(status integer,content text) language sql as $$
 select case when $1='https://openapi.its.go.kr:9443/eventInfo?getType=json' then
   coalesce(nullif(current_setting('test.probe',true),''),'401')::int else 200 end,current_setting('test.fixture',true);
$$;
\ir ../build/traffic-main.sql
\ir ../build/traffic-main.sql
