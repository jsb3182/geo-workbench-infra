# 교통 DB 구성과 권한

## 각 저장소의 역할

| 사용처 | 스키마와 연결 | 처리 범위 |
| --- | --- | --- |
| 국내 수집 PC | [SQLite 스키마](sqlite.sql)와 [로컬 저장소](sqlite.mjs) | 수집 시각과 월 호출량 예약, 마지막 성공본과 전송 자료 보관 |
| 서울 Supabase | [교통 스키마와 권한](../../supabase/traffic.sql), [전용 연결과 역할 검사](access.mjs), [적재와 재조회](postgis.mjs) | PostGIS의 비공개 `traffic_private`에 스냅샷, 시도 내역, 사용량, 공간점 저장 |
| 서울 상태 점검 | [상태 확인용 DB 모듈](../../supabase/functions/api/database.ts) | PostGIS 설치와 `public.geo_features` 존재 여부 검사. [HTTP 함수](../../supabase/functions/api/index.ts)는 정상 여부만 응답 |
| 웹과 Pages | [공개 파일 생성](../traffic-files.mjs)과 [조회](../read-traffic.mjs) | 검증된 JSON만 사용. DB 로그인 정보 없이 동작 |

기존 [수집기](../traffic-db.mjs), [전송 도구](../transfer.mjs), [PostGIS 호출부](../traffic-postgres.mjs)는 같은 경로와 내보내기 이름을 유지한다.
[운영 수신기](../receive-traffic.mjs)는 [암호화 전송본](../traffic-packet.mjs)을 인증하고 [자료 형식](../traffic-model.mjs)을 검사한다. 이 단계에서는 SQLite를 열거나 ITS를 호출하지 않는다.

## 40단계 증분 수집과 갱신

- 국내 수집기는 한국 시간 기준으로 돌발·주의운전·CCTV는 6시간, 소통 24곳은 하루, 예측 140개 구간은 6일 단위로 확인한다. 같은 구간에 성공본이 있으면 다시 호출하지 않는다. 이력만 없으면 기존 성공 시각으로 복구하고, 성공 이력만 남으면 해당 항목만 다시 요청한다.
- 수집 전 사용량을 예약한다. 실패했거나 수집 중인 항목은 다음 6시간 구간까지 다시 요청하지 않는다. 한 달에 서비스별 900회까지 예약하며 CCTV는 한 번에 두 건을 차감한다. 제공처의 변경 여부는 해당 구간의 응답을 받아 확인한다.
- 수집과 복원 시 본문이 같으면 마지막 성공 시각만 바꾼다. 실패하면 마지막 성공본과 시각을 보존하고 공개 파일에 `previous: true`를 남긴다. 정상적으로 받은 빈 돌발 목록은 이전 돌발을 지운다.
- 전송본 검사는 167개 전체 항목을 대상으로 한다. PostGIS에서 먼저 저장 시각을 대조한 뒤 누락됐거나 더 최근에 확인한 항목만 본문을 비교한다. 배포 로그의 ‘변경’은 신규·내용 변경 건수다. 확인 시각만 바뀐 건은 제외한다.
- 공간점은 레이어와 항목 ID별로 대조한다. 좌표가 같으면 기존 점을 유지하고 새 점과 누락된 점을 삽입한다. 사라진 점은 삭제하고 이동한 점은 교체한다. 동일 시각 자료의 충돌이나 좌표 불일치는 게시를 차단한다.
- 별도 DB 변경은 필요 없다. 기존 [수집 검사](../../tests/traffic-db.test.mjs)와 [통합 검사](../../tests/traffic-postgres.test.mjs)에서 누락 복구, 중복 쓰기 방지, 좌표 변경·삭제 및 재전송을 확인한다.

수집한 돌발·주의운전·CCTV 지점은 속성, 이름, 좌표 순서로 기존 지점과 맞춰 공급자의 응답 순서가 달라져도 좌표를 불필요하게 교체하지 않는다. 지점 번호는 현재 수집본의 순번이며 영구 식별자가 아니다. 복구할 때는 원래 번호를 그대로 쓴다.

## 적용과 복구

- 처음 구축할 때 관리자가 서울 DB의 PostGIS 설치 여부를 확인하고 [교통 SQL](../../supabase/traffic.sql)을 적용한다. Java 서비스의 기본 공간 테이블은 백엔드 저장소의 `src/main/resources/db/postgis.sql`에서 관리한다. 이번 코드 분리로 기존 운영 DB를 다시 초기화할 필요는 없다.
- 배포에서는 인증서를 검증한 서울 세션 풀러와 `geo_traffic_sync` 전용 역할을 사용한다. `snapshot`, `attempt`, `budget`은 조회·삽입·갱신, `point`는 조회·삽입·삭제를 허용한다. 네 테이블은 행 수준 보안을 적용하며 `anon`, `authenticated`, `service_role`에는 스키마 사용을 허용하지 않는다.
- 전용 역할 검사와 적재, 재조회는 한 트랜잭션에서 실행한다. 오래된 전송본은 최신 기록을 덮어쓰지 않는다. 같은 시각의 자료가 다르거나 재조회 검사가 실패하면 변경을 되돌리고 직전 게시본을 유지한다.
- [통합 검사](../../.github/workflows/check-postgis.yml)는 별도의 임시 PostGIS에 SQL을 두 번 적용해 재실행, 권한과 충돌 처리를 확인한다. [경계 검사](../../tests/database-boundaries.test.mjs)는 DB 접속 없이 `node --test tests/database-boundaries.test.mjs`로도 실행할 수 있다.
