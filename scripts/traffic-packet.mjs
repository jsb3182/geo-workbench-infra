import {brotliCompressSync,brotliDecompressSync,gunzipSync,constants} from 'node:zlib'
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'

// 인증키를 전송하지 않고, 매번 임의 salt와 전송 전용 용도로 새 키를 파생한다.
function derive(key,nonce){
  if(!/^[\da-f]{32}$/i.test(key))throw Error('ITS 설정 누락')
  return hkdfSync('sha256',Buffer.from(key,'hex'),nonce,'geo-workbench/traffic/v1',32)
}
const partSize=44000,maxParts=32
function checkSize(packet){
  if(!packet.length||packet.length>partSize*maxParts)throw Error('암호화 전송 용량 초과')
  return packet
}

export function packetParts(packet){
  checkSize(packet)
  return Array.from({length:Math.ceil(packet.length/partSize)},(_,i)=>packet.slice(i*partSize,(i+1)*partSize))
}

export function seal(snapshot,key){
  const nonce=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',derive(key,nonce),nonce)
  const plain=JSON.stringify(snapshot)
  if(plain.includes(key))throw Error('인증 정보 포함')
  const body=Buffer.concat([cipher.update(brotliCompressSync(plain,{params:{[constants.BROTLI_PARAM_QUALITY]:10}})),cipher.final()])
  // 운영 조각 한도를 넘으면 기존 파일을 교체하기 전에 중단한다.
  return checkSize(Buffer.concat([nonce,cipher.getAuthTag(),body]).toString('base64'))
}
export function unseal(packet,key){
  const data=Buffer.from(packet,'base64'),nonce=data.subarray(0,12)
  const cipher=createDecipheriv('aes-256-gcm',derive(key,nonce),nonce)
  cipher.setAuthTag(data.subarray(12,28))
  const plain=Buffer.concat([cipher.update(data.subarray(28)),cipher.final()])
  const decode=plain[0]===31&&plain[1]===139?gunzipSync:brotliDecompressSync
  return JSON.parse(decode(plain,{maxOutputLength:16*1024*1024}))
}
export function packetFrom(env){
  const n=Number(env.ITS_PARTS)
  if(!Number.isInteger(n)||n<1||n>maxParts)throw Error('유효한 전송본 없음')
  return Array.from({length:n},(_,i)=>{
    const part=env['ITS_DATA_'+String(i).padStart(2,'0')]?.trim()
    if(!part)throw Error('전송본 조각 누락')
    return part
  }).join('')
}
