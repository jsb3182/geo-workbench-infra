# geo-workbench 운영 가이드

## 교통 자료 수집과 원격 게시

[국내 수집 도구](scripts/collect-traffic.ps1)는 기존 E 드라이브의 자료와 월별 사용량 기록을 사용한다. 실행 전 Node.js 24와 기존 암호화 설정을 확인한다. 자료가 없으면 중단하고 새 DB를 만들지 않는다.

| 실행 옵션 | 동작 |
| --- | --- |
| `-Mode Collect` | 갱신할 자료만 기관에서 받아 암호화하고 저장본과 대조 |
| `-Mode Verify` | 기관 호출과 외부 전송 없이 DB 무결성, 수집 항목, 시각, 시도 결과와 사용량 대조 |
| `-Mode Publish` | 대조를 통과한 기존 전송본을 다시 수집하지 않고 등록한 뒤 main의 배포 실행 |
| `-Mode Stage` | 동일한 대조 후 운영 비밀값 등록까지만 진행. 별도로 main 배포를 실행하는 경우에만 사용 |
| 생략 | 수집과 검증을 거쳐 원격 게시까지 요청 |

재전송 전용 실행에서도 DB와 전송본이 다르면 등록하지 않는다. 전송 도중 조각 일부만 등록되면 기존 웹은 유지된다. 동일한 완성본으로 등록을 다시 끝낸 후 배포해야 한다. 기관의 수집 시각과 서울 DB 재조회, 웹 게시 시각은 다르다. 웹 배포 예약은 새 기관 데이터의 수집을 보장하지 않는다. 교통 지점은 6시간, 도심 소통은 24시간, 예측 기록은 144시간이 지나면 갱신 지연으로 표시한다.

## 40단계 · 작업실 게시판과 수집본 갱신

