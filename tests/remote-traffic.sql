\ir remote-fixture.sql
do $$
declare
  now_ms bigint:=floor(extract(epoch from clock_timestamp())*1000);
  guard text:=repeat('a',64);
  api text:=repeat('b',32);
  j text;
  r jsonb;
  saved bigint;
  amount int;
begin
  if has_function_privilege('anon','traffic_jobs.work(text,bigint)','execute')
     or has_schema_privilege('anon','traffic_jobs','usage') or has_schema_privilege('anon','traffic_private','usage')
     or has_function_privilege('authenticated','board_api.gw_traffic(text,text)','execute')
     or not has_function_privilege('anon','board_api.gw_traffic(text,text)','execute')
     or not has_function_privilege('geo_traffic_sync','traffic_private.install_traffic(text,text)','execute')
     then raise exception '권한 분리';end if;
  perform set_config('test.probe','503',true);
  if traffic_jobs.ready(now_ms) or exists(select from traffic_private.budget)
    then raise exception '장애 중 예약 차단';end if;
  perform set_config('test.probe','401',true);
  if traffic_jobs.ready(now_ms+3599999) or not traffic_jobs.ready(now_ms+3600000)
    or not traffic_jobs.ready(now_ms+3600001) then raise exception '재시도 간격과 자동 복구';end if;
  perform traffic_private.install_traffic(api,encode(sha256(convert_to(guard,'UTF8')),'hex'));
  begin
    perform traffic_private.install_traffic(api,guard);
    raise exception '재등록 차단 실패';
  exception when insufficient_privilege then null;end;
  if (select count(*) from traffic_jobs.catalog)<>167 then raise exception '구간 수';end if;
  insert into traffic_private.snapshot select id,now_ms,'{"items":[]}'::jsonb from traffic_jobs.catalog;
  insert into traffic_private.attempt select id,at,1 from traffic_private.snapshot;
  if traffic_jobs.reserve(now_ms) is not null then raise exception '중복 수집';end if;
  update traffic_private.snapshot set at=now_ms-4000000 where id='event';
  update traffic_private.attempt set attempted=now_ms-4000000 where id='event';
  j:=traffic_jobs.reserve(now_ms);
  if j is distinct from 'event' or traffic_jobs.reserve(now_ms+5) is not null then raise exception '중복 예약';end if;
  perform set_config('test.fixture','{"header":{"resultCode":"0"},"body":{"totalCount":3,"items":[{"coordX":"127","coordY":37,"roadName":"예시","eventType":"공사","message":"통제","secret":"제외"},{"coordX":127,"coordY":37,"roadName":"예시","eventType":"공사","message":"통제"},{"coordX":150,"coordY":2}]}}',true);
  if not traffic_jobs.work(j,now_ms) then raise exception '가상 돌발 저장';end if;
  r:=board_api.gw_traffic(guard,'event');
  if (r->>'at')::bigint<>now_ms or r->'previous'<>'false' or jsonb_array_length(r->'items')<>1 or
     r#>>'{items,0,kind}'<>'work' or r#>>'{items,0,blocked}'<>'true' or r::text like '%secret%'
     or (select count(*) from traffic_private.point)<>1 then raise exception '정규화 대조';end if;
  if board_api.gw_traffic('0','event') is not null or board_api.gw_traffic(guard,'budget') is not null
    or board_api.gw_traffic(guard,'safe-221') is not null then raise exception '조회 범위'; end if;
  update traffic_private.attempt set attempted=now_ms+1,success=0 where id='event';
  perform set_config('test.fixture','{"header":{"resultCode":"0"},"body":{"totalCount":1,"items":[]}}',true);
  if traffic_jobs.work('event',now_ms+1) or traffic_jobs.work('event',now_ms) then raise exception '불완전·오래된 응답';end if;
  r:=board_api.gw_traffic(guard,'event');
  if r->'previous'<>'true' or jsonb_array_length(r->'items')<>1 then raise exception '직전 성공 유지';end if;
  update traffic_private.attempt set attempted=now_ms+2 where id='event';
  perform set_config('test.fixture','{"header":{"resultCode":0},"body":{"totalCount":0}}',true);
  if not traffic_jobs.work('event',now_ms+2) then raise exception '정상 0건 저장';end if;
  if exists(select from traffic_private.point) then raise exception '정상 0건 지점 정리';end if;
  r:=traffic_jobs.normalize('flow-seoul','[{"roadName":"예시로","linkId":"12","speed":"31","createdDate":"20261224091014"},{"speed":"-1"}]','2026122600');
  if r->>'area'<>'서울 도심' or r#>>'{items,0,time}'<>'2026-12-24 09:10' or r->>'count'<>'1' then raise exception '소통';end if;
  r:=traffic_jobs.normalize('forecast-1','[{"sectionId":1,"fcastDate":"20261226","fcastHour":0,"sectionType":"M","speed":"20"},{"sectionId":1,"fcastDate":"20261226","fcastHour":0,"sectionType":"M","speed":"31"}]','2026122600');
  if r->>'main'<>'25.5' or r->>'hour'<>'00' or r->'detour'<>'null' then raise exception '예측';end if;
  r:=traffic_jobs.normalize('safe','[{"startX":127,"startY":37,"occrrncId":5},{"startX":127.1,"startY":37,"occrrncId":5}]','');
  if jsonb_array_length(r->'items')<>1 then raise exception '주의운전';end if;
  update traffic_private.snapshot set body=r where id='safe';
  if jsonb_array_length(board_api.gw_traffic(guard,'safe-142')->'items')<>1 then raise exception '타일'; end if;
  update traffic_private.snapshot set at=now_ms-90000000 where id='camera';
  update traffic_private.attempt set attempted=now_ms-90000000 where id='camera';
  insert into traffic_private.budget select month,'camera',899 from traffic_private.budget where layer='event';
  if traffic_jobs.reserve(now_ms) is not null then raise exception '2회 한도';end if;
  update traffic_private.budget set calls=898 where layer='camera';
  j:=traffic_jobs.reserve(now_ms);
  if j is distinct from 'camera' or (select calls from traffic_private.budget where layer='camera')<>900 then raise exception '예산 제한';end if;
  perform set_config('test.fixture','{"response":{"data":[{"coordx":127,"coordy":37,"cctvname":"지점","cctvurl":"https://invalid.local/"}]}}',true);
  if not traffic_jobs.work(j,now_ms) then raise exception '카메라';end if;
  r:=board_api.gw_traffic(guard,'camera-142');
  if jsonb_array_length(r->'items')<>1 or r::text like '%invalid.local%' then raise exception '영상 제한'; end if;
  if (board_api.gw_traffic(guard,'versions')#>>'{camera,0}')::bigint<>now_ms then raise exception '변경 판정'; end if;
  raise notice '역할, 167개 목록, 중복 예약, 5종 처리, 실패 복구, 예산, 버전 검사 통과';
end$$;
rollback;
