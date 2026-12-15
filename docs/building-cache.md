# GeoServer에서 통합건물 캐시 만들기

한 지역을 여러 번 검토할 때 [3D 거리 상세](https://geo-workbench-33r.pages.dev/#street)에서 바로 열 수 있는 파일을 만든다. GeoServer의 WFS가 각 건물의 원래 면과 높이를 읽고 [GeoWebCache](https://docs.geoserver.org/stable/en/user/geowebcache/index.html)가 18단계 PNG 타일을 만든다. 파일 생성 후에는 서버를 종료한다. 웹에서 열 때는 파일이 있는 기기에서 Three.js로 그린다.

## 자료와 실행 조건

- [국토교통부 GIS건물통합정보](https://www.data.go.kr/data/15083092/fileData.do)의 [SHP 파일판](https://www.vworld.kr/dtmk/dtmk_ntads_s002.do?svcCde=NA&dsId=18) 등 사용 권한이 있는 원본을 준비한다. [공식 컬럼 정의서](https://www.vworld.kr/contents/국가중점데이터_컬럼정의서_배포용.xlsx)의 A8(용도), A16(높이), A26(지상 층수), A27(지하 층수)을 쓴다. 제공처의 기준일, 출처·변형 표시와 개별 이용조건을 확인한다. [브이월드 서비스 약관](https://www.vworld.kr/v4po_prcint_a001.do)을 고려해 실시간 API 응답은 저장하지 않는다.
- 국내 Windows PC에서 PowerShell 7.3 이상, QGIS 4.2의 GDAL, Node.js 24, Java 17과 GeoServer 3.0 계열 Jetty 설치본을 사용했다. 최신 보안 패치를 적용하고 기존 GeoServer 서비스와 겹치지 않는 포트를 쓴다. 파일과 저장 위치 모두 이 PC의 로컬 드라이브여야 한다.
- 처음에만 저장소 루트에서 `npm ci --prefix scripts --include=dev --ignore-scripts --no-audit --no-fund`로 잠근 버전을 설치한다. 이 과정에는 공간자료가 필요 없다.

## 생성 방법

아래는 PowerShell 예시다. 원본 경로와 중심 경도·위도를 보유한 자료 안의 위치로 바꾼다. SHP 옆의 SHX, DBF, PRJ가 필요하다. 입력 인코딩은 기본 CP949이며 UTF-8 파일에는 `-Encoding UTF-8`을 추가한다.

```powershell
$local = Join-Path (Get-Location) '.geo-workbench'
New-Item -ItemType Directory -Force -Path $local | Out-Null
$shape = Join-Path $local 'buildings.shp'
$scene = Join-Path $local '거리-01.geojson'

.\scripts\prepare-buildings.ps1 -Source 'D:\국내자료\AL_D010.shp' -Output $shape
.\scripts\start-building-server.ps1 -Shape $shape -Lon 126.97838 -Lat 37.5664 -Output $scene -TileCache $local
```

1. 첫 명령은 원본의 좌표계를 읽어 EPSG:4326 평면 도형과 네 속성만 남기고 QIX 공간 색인을 만든다. 지번·식별자·건물명은 제거한다. 원본을 덮어쓰지 않는다. 자료를 갱신할 때는 별도 폴더를 사용한다. 설치 경로가 다르면 `-QgisBin`을 지정한다.
2. 두 번째 명령은 한 구역을 내보낸다. 같은 원본에서 다른 지역을 만들 때는 이 명령만 좌표와 새 파일명으로 반복한다. `-HomeDir`은 GeoServer 설치 경로, `-Port`는 127.0.0.1의 포트로 기본값은 18765다. 사용 중인 포트와 기존 파일은 거부한다.
3. 거리 상세의 **GeoServer 캐시 열기**에서 만들어진 GeoJSON을 고른다. 합성 데모에서는 왼쪽 위 **건물 캐시** 버튼을 쓴다. **건물**을 끄면 미리 그린 타일만 남는다. **평면**은 타일도 끈다. 캐시 장면은 외부 타일과 학구, 카카오 좌표 링크를 사용하지 않는다. 바닥은 평면이다.
4. 같은 장소는 만들어 둔 파일을 다시 연다. 자료가 갱신되지 않으면 GeoServer를 다시 띄울 필요가 없다. 파일에는 위치와 구역 경계에 걸친 타일 전체가 남으므로 외부에 공유하지 않는다.

## 검증과 관리

- 임시 Jetty는 실행마다 새 계정을 만들고 소유 프로세스와 127.0.0.1 주소를 대조한다. 기존 서비스, 기존 데이터 디렉터리, 운영 DB와 설치본의 사용자 계정을 변경하지 않는다. 서버는 종료 시 임시 카탈로그와 함께 정리한다.
- 320m × 320m 구역에서 WFS는 소수점 이하 9자리 경위도를 반환한다. GeoServer의 기본 4자리는 작은 도형을 뭉개므로 별도 카탈로그에서만 조정한다. 허용 한도는 건물 피처 649건, 면 650개, 정점 3만 개, 전체 5MB다. 650건 조회 시 잘린 결과를 쓰지 않는다. 한도를 넘으면 구역 중심을 옮긴다.
- WMTS는 EPSG:900913의 18단계로 요청한다. 모든 타일을 다시 읽어 응답 헤더가 HIT이고 바이트가 같을 때만 파일을 쓴다. 첫 조회에서도 주변 타일을 함께 만드는 메타타일 기능 때문에 일부 타일이 적중할 수 있다. 출력 시간은 타일 HTTP 요청과 응답 읽기에 한정되며 서버 시작, WFS, 웹 렌더링은 별개다.
- [캐시 경로](https://docs.geoserver.org/stable/en/user/geowebcache/config/)는 `-TileCache`로 지정한 기존 폴더 또는 이 저장소의 `build` 아래에 만든다. 원본과 부속 파일 내용, GeoServer 버전, 스타일 버전을 조합해 하위 폴더를 분리한다. 같은 자료의 동시 쓰기는 잠금으로 차단한다. 자료를 바꾸면 다른 캐시가 생긴다. 오래된 캐시는 실행이 끝난 뒤 필요한 파일을 확인하고 해당 `gwc-` 폴더만 정리한다.
- `node --test --test-reporter=dot tests/building-cache.test.mjs`로 형식과 캐시 실패 처리를 확인한다. Windows에서 `.\tests\prepare-buildings.ps1`과 `.\tests\start-building-server.ps1`을 실행하면 합성 건물로 좌표 정밀도, 빈 경계 타일, 재시작 후 적중, 포트와 파일 보호 및 종료를 확인한다. GitHub에는 합성 시험 코드만 보낸다.
