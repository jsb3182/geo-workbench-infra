-- 기관 요청은 등록된 코드와 고정 영역만 받는다. 호출 주소와 응답 원문을 로그에 남기지 않는다.
create or replace function traffic_jobs.pull(c traffic_jobs.catalog,stamp text,credential text,cam text)
returns jsonb language plpgsql set search_path=pg_catalog,extensions as $$
declare
  area constant text:='&minX=124&maxX=132&minY=33&maxY=39';
  endpoint text;
  resp record;
  data jsonb;
  rows_json jsonb;
  total text;
begin
  endpoint:=case c.layer
    when 'event' then 'eventInfo?type=all&eventType=all'||area
    when 'safe' then 'posIncidentInfo?getType=json'||area
    when 'camera' then 'cctvInfo?type='||cam||'&cctvType=5'||area
    when 'flow' then 'trafficInfo?type=all&drcType=all&'||c.box
    when 'forecast' then 'bypassFCastInfo?sectionId='||split_part(c.id,'-',2)||'&fCastDate='||left(stamp,8)||'&fCastHour='||right(stamp,2)
    end;
  if endpoint is null or credential!~'^[a-fA-F0-9]{32}$' then raise exception '수집 조건 확인';end if;
  select status,content into strict resp from extensions.http_get('https://openapi.its.go.kr:9443/'||endpoint||
    case when c.layer='safe' then '' else '&getType=json' end||'&apiKey='||credential);
  if resp.status is distinct from 200 or octet_length(resp.content)>24000000 then raise exception '기관 응답 오류';end if;
  data:=resp.content::jsonb;
  if c.layer='camera' and jsonb_typeof(data#>'{response,data}')='array' then
    rows_json:=data#>'{response,data}';
    if jsonb_array_length(rows_json)=0 then raise exception '카메라 구분 누락';end if;
  else
    if data#>>'{header,resultCode}' is distinct from '0' then raise exception '기관 오류';end if;
    rows_json:=data#>'{body,items}';
    total:=data#>>'{body,totalCount}';
    if total='0' and coalesce(jsonb_typeof(rows_json),'null')='null' then rows_json:='[]';end if;
    if total is not null and (total!~'^[0-9]+$' or total::bigint>jsonb_array_length(rows_json)) then raise exception '응답 누락';end if;
  end if;
  if jsonb_typeof(rows_json) is distinct from 'array' then raise exception '응답 구조';end if;
  return rows_json;
end$$;

-- 예약과 자료 교체는 서로 다른 트랜잭션이다. 외부 호출 대기 중에는 DB 잠금을 잡지 않는다.
create or replace function traffic_jobs.work(job text,ms bigint)
returns boolean language plpgsql set search_path='' as $$
declare
  c traffic_jobs.catalog%rowtype;
  credential text;
  stamp text:=to_char((to_timestamp(ms/1000.0) at time zone 'Asia/Seoul')+interval '1 hour','YYYYMMDDHH24');
  raw jsonb;
  data jsonb;
  prior jsonb;
  matched integer;
  gis name;
begin
  if not exists(select from traffic_private.attempt where id=job and attempted=ms and success=0) then return false;end if;
  select * into strict c from traffic_jobs.catalog where id=job;
  select decrypted_secret into strict credential from vault.decrypted_secrets where name='gw_traffic_its';
  perform extensions.http_reset_curlopt();
  perform extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS','12000');
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS','18000');
  raw:=traffic_jobs.pull(c,stamp,credential,'ex');
  if job='camera' then raw:=raw||traffic_jobs.pull(c,stamp,credential,'its');end if;
  perform extensions.http_reset_curlopt();
  data:=traffic_jobs.normalize(job,raw,stamp);
  if position(lower(credential) in lower(data::text))>0 then raise exception '인증값 포함';end if;
  perform pg_advisory_xact_lock(48210492);
  if not exists(select from traffic_private.attempt where id=job and attempted=ms and success=0) then return false;end if;
  select body into strict prior from traffic_private.snapshot where id=job and at<ms;
  if data=prior then
    update traffic_private.snapshot set at=ms where id=job;
  else
    update traffic_private.snapshot set at=ms,body=data where id=job;
  end if;
  if job in ('safe','event','camera') then
    select extnamespace::regnamespace::text into strict gis from pg_extension where extname='postgis';
    perform set_config('search_path','pg_catalog,'||gis,true);
    if data<>prior then
      delete from traffic_private.point q where layer=job and not exists(
        select from jsonb_to_recordset(data->'items') as p(id text,x float8,y float8)
        where p.id=q.feature_id and p.x=st_x(q.geom) and p.y=st_y(q.geom));
      insert into traffic_private.point(layer,feature_id,geom)
        select job,p.id,st_setsrid(st_makepoint(p.x,p.y),4326)
        from jsonb_to_recordset(data->'items') as p(id text,x float8,y float8)
        on conflict(layer,feature_id) do nothing;
    end if;
    select count(*) into matched from traffic_private.point q
      join jsonb_to_recordset(data->'items') as p(id text,x float8,y float8)
        on p.id=q.feature_id and p.x=st_x(q.geom) and p.y=st_y(q.geom) where q.layer=job;
    if matched<>jsonb_array_length(data->'items') or matched<>(select count(*) from traffic_private.point where layer=job)
      then raise exception '공간점 대조';end if;
  end if;
  if not exists(select from traffic_private.snapshot where id=job and at=ms and body=data) then raise exception '자료 대조';end if;
  update traffic_private.attempt set success=1 where id=job and attempted=ms;
  return true;
exception when others then
  perform extensions.http_reset_curlopt();
  return false;
end$$;

-- Supabase의 관리형 HTTP는 extensions에 고정된다. 기관 외부로 리디렉션하지 않는다.
create or replace function traffic_jobs.ready(ms bigint)
returns boolean language plpgsql set search_path=pg_catalog,extensions as $$
declare
  last_check bigint;
  ok boolean;
  response integer;
begin
  if pg_database_size(current_database())>=420000000 then return false;end if;
  select checked_at,reachable into strict last_check,ok from traffic_jobs.link;
  if ok then return true;end if;
  -- 연결이 끊긴 동안에는 서비스별 예산을 건드리지 않고 매시간 한 번만 확인한다.
  if ms<last_check+3600000 then return false;end if;
  update traffic_jobs.link set checked_at=ms where not reachable and checked_at=last_check;
  if not found then return false;end if;
  begin
    perform extensions.http_reset_curlopt();
    perform extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS','12000');
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS','18000');
    select status into strict response from extensions.http_get('https://openapi.its.go.kr:9443/eventInfo?getType=json');
    -- 인증값 없는 요청에 대한 공식 서비스의 인증 요구 응답을 구분한다.
    ok:=coalesce(response=401,false);
  exception when others then
    ok:=false;
  end;
  perform extensions.http_reset_curlopt();
  update traffic_jobs.link set reachable=ok where checked_at=ms;
  return ok;
end$$;

create or replace procedure traffic_jobs.tick() language plpgsql as $$
declare
  ms bigint:=floor(extract(epoch from clock_timestamp())*1000);
  job text;
begin
  if not traffic_jobs.ready(ms) then return;end if;
  job:=traffic_jobs.reserve(ms);
  if job is null then return;end if;
  commit;
  if not traffic_jobs.work(job,ms) then
    update traffic_jobs.link set reachable=false,checked_at=ms where checked_at<=ms;
    commit;
    raise exception '교통 갱신 실패 · 기존 수집본 유지';
  end if;
end$$;
revoke execute on all routines in schema traffic_jobs from public,anon,authenticated,service_role,geo_traffic_sync;
