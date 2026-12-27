# 게시판 운영 안내

## DB 분리와 설치

게시판은 서울 Supabase 프로젝트에서 교통과 다른 비공개 스키마를 사용한다. 별도 유료 인스턴스나 회원 테이블은 필요 없다. 교통 DB의 사용자, 암호, 테이블과 권한은 사용하지 않는다.

1. 프로젝트 관리자 권한으로 [전용 SQL](../supabase/board.sql)을 적용한다. 테이블과 시퀀스를 직접 노출하지 않는다. [공개 API 키](https://supabase.com/docs/guides/getting-started/api-keys)로 실행 가능한 유일한 게시판 함수는 `board_api.gw_board`다. [함수 실행 권한](https://supabase.com/docs/guides/database/functions)을 제한하고 서버 인증값이 없거나 맞지 않으면 호출을 거부한다.
2. 새 무작위 32바이트를 소문자 16진수 64자로 만들고 이 문자열의 UTF-8 SHA-256 해시만 `board_private.config`의 `id=true` 행에 등록한다. 새로 발급할 때만 교체한다. 관리자 키와 비밀번호를 사용하지 않는다.
3. [초기 안내](../supabase/board-notices.sql)를 적용한다. 공지가 이미 있으면 수정하거나 추가하지 않는다.
4. GitHub 인프라 저장소의 production 환경에서 `BOARD_GATE`에는 2번의 원문을, `BOARD_PUBLISHABLE`에는 동일한 프로젝트의 sb_publishable_ 형식 키를 등록한다. [설정 스크립트](../scripts/configure-board.mjs)는 배포 시 [Cloudflare Pages의 운영 비밀값](https://developers.cloudflare.com/pages/functions/bindings/#secrets)으로 두 값만 전달한다. 프런트 빌드에서는 사용하지 않는다. 둘 다 없으면 이전 설정을 유지하며 하나만 있거나 등록에 실패하면 배포를 중단한다.
5. 게시판을 열어 DB의 공지가 표시되는지 확인한다. 순수 정적 예제, 미설정 또는 읽기 장애 시에는 안내 공지만 제공하고 작성은 비활성화한다. 업무용 자료나 인증 정보는 예시로도 게시하지 않는다.

## Data API 공개 범위

이 프로젝트는 [Data API의 전용 스키마](https://supabase.com/docs/guides/api/using-custom-schemas)로 `board_api`만 지정한다. 이 스키마에는 테이블이 없다. 게시판·교통 조회와 [개인 점검 이력](inspection.md)은 함수별 권한을 분리한다. 게시판 함수는 기존 익명 역할과 서버 게이트를 사용한다. 점검 함수에는 인증된 세션과 서버 게이트가 모두 필요하다. `board_private`, 교통 스키마와 `public`은 공개 목록에 넣지 않는다. 다른 API가 이미 연결된 프로젝트의 목록을 덮어쓰지 않는다.

- Data API를 끈 프로젝트에서는 [스키마 캐시 오류](https://supabase.com/kb/troubleshooting/schema-pg_pgrst_no_exposed_schemas-does-not-exist)가 발생할 수 있다. 먼저 SQL로 전용 스키마와 권한을 점검한다. 활성화 전에 [PostgREST의 허용 스키마](https://supabase.com/kb/troubleshooting/pgrst106-the-schema-must-be-one-of-the-following-error-when-querying-an-exposed-schema)를 `board_api`로 제한한 뒤 설정을 다시 불러온다.
- 관리자 설정은 `board.sql`에서 자동으로 변경하지 않는다. 역할에 설정한 스키마 목록은 대시보드보다 우선한다. 대시보드로 관리를 넘길 때는 공개 목록이 전용 스키마 하나인지 확인하고 역할의 재정의를 해제한 뒤 다시 검증한다.

## 배포 전후 점검

운영 설정을 바꾸기 전에 배포할 함수로 서울 DB의 공개 목록을 읽는다. 배포 후에는 실제 도메인에서 같은 검사를 실행한다. Pages 함수는 [Workers 호환 날짜](https://developers.cloudflare.com/changelog/post/2026-11-28-fetch-redirect-error/)에 관계없이 RPC 리디렉션을 따라가지 않도록 `manual`을 사용하고 3xx를 거부한다.

Node 24에서 `node scripts/check-board.mjs`를 실행한다. DB가 연결되지 않은 경우에도 안내 응답은 200일 수 있다. 이 검사는 새 방문자로 DB 목록을 읽고, 관리자·작성자 권한이 없으며 보안 쿠키와 비공개 캐시 정책이 적용되는지 확인한다. 내용과 쿠키는 기록하지 않는다. 실제 작성·수정은 별도 검증한다.

## 작성자와 운영자

- 같은 출처의 요청만 받는다. 첫 조회가 성공하면 브라우저에 무작위 256비트 작성자 쿠키를 발급한다. 보안 연결, 스크립트 접근 금지, 동일 사이트 전용, 호스트 전용이며 유효 기간은 1년이다. DB에는 해시만 전달한다. 기기를 바꾸거나 쿠키가 만료되면 본인 글 수정 권한을 복구할 수 없다. 공용 기기에서 작성하면 다음 사용자가 수정할 수 있다.
- 운영자 기기 등록은 DB 관리자가 직접 확인한 기기에만 한다. 해당 기기에서 작성한 본인 글을 관리자와 작성자가 별도로 대조한 후 그 행의 owner_hash를 board_private.admins에 등록한다. 제목이나 공개 글 번호만으로 다른 사용자를 운영자로 승인하지 않는다. 관리자 목록에서 제외하면 공지 작성·수정 권한이 사라진다.
- 일반 글은 같은 작성자만 수정한다. 다른 작성자와 운영자가 대신 고칠 수 없다. 관리자는 부적절한 게시물의 hidden을 true로 바꾸거나 board_private.blocked에 작성자 해시를 등록할 수 있다. 다시 공개하려면 해당 행의 hidden을 false로 바꾼다. 개인정보 신고는 공개 게시글에 원문을 재게시하지 않는다.
- 최대 공지 5건과 일반 45건을 등록순으로 표시한다. 제목 100자·본문 2,000자 제한이 있다. 작성자당 한 시간 5개, 같은 내용은 24시간 중복 제한, 일반 글은 전체 분당 20개까지 등록한다. 동시에 저장하면 먼저 수정한 버전만 반영한다.
- GitHub 통합 검사는 별도 임시 DB에서 실행한다. 테스트를 위해 운영 게시물을 만들지 않는다. 게시판 설정을 복구할 때는 서버 인증값과 DB 해시가 일치하는지 확인한다. 오류 메시지와 CI 기록에 입력 내용·키·쿠키를 남기지 않는다.
