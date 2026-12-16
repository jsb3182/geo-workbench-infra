const origin='https://geo-workbench-33r.pages.dev'
const rpc='https://zuthutyiuxhrduypdiay.supabase.co/rest/v1/rpc/gw_board'
const cookie='__Host-gw-board'
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
const digest=async value=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))))
const positive=n=>Number.isSafeInteger(n)&&n>0
const text=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n

function answer(status,value=null,setCookie){
  const headers={'Content-Type':'application/json;charset=utf-8','Cache-Control':'private, no-store',
    'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'}
  if(setCookie)headers['Set-Cookie']=cookie+'='+setCookie+'; Max-Age=31536000; Path=/; Secure; HttpOnly; SameSite=Strict'
  return new Response(value?JSON.stringify(value):null,{status,headers})
}

// 본문·제목 외에 관리자·소유자 필드나 임의 SQL 인자를 넘길 수 없게 한다.
async function draft(request){
  if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')||
     Number(request.headers.get('content-length'))>16384)return
  const reader=request.body?.getReader()
  if(!reader)return
  let size=0,source=''
  const decoder=new TextDecoder('utf-8',{fatal:true})
  for(;;){
    const {done,value}=await reader.read()
    if(done)break
    size+=value.length
    if(size>16384){await reader.cancel();return}
    source+=decoder.decode(value,{stream:true})
  }
  const data=JSON.parse(source+decoder.decode())
  if(!data||Object.keys(data).some(k=>!['kind','title','body','id','version'].includes(k)))return
  const {title,body,kind,id,version}=data
  if(!text(title,100)||!text(body,2000)||/[\u0000-\u001f\u007f]/.test(title)||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body)||!['post','notice'].includes(kind)||
    (id!==undefined||version!==undefined)&&!(positive(id)&&positive(version)))return
  return {kind,title:title.trim(),body:body.trim(),id,version}
}

function project(row){
  const {id,kind,title,body,mine,updated,version}=row
  if(!positive(id)||!positive(version)||typeof mine!=='boolean'||!['notice','post'].includes(kind)||
    !text(title,100)||!text(body,2000)||!/^\d{4}-\d{2}-\d{2}$/.test(updated))throw Error('응답 형식')
  return {id,kind,title,body,mine,updated,version}
}

export async function onRequest({request,env},http=fetch){
  const write=request.method==='POST'
  if(request.url!==origin+'/board-feed'||!['GET','POST'].includes(request.method)||
    request.headers.get('sec-fetch-site')!=='same-origin'||request.headers.get('referer')!==origin+'/'||
    request.headers.get('x-map-client')!=='geo-workbench'||write&&request.headers.get('origin')!==origin)return answer(404)
  const gate=env?.BOARD_GATE,key=env?.BOARD_PUBLISHABLE
  if(!write&&!gate&&!key)return answer(200,{readonly:true})
  if(!/^[0-9a-f]{64}$/.test(gate)||!/^sb_publishable_[\w-]{10,200}$/.test(key))return answer(503)
  const saved=request.headers.get('cookie')?.split(';').map(s=>s.trim()).find(k=>k.startsWith(cookie+'='))?.slice(cookie.length+1)
  const known=/^[a-f0-9]{64}$/.test(saved)
  if(write&&!known)return answer(403)
  const payload=write?await draft(request).catch(()=>null):{}
  if(!payload)return answer(400)
  try{
    // 브라우저별 임의값만 사용한다. 주소·IP·사용자 에이전트·원본 쿠키는 DB에 전달하지 않는다.
    const token=known?saved:hex(crypto.getRandomValues(new Uint8Array(32)))
    const response=await http(rpc,{method:'POST',headers:{apikey:key,'Content-Type':'application/json'},
      body:JSON.stringify({p_gate:gate,p_owner:await digest(token),p_payload:payload}),
      // 구형 Workers에서도 리디렉션을 따라가지 않는다. 아래에서 모든 3xx 응답을 거부한다.
      redirect:'manual',signal:AbortSignal.timeout(9000)})
    if(!response.ok||!response.headers.get('content-type')?.startsWith('application/json'))return answer(503)
    const data=await response.json()
    if(data?.error){
      const codes=new Map([['conflict',409],['forbidden',403],['invalid',400],['limited',429]])
      return answer(codes.get(data.error)??503)
    }
    if(write)return answer(200,project(data))
    if(!Array.isArray(data?.items)||data.items.length>50||typeof data.admin!=='boolean')return answer(503)
    return answer(200,{items:data.items.map(project),admin:data.admin},known?undefined:token)
  }catch{return answer(503)}
}