- [게시판](https://geo-workbench-33r.pages.dev/#board)은 별도 [비공개 스키마](supabase/board.sql)를 사용한다. 교통 수집 계정은 게시판에 접근하지 않는다. 게시판 운영자는 공지사항을 작성·수정하며 일반 글은 같은 브라우저에서만 수정할 수 있다. 회원 개인정보나 암호는 수집하지 않는다.
- [게시판 설정과 운영](docs/board.md)에서 SQL 적용 순서, 전용 비밀값, 권한과 장애 대처를 설명한다. [게시판 API](functions/board-feed.js)는 등록 사이트에서만 호출하며 URL, 쿠키, 요청 전문을 기록하지 않는다.
- 교통은 [DB 계층](scripts/db/README.md)에서 신규·변경 자료만 반영한다. 수집 후 로컬 파일 교체와 전송 전에 전체 167개 항목을 검증하며, 동일 응답은 마지막 성공 시각만 갱신한다. 배포에서는 전체 자료의 일치 여부를 다시 확인한다. 지도와 챗봇은 수집본을 조건부 조회하고 수집 시각이나 실패 여부가 달라져도 새 응답을 받는다.

## 국내 건물 캐시

[GeoServer와 GeoWebCache로 통합건물 캐시 만들기](docs/building-cache.md)에서 자료 준비와 검증 순서를 확인한다. 3D 장면은 기기에서 열고 국내 원본과 타일은 Git, 해외 배포 서버, 공개 터널에 올리지 않는다.

## 공개판 점검

게시 후 GitHub Actions에서 외부 사용자의 관점으로 대표 URL의 HTML과 robots.txt, sitemap.xml을 읽는다. 검색엔진의 실제 색인 여부는 별도다. Docker Compose는 host-gateway로 지정한 PC의 Ollama 기본 주소에만 HTTP 연결을 명시적으로 허용한다. 이 예외는 일반 웹 프로필에서 기본적으로 꺼져 있다.

## 검색엔진 소유 확인

운영 배포는 GitHub의 production 환경 변수에서 검색엔진이 제공한 공개 HTML 파일의 본문을 읽는다. GOOGLE_SITE_HTML과 NAVER_SITE_HTML에 각각 원본 한 줄을 저장한다. INDEXNOW_KEY는 이 도메인에서만 쓰는 공개 확인 파일의 값이다. 지도 키나 계정 토큰을 이 세 변수에 넣지 않는다.

scripts/search-files.mjs가 파일명을 검사하고 정적 배포 루트에 원본을 쓴다. Cloudflare Pages에서 확장자 있는 주소를 다시 요청하지 않아도 되도록 같은 파일에 연결한다. 배포 후 운영 사이트의 응답과 원본을 비교한다. 소유 확인이 끝난 뒤에도 파일을 유지한다.

[사이트맵](https://geo-workbench-33r.pages.dev/sitemap.xml)은 작업실과 사용법만 포함한다. 주소·좌표·파일명·인증 경로는 수집 요청에서 제외한다. 새 문서나 변경한 문서만 [네이버 IndexNow](https://searchadvisor.naver.com/guide/indexnow-request)에 알린다. 요청 접수와 검색 결과 노출은 별도로 확인한다.

### 공개 문서를 갱신한 뒤

1. 운영 도메인의 게시 버전이 검증한 웹 main과 일치하는지 확인한다. 검색에 알릴 문서는 운영 배포의 공개 문서 검사와 `scripts/notify-search.mjs` 허용 목록에 등록한다.
2. 운영용 `INDEXNOW_KEY`가 환경에 주입된 상태에서 `node scripts/notify-search.mjs`를 실행한다. 확인 파일, 사이트맵, 공개 주소의 응답과 대표 URL을 검사한다. 이 단계에서는 네이버에 전송하지 않는다.
3. 변경한 문서 이름만 지정해 한 번 실행한다. 예를 들어 홈과 두 사용법을 변경했다면 `node scripts/notify-search.mjs --submit home excel-geocoding distance-review`를 사용한다. 확인값이나 운영 설정을 터미널 출력·명령행 인자·Git에 넣지 않는다. 새 버전이 게시될 때마다 자동으로 알리지 않는다.
4. 구글은 루트의 사이트맵과 로봇 규칙을 유지하고 [Search Console](https://search.google.com/search-console/)에서 처리 상태와 URL 색인 여부를 확인한다. 네이버는 [서치어드바이저](https://searchadvisor.naver.com/)에서 수집·색인 현황과 노출·클릭을 확인한다.

## 배포 실패 확인과 재실행

[운영 사이트](https://geo-workbench-33r.pages.dev/)와 [합성 데모](https://jsb3182.github.io/geo-workbench-web/)는 별개로 게시한다. 운영은 [웹과 API 배포](https://github.com/jsb3182/geo-workbench-infra/actions/workflows/deploy-web.yml), 합성 데모는 [웹 저장소의 Pages 작업](https://github.com/jsb3182/geo-workbench-web/actions/workflows/pages.yml)에서 확인한다. 오래된 실패가 보이면 먼저 실패한 실행의 시각과 이후 성공한 실행을 비교한다.

1. 운영 배포의 **웹 의존성 잠금 파일로 설치**, **웹 타입 검사와 공개판 빌드**, **공개판 Chrome 회귀 시험**을 따로 확인한다. 브라우저 시험은 합성 공개판에서 실행한다. 시험이 실패하면 해당 화면을 재현하고 고친 뒤 다시 검증한다.
2. 압축 전과 내려받은 직후에 웹 커밋, 정적 파일 형식, 함수 경로와 필수 보안 헤더를 확인한다. 게시 작업은 성공한 검증 작업에서 받은 파일 ID만 내려받고 해시가 다르면 중단한다. 웹 메인이 바뀌었거나 보관 기간 3일이 지났다면 최신 메인으로 새 실행을 시작한다.
3. 교통 자료 오류는 전송본 인증, 자료 형식, 연결 설정, 서울 DB 저장·재조회, 공개 자료 생성 중 어느 단계에서 중단됐는지 확인한다. 오류 코드만으로 원인을 확정하지 않는다. 인증서 검증이나 DB 권한 검사를 생략하지 않는다. 전송본·키·SQL 인자·접속 문자열은 로그에 출력하지 않는다.
4. 외부 점검이 실패한 경우 이미 게시됐을 수 있다. [운영 버전](https://geo-workbench-33r.pages.dev/revision.txt)이 웹 메인과 일치하는지 확인하고 `node scripts/check-public.mjs`로 공개 접속과 보안 헤더를 다시 검사한다. 일시적인 연결 오류와 일부 서버 오류만 최대 세 번 조회한다. TLS 인증서·접근 거부·정책 오류는 즉시 실패한다. 게시 자체를 반복하기 전에 이 결과를 확인한다.

백엔드·지도·교통 비밀값은 공개 정적 파일에 넣지 않는다. 공식 액션은 [GitHub의 보안 지침](https://docs.github.com/en/actions/reference/security/secure-use)에 따라 전체 커밋 해시로 고정하고 검증용 체크아웃에 Git 인증 정보를 남기지 않는다.

## 배포 경계

[공개 데모](https://geo-workbench-33r.pages.dev/)와 [GitHub Pages 예비 주소](https://jsb3182.github.io/geo-workbench-web/)는 예제 필지를 브라우저에서 처리한다. 운영 주소의 브이월드 2D·3D 지도와 단건 주소·장소명·필지·레이어 검색은 방문자 브라우저가 브이월드로 직접 요청한다. 브이월드와 연속지적도 원본 좌표를 해외 서버, 해외 GPU, 해외 프록시로 전송하지 않는다. [Render 리전](https://render.com/docs/regions)이나 Koyeb에서 국내 처리가 확인되지 않으면 실제 데이터 기능에 연결하지 않는다. [Render 무료 플랜](https://render.com/docs/free)은 15분 동안 요청이 없으면 중지될 수 있다. 무료 플랜에서 상시 가동을 보장하지 않는다.

1. [Supabase 서울 리전](https://supabase.com/docs/guides/platform/regions)에서 ap-northeast-2를 선택하고 백엔드의 `src/main/resources/db/postgis.sql`을 적용한다. 테이블의 공개 REST 접근을 차단하고 서버 전용 DB 계정을 쓴다. DB_URL, DB_USER, DB_PASSWORD, WEB_ORIGIN, VWORLD_KEY는 서버에서만 설정한다.
2. backend의 Dockerfile로 빌드하고 SPRING_PROFILES_ACTIVE=web으로 실행한다. 실제 서비스는 국내에서 API와 추론, 프록시, 로그 저장이 모두 처리되는지 먼저 확인한다. 해외 환경에서는 가상 데이터만 사용하고 실제 키나 DB를 연결하지 않는다. 기존 호스팅 배포 훅과 별도로 [Oracle 서울 무료 후보의 배포 절차·자료 제한·미검증 항목](docs/seoul-deployment.md)을 구분한다. 운영 Java와 훅은 미연결 상태다.
3. [Cloudflare Pages](https://developers.cloudflare.com/pages/get-started/direct-upload/)에 geo-workbench 프로젝트를 준비하고 이 저장소의 GitHub production 환경에 CLOUDFLARE_API_TOKEN과 CLOUDFLARE_ACCOUNT_ID를 비밀값으로 저장한다. 저장소 변수 ENABLE_DEPLOY=true로 게시를 활성화한다. API_COUNTRY=KR 및 API_URL(국내 HTTPS 주소 끝에 /api 포함)을 함께 지정한 경우에만 실서비스를 빌드한다. 설정이 없으면 정적 공개판을 빌드한다. 이때 실제 주소 파일 일괄 처리는 비활성화된다. deploy-web.yml은 수동, repository_dispatch, 설정 변경 시 실행한다. 예약 실행은 변경된 소스가 있으면 검증된 수집본과 함께 게시한다.
4. [keepalive-supabase.yml](.github/workflows/keepalive-supabase.yml)은 3일 간격으로 국내 API의 /health 또는 서울 상태 함수의 응답에서 database를 확인한다. 공급자의 정책에 따른 중지는 별도다.
5. 이 저장소에 v숫자.숫자.숫자 태그를 푸시하면 release-exe.yml이 모듈의 main을 체크아웃하고 Windows 설치 파일을 이 저장소의 Releases에 게시한다. 최초 설치판은 [desktop 릴리스](https://github.com/jsb3182/geo-workbench-desktop/releases)에 있다.

## Cloudflare Pages 게시 절차

- 프로젝트 이름은 geo-workbench이며 기본 주소는 [geo-workbench-33r.pages.dev](https://geo-workbench-33r.pages.dev/)다. 직접 업로드 방식으로 생성했다. 인증이 필요한 자동 배포는 [Cloudflare 공식 안내](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)에 따라 해당 계정의 Cloudflare Pages 편집만 허용한다.
- production 환경에서 main 브랜치만 배포하도록 설정한다. 게시 권한을 사용하는 작업은 별도로 실행한다. 빌드와 공개판 Chrome 테스트는 환경 비밀값 없이 실행한다. 웹 빌드 산출물에 서버 코드를 허용하지 않는다. 지도 설정과 읽기 전용 교통 함수를 별도 단계에서 게시한다.
- [웹과 API 배포](https://github.com/jsb3182/geo-workbench-infra/actions/workflows/deploy-web.yml)에서 수동으로 실행하면 웹의 최신 main을 다시 게시한다. 완료 후 운영 도메인의 revision.txt와 웹 커밋을 대조한다. 게시를 중지하려면 ENABLE_DEPLOY를 false로 변경한다.
- 점검과 게시를 분리한다. 서울 상태 조회용 프로젝트 ID만 설정한 경우에는 별도 업무 API를 사용하지 않는다. 국내 API 설정을 변경하면 워크플로를 수동 실행한다.

## 브이월드 공개 지도

Cloudflare Pages 프로젝트의 Settings → Variables and secrets → Production에 [암호화된 Secret](https://developers.cloudflare.com/pages/functions/bindings/)으로 VWORLD_MAP_KEY를 지정하고 재배포한다. GitHub Secrets나 빌드 환경에 브이월드 키를 넣지 않는다.

- [지도 설정 함수](functions/map-config.js)는 운영 호스트의 같은 출처에서 호출하는 GET /map-config만 처리한다. 응답을 캐시하지 않는다. 키는 방문자의 브라우저에서 보인다. 호출 제한과 도메인 등록은 브이월드에서 관리하고 만료 또는 유출 시 교체한다.
- 타일, 건물, 단건 주소와 클릭 지점은 브이월드와 직접 통신한다. 함수에서 지도 데이터를 중계하지 않는다. 프리뷰와 GitHub Pages에는 공용 키를 제공하지 않는다.
- Node 24에서 `node --test tests/map-config.test.mjs`로 운영 도메인과 거부 조건을 검증한다.

## 서울 PostGIS 점검

서울 프로젝트에 PostGIS를 설치한 후 [HTTP 처리](supabase/functions/api/index.ts)와 [DB 점검](supabase/functions/api/database.ts) 파일을 같은 `api` 함수 폴더에 두고 Supabase의 [Edge Functions 편집기](https://supabase.com/docs/guides/functions/quickstart-dashboard)에 함께 배포한다. 이 함수에만 JWT 인증을 해제한다. 테이블 Data API는 꺼 둔다. 프로젝트의 기본 SUPABASE_DB_URL을 사용하고 TLS 서버 인증서를 검증한다. 별도 인증 기관을 사용하는 환경에 한해 DB_ROOT_CERT에 신뢰할 루트 인증서를 지정한다.

- GitHub 저장소 변수 SEOUL_HEALTH_PROJECT에는 서울 프로젝트 참조 ID만 지정한다. [GitHub Actions](https://github.com/jsb3182/geo-workbench-infra/actions/workflows/keepalive-supabase.yml)에서 수동 실행으로 확인한다. UTC 기준 날짜 차이를 계산해 3일마다 조회하며, 수동 실행은 즉시 조회한다.
- GET /functions/v1/api/health는 [서울 호출 헤더](https://supabase.com/docs/guides/functions/regional-invocation) `x-region: ap-northeast-2`가 지정된 요청으로 확인한다. SQL은 SELECT 1과 PostGIS 설치 여부, geo_features 존재만 검사한다. 행 데이터나 DB 접속 정보를 응답에 포함하지 않는다. 실제 실행 위치가 서울 밖이면 DB에 접속하지 않는다.
- 경로가 다르면 404, GET 외에는 405, 쿼리가 있으면 400, 리전이나 DB 점검에 실패하면 503을 반환한다. 이 함수는 사용자 좌표나 주소를 처리하지 않는다. 웹의 VITE_API_URL 또는 API_URL에 상태 함수의 주소를 지정하지 않는다.
- 국내 Java 서비스의 API_COUNTRY=KR 및 API_URL이 설정되면 해당 서비스의 /api/health를 우선한다. 이 상태 점검은 웹 게시와 별개다.
- Deno 2에서 `deno test --quiet --no-lock --allow-env=DENO_DEPLOYMENT_ID supabase/functions/api/health_test.ts`로 경로, 실행 리전, 오류 처리를 검사한다.

## 로컬 운영

[정적 문서 내장 설정](https://docs.docker.com/reference/compose-file/configs/)을 지원하는 Docker Compose 2.23.1 이상을 사용한다. 허브 아래 백엔드가 있는 상태에서 `docker compose up -d --build`를 실행한다. 기본 구성은 업무 API와 Uptime Kuma만 실행한다. 임시 SQLite는 컨테이너 재생성 시 사라지므로 운영용은 PostgreSQL 변수를 지정한다. http://127.0.0.1:3001 에서 Uptime Kuma 관리자 계정을 설정하고 HTTP 모니터에 `http://backend:8080/api/health`를 추가한다. 이 호출은 DB SELECT 1을 포함한다.

업무 API와 모니터는 기본 네트워크에만 연결한다. 두 서비스의 호스트 포트는 각각 `127.0.0.1:18080`과 `127.0.0.1:3001`이다. 로컬 Ollama와 geocoder-kr은 호스트에서만 관리한다. 업무 API의 호스트 게이트웨이 주소는 각각 `http://host.docker.internal:11434/v1`과 `http://host.docker.internal:4002`다.

### 합성 예제 전용 터널

`tunnel` 프로필은 기본적으로 꺼져 있다. `tunnel-demo`는 내부 네트워크 `demo-only`에서 수림동 가상 필지 3개의 정적 문서만 제공한다. 호스트 포트, 업무 파일, 인증 정보, DB, 지오코더, 모델, 외부 지도 연결이 없다. `cloudflared`만 이 내부망과 별도 외부 연결망 `tunnel-egress`를 함께 사용한다.

1. [Cloudflare의 공개 호스트 경로](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/)는 별도의 합성 예제용 터널에서 `http://tunnel-demo:8080` 하나로 설정한다. Cloudflare Access로 사용자 범위를 먼저 제한한다. 원격 관리 경로는 Compose가 바꾸지 않는다. 이전 업무 API 연결은 제거하고 사설망, 호스트 주소, 관리 도구로 향하는 경로를 추가하지 않는다.
2. 전용 터널의 `TUNNEL_TOKEN`을 실행 환경에만 제공하고 `docker compose --profile tunnel up -d cloudflared`로 시작한다. 의존하는 합성 예제만 함께 시작한다. 토큰과 환경 설정은 저장소에 올리지 않는다.
3. 운영 중인 업무 API와 모니터를 유지하려면 `docker compose --profile tunnel stop cloudflared tunnel-demo`로 두 서비스만 중지한다.

컨테이너를 시작하지 않고 구성을 검사하려면 `docker compose --profile tunnel config --quiet`를 실행한다. `node --test tests/map-config.test.mjs tests/tunnel.test.mjs`는 모의 설정으로 지도 키 전달 조건, 기본 서비스, 터널망 분리와 정적 문서 범위를 확인한다.

## 적재와 알림

- PostgreSQL의 PGHOST, PGUSER, PGDATABASE, PGPORT, PGREGION=ap-northeast-2, 신뢰할 수 있는 PGSSLROOTCERT와 pgpass를 설정한다. 서울 리전임을 콘솔에서 대조한다. `./scripts/sync_gpkg.ps1 -File D:\gis\sample.gpkg -Layer result -WhatIf`로 대상을 확인한 뒤 실행한다. 기존 geo_features 테이블에 도형을 추가한다. 같은 자료를 반복 실행하면 중복된다. 원본을 바꾸지 않는다.
- 공개가 허용된 합성 PMTiles만 `npx wrangler r2 object put 버킷명/demo.pmtiles --file ./demo.pmtiles --remote`로 게시한다. 허용 출처만 CORS에서 GET과 Range 요청을 허용한다. 제한 좌표 원본은 R2에 두지 않는다.
- Sentry의 서버와 브라우저 프로젝트를 분리한다. SENTRY_DSN 및 VITE_SENTRY_DSN은 각 환경에 설정하고 새 오류 발생 시 담당자 알림을 연결한다. 주소, 요청 본문, 좌표, 인증키, 세션 재생을 수집하지 않는다.
- Renovate 앱에 6개 저장소 권한을 부여하면 각 renovate.json 설정으로 PR을 검토할 수 있다.

## 공개 도로망과 교통 조회

공개판은 사용자 PC와 독립적으로 작동한다. GitHub Actions가 [Geofabrik 한국 자료](https://download.geofabrik.de/asia/south-korea.html)를 받아 [도로망 생성기](scripts/roads.py)에서 자동차가 다닐 수 있는 도로를 선별한다. 이 입력에는 개인 파일, 브이월드 원본, KTDB 신청 자료가 없다. 생성된 그래프는 빌드 결과로만 전송한다.

- 도로 자료는 © OpenStreetMap contributors, [ODbL 1.0](https://www.openstreetmap.org/copyright)이다. [그래프 메타데이터](https://geo-workbench-33r.pages.dev/roads/index.json)의 parts 수만큼 같은 폴더에서 0.bin부터 순서대로 받아 이어 붙이고 SHA-256을 확인한 뒤 gzip을 해제한다.
- 리틀엔디언 부호 없는 32비트 정수 배열 순서는 노드 수 N, 링크 수 M, 경도 N, 위도 N, 인접 배열 시작 위치 N+1, 도착 노드 번호 M, 거리 M이다. 경위도는 10만으로 나누고 거리는 10으로 나누면 미터다. 방향별 길이와 명시적 접근 제한을 처리한다. 회전 금지와 실시간 통제는 포함하지 않는다.

## 국내 교통정보 수집과 공개 배포

국가교통정보센터의 공개 응답은 국내 수집 환경에서 정리한다. 공개 사이트는 마지막으로 게시된 결과를 읽으며 방문할 때 ITS에 요청하지 않는다. 수집 환경이 꺼져 있어도 기존 자료를 볼 수 있다.

1. 국내 Windows PC에서 Node.js 24, PowerShell 7.3 이상, GitHub CLI와 이 프로젝트의 기존 암호화된 ITS 설정을 사용한다. [수집 스크립트](scripts/collect-traffic.ps1)를 실행하면 [수집기](scripts/collect-its.mjs)가 필요한 항목만 남기고 E 드라이브 데이터 저장소의 traffic.sqlite에 기록한다. 검수 파일, 개인 좌표, 주소 검색 및 모델 자료는 사용하지 않는다.
2. [수집 작업](scripts/traffic-db.mjs)은 한국 시각 6시간 구간별로 돌발·주의운전·CCTV 메타데이터를 수집 대상으로 삼는다. 도심 24곳은 하루 한 번, 본선과 우회 예측 140구간은 6일 구간마다 한 번이다. 실행 간격에 따라 실제 시각은 달라진다. 영상은 저장하지 않는다.
3. traffic_snapshot은 항목별 최종 정상 결과와 수집 시각을 보관한다. 오류는 이전 값을 유지하고 비어 있는 정상 응답과 구분한다. traffic_attempt는 중복 실행을 억제하며 traffic_budget은 한국 시각 기준 월별 서비스당 최대 900건을 예약한다. 같은 키로 다른 곳에서 사용한 양은 별도다. DB를 새로 만들면 누계가 초기화되므로 원본 DB를 유지한다.
4. [전송기](scripts/send-traffic.mjs)는 공개 필드와 수집 상태를 압축하고 임의 salt와 전용 HKDF 문맥으로 발급 키에서 파생한 키로 AES-256-GCM 인증 암호화한다. GitHub production 환경에서 ITS_PARTS와 ITS_DATA_00부터의 조각을 사용한다. 기존 ITS_API_KEY와 동일한 설정이 필요하다. 조각 쓰기가 끝나면 main의 deploy-web.yml을 실행한다. 원본 응답, API 키 및 SQLite 파일을 Git에 올리지 않는다.
5. [배포 작업](scripts/receive-traffic.mjs)은 전송본 인증 후 167개 항목을 검증한다. 서울 PostGIS에 저장하고 다시 읽은 내용으로 권역별 JSON을 만들어 Pages에 배포한다. [읽기 전용 함수](scripts/read-traffic.mjs)는 등록 도메인과 요청 코드를 확인한다. /traffic-data/* 직접 접근을 차단한다. 자료 파일 배포에 실패하면 기존 공개본을 유지한다. 수집본을 다시 읽어도 ITS를 호출하지 않는다.
6. 공식 구간 메뉴는 scripts/section_labels.py 출력으로 production 환경 변수 ITS_SECTION_LABELS를 갱신한다. 원본 엑셀은 저장하지 않는다. 예측 기록은 수집 시점에 예고된 속도이며 주행 소요 시간으로 사용하지 않는다.

GitHub 실행기의 ITS 직접 연결은 2026-12-13에 세 운영체제에서 시간 초과가 발생했다. check-traffic.yml로 인증 없이 연결만 재점검할 수 있다. 배포 예약은 기존 자료의 재게시만 수행한다. 별도 국내 수집 실행이 있어야 자료가 갱신된다.

## 서울 Supabase 교통 DB 전환

[DB 구성과 권한](scripts/db/README.md)에서 스키마, 관리 도구, 검증 순서와 각 계층의 접근 범위를 확인한다.

전국 단위로 요청하는 돌발·주의운전·CCTV의 범위는 경도 124~132도, 위도 33~39도다. 응답에 없는 지점을 채우지 않는다. 소통은 전국 17개 시도에 걸친 도심 24곳에서 각각 중심 ±0.02도 안의 건수와 최대 8개 표본만 보관한다. 교통예측은 공식 140개 구간으로 한정하고 값이 없으면 null을 유지한다. 도심 및 구간에는 인위적인 점을 만들지 않는다.

### 최초 연결

1. 서울 프로젝트의 [SQL Editor](https://supabase.com/dashboard)에서 관리자가 [교통 스키마](supabase/traffic.sql)를 적용한다. 기존 PostGIS를 이용한다. 운영자 역할을 배포에 넣지 않는다. 전용 역할은 처음에 로그인이 꺼져 있다. 별도 보안 세션에서 전용 역할 geo_traffic_sync만 로그인할 수 있도록 설정하고, 안전하게 생성한 임의 비밀번호를 부여한다. 관리자 암호, 비밀번호를 넣은 쿼리 및 접속 URI를 기록하거나 공유하지 않는다.
2. [Connect의 Session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres)에서 서울 호스트만 확인한다. GitHub production 환경에서 TRAFFIC_POOL_HOST 변수에는 호스트 이름만, TRAFFIC_DB_PASSWORD 비밀값에는 24자 이상의 전용 암호만 설정한다. 사용자 이름은 기존 SEOUL_HEALTH_PROJECT를 이용해 조립한다. [Supabase 공식 루트 인증서](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt)의 PEM 본문은 TRAFFIC_DB_CA 변수에 등록한다. 5432 포트, 서울 도메인과 서버 인증서 검증을 강제한다. 인증서 교체 시 [공식 안내](https://supabase.com/docs/guides/platform/ssl-enforcement)를 확인하고 TLS 검증을 통과한 뒤 변수만 갱신한다. JWT 예외와 Data API 설정은 변경하지 않는다.
3. main의 deploy-web.yml을 수동 실행한다. DB 연결 정보가 모두 빠진 경우도 게시를 차단한다. 관리자 권한, 역할 상속, 익명 또는 일반 사용자의 스키마 접근이 감지되면 적재 전 중단한다. 필드·좌표·건수 검증에 실패하면 트랜잭션을 취소한다.
4. 실행 기록에서 전송본 SHA-256과 서울 PostGIS 재조회 완료 문구, SQL의 건수를 대조한다. 같은 자료를 다시 실행하면 변경 건수가 0이어야 한다. Pages에는 공개용 JSON만 올린다. 전용 비밀번호와 관리자 권한은 Pages에 전달하지 않는다.

```sql
select (select count(*) from traffic_private.snapshot) as snapshots,
       (select count(*) from traffic_private.attempt) as attempts,
       (select count(*) from traffic_private.budget) as budgets,
       (select count(*) from traffic_private.point) as points;
select layer, count(*) from traffic_private.point group by layer;
select has_schema_privilege('anon','traffic_private','usage') as anon_access,
       has_schema_privilege('authenticated','traffic_private','usage') as user_access;
```

### 운영 지도와 수집 지연 구분

- [운영 주소 검사](scripts/check-live-traffic.mjs)는 저장소 루트에서 `node scripts/check-live-traffic.mjs`로 실행한다. 비밀값 없이 세 레이어의 변경 시각, 돌발 본문·캐시 재검증, 주의운전과 CCTV의 142번 타일, 서울 도심·부산·제주 소통과 1번 예측 구간을 확인한다. 한 차례에 지도 서버로 GET 9회를 보낸다. ITS를 호출하거나 운영 DB에 쓰지 않는다.
- [서울 DB 검사](scripts/check-seoul.mjs)는 기존 GitHub 운영 환경에서 잘못된 인증값의 거절을 먼저 확인한다. 이후 공개 사이트와 동일한 표본과 규칙으로 지도 응답을 확인한다. 타일·권역·시각 불일치, 예상 밖 필드, 잘못된 캐시 정책이나 응답 형식은 실패다. 정상 응답의 0건은 허용한다.
- 이전 자료 표시가 있거나 서울 수집 주기가 지났으면 해당 표본을 GitHub 경고로 남긴다. 돌발은 1시간, 주의운전·CCTV는 6시간, 소통은 24시간, 예측은 144시간이다. 상태와 수집 시각이 일치하는 이전 자료도 화면에 제공할 수 있다. 검사 성공은 새 자료가 수집됐음을 보장하지 않는다. [서울 예약 이력과 전체 수집본 대조](https://github.com/jsb3182/gis_search_retry_2/blob/main/docs/seoul-traffic.md)에서 실제 수집 여부를 확인한다.

### 검증 및 장애 대응

- 2026-12-13 원본 기준으로 스냅샷 167개, 시도 167개, 사용량 5개, 공간점 11,395개다. 두 접근 결과 모두 false여야 한다. 수집 시각에 따라 분포와 점 수가 달라진다.
- [배치](scripts/traffic-postgres.mjs)는 단일 트랜잭션에서 동시 실행을 직렬화한다. 새로 수집한 항목만 갱신하고 변경된 위치 레이어만 다시 구성한다. GiST 공간 인덱스와 EPSG:4326을 사용한다. 소통·예측·사용량 및 좌표를 재검증한 후 커밋한다. 공개 읽기 요청은 DB 연결을 사용하지 않는다.
- 스키마나 권한이 잘못되면 직전 게시본을 유지하고 원인을 수정한 뒤 같은 전송본으로 재시도한다. 원본 SQLite는 수집 한도 관리와 복구에 필요하므로 유지한다. 테스트 때는 [독립된 PostGIS 워크플로](.github/workflows/check-postgis.yml)를 사용한다. 운영 DB에서는 시험 데이터를 생성하지 않는다.
