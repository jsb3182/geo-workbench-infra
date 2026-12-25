-- 기관 원본의 표시 허용 항목만 남긴다. 잘못된 응답을 정상 0건으로 바꾸지 않는다.
create or replace function traffic_jobs.normalize(job text,raw jsonb,stamp text)
returns jsonb language plpgsql set search_path='' as $$
declare
  c traffic_jobs.catalog%rowtype;
  v jsonb;
  n integer;
  m numeric;
  d numeric;
begin
  select * into strict c from traffic_jobs.catalog where id=job;
  if jsonb_typeof(raw) is distinct from 'array' then raise exception '목록 형식';end if;
  n:=jsonb_array_length(raw);
  if c.layer='flow' then
    with good as (
      select left(trim(r->>'roadName'),60) as road,r->>'linkId' as link,r->>'createdDate' as t,
        case when trim(r->>'speed')~'^[0-9]{1,3}([.][0-9]+)?$' then (r->>'speed')::numeric end as speed,i
      from jsonb_array_elements(raw) with ordinality as x(r,i)
      where length(trim(r->>'roadName'))>0 and r->>'linkId'~'^[0-9]{1,18}$' and r->>'createdDate'~'^[0-9]{14}$'
    ), ranked as (
      select road,link,speed,substr(t,1,4)||'-'||substr(t,5,2)||'-'||substr(t,7,2)||' '||substr(t,9,2)||':'||substr(t,11,2) as time,
        row_number() over(order by left(t,12) desc,speed,i) as k
      from good where speed between 0 and 250
    )
    select jsonb_build_object('area',c.area,'count',count(*),'items',
      coalesce(jsonb_agg(to_jsonb(z)-'k' order by k) filter(where k<=8),'[]')) into v from ranked z;
    if n>0 and (v->>'count')::integer=0 then raise exception '소통 형식';end if;
    return v;
  elsif c.layer='forecast' then
    if stamp!~'^[0-9]{10}$' then raise exception '예측 시각';end if;
    with good as (
      select r->>'sectionType' as t,
        case when trim(r->>'speed')~'^[0-9]{1,3}([.][0-9]+)?$' then (r->>'speed')::numeric end as speed
      from jsonb_array_elements(raw) r
      where r->>'sectionId'=split_part(job,'-',2) and r->>'fcastDate'=left(stamp,8)
        and r->>'fcastHour'~'^[0-9]{1,2}$' and lpad(r->>'fcastHour',2,'0')=right(stamp,2)
    )
    select round(avg(speed) filter(where t='M'),1),round(avg(speed) filter(where t='D'),1) into m,d
      from good where speed between 0 and 250;
    if n>0 and m is null and d is null then raise exception '예측 시각 불일치';end if;
    return jsonb_build_object('date',left(stamp,8),'hour',right(stamp,2),'main',m,'detour',d);
  end if;

  with source as (
    select i,
      trim(r->>(case job when 'camera' then 'coordx' when 'safe' then 'startX' else 'coordX' end)) as sx,
      trim(r->>(case job when 'camera' then 'coordy' when 'safe' then 'startY' else 'coordY' end)) as sy,
      left(trim(coalesce(r->>(case when job='safe' then 'outbrkType' else 'eventType' end),'')),240) as category,
      nullif(left(trim(r->>(case when job='safe' then 'routeName' else 'roadName' end)),240),'') as road,
      left(trim(coalesce(r->>'message','')),240) as detail,
      concat_ws(' ',left(r->>'lanesBlockType',240),left(r->>'lanesBlocked',240),left(r->>'message',240)) as block,
      coalesce(nullif(left(trim(r->>'cctvname'),240),''),'CCTV') as camera,
      case when r->>'cctvurl' ~ '^https://cctvsec[.]ktict[.]co[.]kr/[^?#[:space:]]*$' and length(r->>'cctvurl')<=2048
        then r->>'cctvurl' end as url,
      case when job='safe' then nullif(r->>'occrrncId','') end as incident
    from jsonb_array_elements(raw) with ordinality as a(r,i)
  ), coords as (
    select *,case when sx~'^[0-9]{3}([.][0-9]+)?$' then sx::float8 end as x,
      case when sy~'^[0-9]{2}([.][0-9]+)?$' then sy::float8 end as y from source
  ), prepared as (
    select i,x,y,incident,url,
      case when job<>'event' then job when category like '%사고%' then 'accident'
        when category like '%공사%' then 'work' else 'other' end as kind,
      case when job='camera' then camera else coalesce(nullif(concat_ws(' · ',road,nullif(category,'')),''),
        case when job='safe' then '주의운전' else '돌발' end) end as name,
      case when job<>'camera' then detail end as detail,
      case when job='event' then block ~ '(통제|차단|폐쇄)' and block !~ '(해제|종료|통제[[:space:]]*없|차단[[:space:]]*없|통제[[:space:]]*예정)' end as blocked
      from coords where x between 124 and 132 and y between 33 and 39
  ), unique_points as (
    select *,row_number() over(partition by coalesce(to_jsonb(incident),jsonb_build_array(kind,name,x,y,detail)) order by i) as dup
    from prepared
  ), numbered as (
    select x,y,kind,name,detail,blocked,url,row_number() over(order by i)-1 as pos
    from unique_points where dup=1
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(p)-'pos'||jsonb_build_object('id',job||':'||pos)) order by pos),'[]')
    into v from numbered p;
  if (n>0 or job='camera') and jsonb_array_length(v)=0 then raise exception '지점 누락';end if;
  return jsonb_build_object('items',v);
end$$;
