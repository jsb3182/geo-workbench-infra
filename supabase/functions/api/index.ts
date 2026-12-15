import { openHealthCheck } from "./database.ts"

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
  const check = openHealthCheck()
  Deno.serve((req) => health(req, Deno.env.get("SB_REGION") ?? "", check))
}
