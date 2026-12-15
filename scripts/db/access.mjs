import {X509Certificate} from 'node:crypto'
import {ensure} from '../traffic-model.mjs'

export async function openClient(options){
  const {default:postgres}=await import('postgres')
  return postgres(options)
}
export function connection(env){
  const {TRAFFIC_POOL_HOST:host,TRAFFIC_DB_PASSWORD:password,SEOUL_HEALTH_PROJECT:project}=env
  ensure(/^aws-\d+-ap-northeast-2\.pooler\.supabase\.com$/.test(host)&&/^[a-z]{20}$/.test(project)&&password?.length>=24)
  const ca=env.TRAFFIC_DB_CA?.trim()
  ensure(ca&&new X509Certificate(ca).ca)
  return {host,port:5432,user:'geo_traffic_sync.'+project,password,database:'postgres',
    max:1,prepare:false,ssl:{ca,rejectUnauthorized:true},connect_timeout:12,idle_timeout:10,onnotice:()=>{}}
}

// 같은 트랜잭션에서 전용 계정과 비공개 스키마의 권한을 검사한 후에만 적재한다.
export async function requireTrafficRole(tx){
  await tx`set local statement_timeout='30s'`
  await tx`set local lock_timeout='5s'`
  const [role]=await tx`select current_user as name,
    set_config('search_path','pg_catalog,'||extnamespace::regnamespace::text,true)
    from pg_extension where extname='postgis'`
  ensure(role?.name==='geo_traffic_sync')
  const [privilege]=await tx`select not (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication or rolinherit)
    and not exists (select from pg_auth_members where member=pg_roles.oid)
    and not has_schema_privilege(current_user,'traffic_private','create')
    and not has_schema_privilege('anon','traffic_private','usage')
    and not has_schema_privilege('authenticated','traffic_private','usage') as restricted
    from pg_roles where rolname=current_user`
  ensure(privilege?.restricted)
  const [access]=await tx`select count(*)::int as n,
    bool_and(relrowsecurity and not has_table_privilege(current_user,oid,'TRUNCATE')
      and not has_table_privilege('anon',oid,'SELECT')
      and not has_table_privilege('authenticated',oid,'SELECT')) as locked
    from pg_class where relnamespace='traffic_private'::regnamespace and relkind='r'`
  ensure(access.n===4&&access.locked)
}
