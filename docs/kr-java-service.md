# 국내 Java 서버 배포 전 점검

2026-12-22 기준. [운영 웹](https://geo-workbench-33r.pages.dev/)의 배포 버전은 웹 main `5072f7c`였다. 서울 DB의 상태 함수와 운영 게시판은 응답했다. PC와 모바일 크기로 좌표 변환을 실행했을 때 결과는 브라우저에서 계산됐고 Java API 요청은 없었다. 당시 국내 API 주소, 리전 변수와 운영 배포 훅은 미등록 상태였다.

## 호스팅 조건

| 서비스 | 확인한 조건 |
|---|---|
| [Render](https://render.com/docs/regions) · [Koyeb](https://www.koyeb.com/docs/reference/instances) | Render의 배포 리전 목록과 Koyeb 무료 인스턴스의 허용 지역에 한국이 없다. |
| [Cloudtype](https://www.cloudtype.io/pricing) | 무료 이용에 카드 등록이 필요하다. 하루 한 번 자동 정지되고 임시 저장소가 초기화된다. |
| [네이버클라우드 Micro](https://www.ncloud.com/main/creditEvent?tab=2) | 결제 정보 등록과 기간 제한이 있다. 무료 1년 후 반납하지 않으면 자동 유료 전환된다. |
| [Oracle Cloud 리전](https://docs.oracle.com/en-us/iaas/Content/General/Concepts/regions.htm) · [상시 무료](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | [서울 상시 무료 후보만 예외로 승인됐고 실데이터 연결은 보류했다](seoul-deployment.md). 서울 홈 리전이어야 하며 무료 용량 부족 또는 유휴 자원 회수로 실행이 중단될 수 있다. [가입 관련 FAQ](https://www.oracle.com/kr/cloud/free/faq/)에 본인 확인용 카드 조건이 있다. |

[현재 공개 패키지](https://github.com/jsb3182/geo-workbench-backend/pkgs/container/geo-workbench-backend)의 서버 `4e1a425`는 linux/amd64다. 전체 커밋으로 태그를 선택한다. ARM 전용 호스트에서는 별도 ARM 이미지 빌드와 동등한 시험이 필요하다. 무료 등급, CPU 종류, 국내 처리 위치와 실제 로그·프록시 경로는 호스팅 계정에서 별도로 확인한다.

## 연결과 확인 순서

1. 국내 실행 위치와 HTTPS 엔드포인트를 확정한다. 운영 승인 전에는 실주소·좌표·키를 전송하지 않는다. Java는 `SPRING_PROFILES_ACTIVE=web`, `WEB_ORIGIN=https://geo-workbench-33r.pages.dev`로 구동한다. PostgreSQL 접속은 TLS 서버 인증서 검증과 최소 권한을 적용한다. 교통 배치, 게시판, DB 관리자 계정을 재사용하지 않는다.
2. 서울 VM의 인증 수신기는 [별도 검토 기록](seoul-deployment.md)을 따른다. 그 밖의 기존 호스팅 배포 훅은 사업자의 배포 전용 HTTPS 주소다. 상태 조회 주소와 서로 다르다. 해당 서비스가 기존의 본문 없는 POST 훅을 지원할 때만 GitHub production 비밀값 `BACKEND_DEPLOY_HOOK`으로 연결한다. 임의의 서비스 URL을 훅에 넣지 않는다. 수동·푸시 실행에서는 훅이 호출되며 예약 실행은 훅을 호출하지 않는다. 배포 관리 화면에서 실제로 구동 중인 이미지와 커밋도 대조한다.
3. 웹 빌드 변수 `API_COUNTRY=KR`, `API_URL=https://국내호스트/api`는 저장소 수준에서 사용한다. 공개 웹의 [connect-src](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/connect-src) 변경은 승인된 HTTPS 출처 한 곳으로 제한한다. 호스트 이름이나 KR 변수만으로 국내 처리 여부가 증명되지는 않는다.
4. 실제 배포 후 위 변수 두 개가 유효한 환경에서 `node scripts/check-java-service.mjs`를 실행한다. 운영 페이지의 공개 보안 정책, Java 상태와 운영 도메인의 좌표 변환 사전요청을 확인한다. 이 검사는 HEAD·GET·OPTIONS만 사용한다. 운영 훅, 인증 정보, 사용자 데이터는 사용하지 않는다. 배포 중에는 `database=true`, `profile=web`, `sidecar=false`와 메인 이미지의 전체 커밋을 대조하고, 게시 전에 합성 좌표 변환도 검사한다.
5. 별도 새 브라우저에서 로컬 연결을 차단한다. 합성 좌표만 사용하여 실제 `/api/convert` 요청의 목적지와 HTTP 응답, 화면의 수치가 일치하는지 확인한다. 공개판은 자체 변환으로도 같은 수준의 숫자가 나올 수 있다. 이 검사를 통과하기 전에는 Java 운영 전환이 완료됐다고 표시하지 않는다.

## 사전 시험

- `node --test tests/java-service.test.mjs tests/check-public.test.mjs tests/check-board.test.mjs tests/web-bundle.test.mjs`로 신규 검사와 웹·게시판 관련 15건을 확인했다.
- 별도 로컬 PostgreSQL 17·PostGIS와 제한된 임시 역할, Java 웹 프로필, 실제 서비스 모드 Vue 빌드로 1440px와 390px에서 검증했다. 좌표 변환은 EPSG:4326의 합성 기준점 (127, 38)을 EPSG:5186의 (200000.000, 600000.004)로 표시했다. 기준점과 차이는 1cm 이내였다. 사전요청은 운영 출처에 200, 다른 출처에 403이었다. 합성 스냅과 권한 분리, 잘못된 입력 400, 21번째 일일 제한 429도 확인했다.
- 임시 DB와 시험 서버는 종료했다. 현장 자료나 운영 DB에 시험 레코드를 쓰지 않았다. 이 시험은 국내 클라우드 자원 할당, 배포 훅 호출, 외부의 실제 Java 경로와 처리량을 검증하지 않는다.
