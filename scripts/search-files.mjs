import {writeFileSync,appendFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

// 공개 소유 확인 문구만 허용한다. 운영 주소 이외의 빌드에 확인 파일을 남기지 않는다.
export function searchFiles({GOOGLE_SITE_HTML,NAVER_SITE_HTML,INDEXNOW_KEY}){
  const files={}
  for(const [text,pattern] of [
    [GOOGLE_SITE_HTML,/^google-site-verification: (google[a-f0-9]{16}\.html)$/],
    [NAVER_SITE_HTML,/^naver-site-verification: (naver[a-f0-9]{32}\.html)$/]
  ]){
    if(!text)continue
    const file=text.match(pattern)?.[1]
    if(!file)throw Error('검색엔진 소유 확인 파일이 올바르지 않습니다.')
    files[file]=text
    // Pages의 기본 .html 리디렉션 대신 같은 파일을 원래 주소에서 응답한다.
    files._redirects=(files._redirects||'')+'/'+file+' /'+file.slice(0,-5)+' 200\n'
  }
  if(INDEXNOW_KEY){
    if(!/^[a-f0-9]{32}$/.test(INDEXNOW_KEY))throw Error('IndexNow 확인값이 올바르지 않습니다.')
    files[INDEXNOW_KEY+'.txt']=INDEXNOW_KEY
  }
  return files
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  for(const [name,text] of Object.entries(searchFiles(process.env))){
    if(name==='_redirects')appendFileSync('dist/_redirects','\n'+text)
    else writeFileSync('dist/'+name,text,{flag:'wx'})
  }
}
