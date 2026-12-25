import postgres from "npm:postgres@3.4.7"

// 플랫폼의 JWT 승인에 더해 DB가 서명한 4분짜리 점검 한 건을 원자적으로 소진한다.
const ca = Deno.env.get("DB_ROOT_CERT")
const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  prepare:false,max:1,idle_timeout:5,connect_timeout:6,
  ssl:ca ? {ca,rejectUnauthorized:true} : "verify-full"
})
async function consume(){
  const rows = await db`
    delete from traffic_jobs.edge_trial t using traffic_jobs.reader r
    where t.singleton and r.singleton and t.expires between
      extract(epoch from clock_timestamp()) and extract(epoch from clock_timestamp())+240
      and t.signature=extensions.hmac('seoul-its:probe:'||t.expires,r.guard_hash,'sha256')
    returning 1`
  return rows.length===1
}

Deno.serve(async (req: Request) => {
  const reply = (state: string, status=200) => Response.json({state},{status,headers:{"cache-control":"no-store"}})
  const url = new URL(req.url)
  if (req.method!=="POST" || url.pathname!=="/seoul-its" || url.search)
    return reply("closed",404)
  if (Deno.env.get("SB_REGION") !== "ap-northeast-2") return reply("outside-seoul",409)
  try {
    if (!await consume()) return reply("denied",403)
  } catch {
    return reply("database-unavailable",503)
  }
  try {
    const r = await fetch("https://openapi.its.go.kr:9443/eventInfo?getType=json",{
      signal:AbortSignal.timeout(12000),redirect:"error",credentials:"omit"
    })
    await r.body?.cancel()
    return reply("seoul-http-"+r.status)
  } catch (error) {
    return reply(error instanceof Error && error.name === "TimeoutError" ? "seoul-timeout":"seoul-unavailable")
  }
})
