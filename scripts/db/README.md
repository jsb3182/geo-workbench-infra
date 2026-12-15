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

## 적용과 복구

- 처음 구축할 때 관리자가 서울 DB의 PostGIS 설치 여부를 확인하고 [교통 SQL](../../supabase/traffic.sql)을 적용한다. Java 서비스의 기본 공간 테이블은 백엔드 저장소의 `src/main/resources/db/postgis.sql`에서 관리한다. 이번 코드 분리로 기존 운영 DB를 다시 초기화할 필요는 없다.
- 배포에서는 인증서를 검증한 서울 세션 풀러와 `geo_traffic_sync` 전용 역할을 사용한다. `snapshot`, `attempt`, `budget`은 조회·삽입·갱신, `point`는 조회·삽입·삭제를 허용한다. 네 테이블은 행 수준 보안을 적용하며 `anon`, `authenticated`, `service_role`에는 스키마 사용을 허용하지 않는다.
- 전용 역할 검사와 적재, 재조회는 한 트랜잭션에서 실행한다. 오래된 전송본은 최신 기록을 덮어쓰지 않는다. 같은 시각의 자료가 다르거나 재조회 검사가 실패하면 변경을 되돌리고 직전 게시본을 유지한다.
- [통합 검사](../../.github/workflows/check-postgis.yml)는 별도의 임시 PostGIS에 SQL을 두 번 적용해 재실행, 권한과 충돌 처리를 확인한다. [경계 검사](../../tests/database-boundaries.test.mjs)는 DB 접속 없이 `node --test tests/database-boundaries.test.mjs`로도 실행할 수 있다.
