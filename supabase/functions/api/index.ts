import postgres from "npm:postgres@3.4.7"

// 실서비스와 분리된 서울 DB 상태 확인 전용 함수이다.
export async function health(req: Request, region: string, check: () => Promise<boolean>) {
  const result = (status: number) => Response.json({ database: status === 200 },
    { status, headers: { "cache-control": "no-store" } })
  const url = new URL(req.url)
  if (url.pathname !== "/api/health") return result(404)
  if (req.method !== "GET") return result(405)
  if (url.search || req.body) return result(400)
  if (region !== "ap-northeast-2") return result(503)
  try {
    return result(await check() ? 200 : 503)
  } catch {
    return result(503)
  }
}

if (import.meta.main || Deno.env.has("DENO_DEPLOYMENT_ID")) {
  const ca = Deno.env.get("DB_ROOT_CERT")
  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
    prepare: false, max: 1, idle_timeout: 5, connect_timeout: 6, ssl: ca ? { ca, rejectUnauthorized: true } : "verify-full"
  })
  Deno.serve((req) => health(req, Deno.env.get("SB_REGION") ?? "", async () => {
    const [row] = await sql`select 1 as ok, exists(
      select from pg_extension where extname='postgis'
    ) as gis, to_regclass('public.geo_features') is not null as ready`
    return row.ok === 1 && row.gis && row.ready
  }))
}
