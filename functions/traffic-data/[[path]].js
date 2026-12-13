// 공개 함수는 검증한 주소로만 자료를 읽는다.
export function onRequest(){return new Response(null,{status:404})}
