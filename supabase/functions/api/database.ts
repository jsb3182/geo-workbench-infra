import postgres from "npm:postgres@3.4.7"

export function openHealthCheck(){
  const ca = Deno.env.get("DB_ROOT_CERT")
  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
    prepare: false, max: 1, idle_timeout: 5, connect_timeout: 6, ssl: ca ? { ca, rejectUnauthorized: true } : "verify-full"
  })
  return async () => {
    const [row] = await sql`select 1 as ok, exists(
      select from pg_extension where extname='postgis'
    ) as gis, to_regclass('public.geo_features') is not null as ready`
    return row.ok === 1 && row.gis && row.ready
  }
}
