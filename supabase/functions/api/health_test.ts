import { health } from "./index.ts"

const url = "https://example.com/api/health"
const seoul = "ap-northeast-2"
const fail = () => { throw new Error("secret-not-for-output") }

Deno.test("서울에서 허용한 경로만 DB 상태를 확인한다", async () => {
  let calls = 0
  for (const [path, method, region, status] of [
    ["/api/health", "GET", seoul, 200],
    ["/api/health", "POST", seoul, 405],
    ["/api/health?anything=1", "GET", seoul, 400],
    ["/api/geocode", "GET", seoul, 404],
    ["/api/health", "GET", "us-east-1", 503],
    ["/api/health", "GET", "", 503]
  ] as const) {
    const result = await health(new Request(new URL(path, url), {method}), region, async () => {
      calls++
      return true
    })
    if (result.status !== status || result.headers.get("cache-control") !== "no-store") {
      throw Error("응답 오류 " + path + " " + result.status)
    }
    if ((await result.json()).database !== (status === 200)) throw Error("상태 값 불일치")
  }
  if (calls !== 1) throw Error("허용되지 않은 DB 호출")
})

Deno.test("DB 장애나 예외가 발생해도 연결 정보는 응답에 없다", async () => {
  for (const probe of [fail, async () => false]) {
    const result = await health(new Request(url), seoul, probe)
    if (result.status !== 503 || await result.text() !== JSON.stringify({database:false})) {
      throw Error("실패 응답 오류")
    }
  }
})
