import {lstatSync,readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {pathToFileURL} from 'node:url'

export const routes={version:1,include:['/map-config','/board-feed','/inspection-history','/traffic','/map-layers','/traffic-data/*'],exclude:[]}

// 압축 전과 복원 직후에 같은 규칙으로 확인한다. 오류에는 파일 내용과 이름을 남기지 않는다.
export function checkBundle(dir,revision){
  if(!/^[a-f0-9]{40}$/.test(revision)||!lstatSync(dir).isDirectory())throw Error('웹 버전 또는 폴더 오류')
  function inspect(root){
    for(const item of readdirSync(root,{withFileTypes:true})){
      if(item.name.startsWith('.')||/^(functions|_worker\.js|_redirects|node_modules|traffic-data)$/i.test(item.name)||
        !item.isFile()&&!item.isDirectory())throw Error('정적 파일에서 허용하지 않는 항목')
      if(item.isDirectory())inspect(join(root,item.name))
      else if(item.name!=='_headers'&&!/\.(html|js|css|txt|svg|png|webp|ico|woff2|wasm|xml|json|bin)$/i.test(item.name))
        throw Error('정적 파일에서 허용하지 않는 형식')
      else if(/\.(?:js|css|html)$/i.test(item.name)&&/sourceMappingURL|sourcesContent/i.test(readFileSync(join(root,item.name),'utf8')))
        throw Error('정적 파일의 소스 매핑 금지')
    }
  }
  inspect(dir)
  const read=name=>readFileSync(join(dir,name),'utf8')
  if(read('revision.txt').trim()!==revision)throw Error('빌드와 검증한 웹 버전 불일치')
  let config
  try{config=JSON.parse(read('_routes.json'))}catch{throw Error('공개 함수 경로 형식 오류')}
  if(!isDeepStrictEqual(config,routes))throw Error('공개 함수 경로 불일치')
  if(!read('index.html').includes('스냅 검수'))throw Error('시작 화면 오류')
  const policy=read('_headers').split(/\r?\n/).find(s=>s.trim().startsWith('Content-Security-Policy:'))
  const rules=policy?.split(':').slice(1).join(':').split(';').map(rule=>rule.trim())
  if(!["frame-ancestors 'self'","object-src 'none'","base-uri 'none'"].every(rule=>rules?.includes(rule)))
    throw Error('필수 보안 헤더 누락')
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const dir=process.argv[2],revision=process.env.REVISION
  if(process.argv[3]==='--prepare'){
    writeFileSync(join(dir,'revision.txt'),revision+'\n',{flag:'wx'})
    writeFileSync(join(dir,'_routes.json'),JSON.stringify(routes),{flag:'wx'})
  }
  checkBundle(dir,revision)
  console.log('웹 버전과 정적 파일, 보안 헤더 및 함수 경로 확인 완료')
}
