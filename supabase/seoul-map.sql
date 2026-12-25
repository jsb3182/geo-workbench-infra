-- 공개 운영 함수는 지도 전용 확인값과 고정 조회 코드만 받는다. 임의 SQL, 주소, 경계, 개인 위치를 받지 않는다.
create or replace function board_api.gw_traffic(p_guard text,p_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  requested text:=p_id;
  tile integer;
  output jsonb;
  stamp bigint;
  old boolean;
  unavailable_since bigint;
begin
  if p_guard is null or p_guard!~'^[a-f0-9]{64}$' or p_id is null or length(p_id)>32
    or not exists(select from traffic_jobs.reader where guard_hash=encode(sha256(convert_to(p_guard,'UTF8')),'hex'))
    then return null;end if;
  select checked_at into unavailable_since from traffic_jobs.link where not reachable and checked_at>0;
  if p_id='versions' then
    return (select jsonb_object_agg(s.id,jsonb_build_array(s.at,
      a.success=0 or coalesce(unavailable_since>=s.at+3600000::bigint*c.period,false))) from traffic_private.snapshot s
      join traffic_private.attempt a using(id) join traffic_jobs.catalog c using(id) where s.id in ('event','safe','camera'));
  elsif p_id ~ '^(safe|camera)-(0|[1-9][0-9]{0,2})$' then
    tile:=split_part(p_id,'-',2)::integer;
    if tile>220 then return null;end if;
    requested:=split_part(p_id,'-',1);
  elsif not (p_id='event' or p_id ~ '^(flow-[A-Za-z]+|forecast-[1-9][0-9]{0,3})$') then return null;end if;
  select s.body,s.at,a.success=0 or coalesce(unavailable_since>=s.at+3600000::bigint*c.period,false)
    into output,stamp,old from traffic_private.snapshot s
    join traffic_private.attempt a using(id) join traffic_jobs.catalog c using(id) where s.id=requested;
  if not found then return null;end if;
  if tile is not null then
    select jsonb_build_object('items',coalesce(jsonb_agg(v order by pos),'[]')) into output
      from jsonb_array_elements(output->'items') with ordinality as x(v,pos)
      where floor(((v->>'y')::float8-32.75)*2)*17+floor(((v->>'x')::float8-123.75)*2)=tile;
  end if;
  return output||jsonb_build_object('at',stamp,'previous',old);
end$$;
revoke all on function board_api.gw_traffic(text,text) from public,anon,authenticated,service_role;
grant execute on function board_api.gw_traffic(text,text) to anon;
notify pgrst,'reload schema';
