# 서울 Java 배포 조건과 보류 범위

2026-12-22에 Oracle Cloud 서울 상시 무료 자원을 예외 후보로 검토했다. [리전 목록](https://docs.oracle.com/en-us/iaas/Content/General/Concepts/regions.htm)과 [무료 자원 조건](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)을 확인했다. 클라우드 자원 할당, 로그인, 결제, 네트워크 변경, 운영 DB 계정 발급과 훅 연결은 하지 않았다.

## 배포를 보류한 이유

- 서울이 홈 리전인 계정의 무료 표시, 잔여 VM 수와 부트·블록 볼륨 합산 여유를 확인해야 한다. VM.Standard.E2.1.Micro는 AMD 1 GB라 기존 amd64 이미지와 명령어 집합이 맞는다. 실제 메모리·처리량은 확인 전이다. 무료 여유가 없으면 다른 리전, 유료 전환이나 체험 크레딧을 사용하지 않는다. 유휴 회수와 용량 부족이 가능하다.
- [브이월드 이용약관](https://www.vworld.kr/v4po_prcint_a001.do)과 [저작권정책](https://www.vworld.kr/v4po_prcint_a006.do)에 따라 API 응답의 무단 저장·제공, 3D 자료의 무단 복제·유출을 피하고 다운로드별 별도 조건을 지킨다. [공간정보관리법 제16조](https://www.law.go.kr/lsLawLinkInfo.do?chrClsCd=010202&lsJoLnkSeq=900116712) 및 [제21조](https://www.law.go.kr/lsLawLinkInfo.do?chrClsCd=010202&lsJoLnkSeq=900116687)의 대상 여부·예외·허가를 자료별로 확인한다. 모든 좌표에 같은 제한이 적용된다고 단정하지 않는다.
- [Oracle 개인정보 처리 정책](https://www.oracle.com/legal/privacy/services-privacy-policy.html) I.7, II.3에는 해외 처리 가능성이 있다. 개별 계약과 실제 운영자 접근, 지원·로그·백업의 범위를 대조한다. 개인정보를 처리한다면 [위탁 요건](https://www.law.go.kr/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1034265383) 및 [국외 조회·처리위탁·보관 근거](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1029334743)를 확인한다. [개인위치정보 동의와 예외](https://www.law.go.kr/lsLinkCommonInfo.do?lsJoLnkSeq=1029559495)도 구분한다. 리전 값만으로 적법성을 판단할 수 없다.
- 웹의 서버 모드를 활성화하면 주소·역조회 좌표·지번·도형·파일·개인 키가 요청에 따라 서버에 전달될 수 있다. 공개판은 기존 방식으로 둔다. 브이월드 조회는 브라우저에서 기관으로 직접 요청할 수 있고 게시판·기존 호스팅은 별도다. 홈페이지 전체의 개인정보 처리 적합성을 보증하는 검사는 아니다.

## 준비한 코드와 운영 전 확인

1. [백엔드 이미지 검증 결과](https://github.com/jsb3182/geo-workbench-backend/actions/runs/51045844879)와 전체 SHA를 대조한다. 빌드된 이미지에서 실내·지적·주소 원본이나 학습 가중치를 읽지 않는다. 새 이미지에서도 전용 DB, 웹 프로필, 허용 출처, 좌표 변환과 버전을 확인한다.
2. [배포 수신기](../scripts/seoul_hook.py)는 승인된 서울 Linux VM의 일반 계정에서만 실행하도록 설계했다. Python, 루트리스 [Podman](https://docs.podman.io/en/latest/markdown/podman-run.1.html), TLS 프록시, 인증서와 방화벽은 별도 확인 대상이다. 호스트에서 18080과 18081은 루프백 전용이다. TLS 프록시는 승인된 API와 POST /ops/release만 전달하고 요청 인증·본문·주소를 기록하지 않도록 검토한다. 외부에서는 전용 호스트 HTTPS만 허용한다. 수신기 및 기동 서비스의 재부팅 복구, 프록시에서의 요청 한도·시간 제한과 실제 부하는 미검증이다.
3. 승인 후 구성할 사용자 전용 파일은 ~/.config/geo-workbench/ 아래 hook-token과 web.env다. 소유자 외 읽기를 막고 링크를 두지 않는다. 웹에는 최소 권한의 별도 DB 역할과 인증서 검증 연결만 쓴다. 운영자·게시판·교통 계정 및 원본 자료는 공유하지 않는다. 훅에는 DB나 지도 키가 필요 없다.
4. 서울 설정은 JAVA_REGION=ap-seoul-1, API_COUNTRY=KR, API_URL은 한 곳의 승인된 HTTPS 출처 뒤에 /api를 붙인 값이다. 웹 연결 정책에도 그 출처만 명시해야 한다. production의 BACKEND_DEPLOY_HOOK은 같은 출처의 /ops/release와 # 뒤의 인증값을 한 비밀값으로 묶는다. 수신 토큰은 별도 승인이 있어야 생성한다. 토큰을 URL·로그·브라우저로 전달하지 않으며 서버 인증 헤더에만 넣는다. 그 외 기존 호스팅의 본문 없는 배포 훅은 별도 경로다. 미등록 상태에서는 운영 Java 연결을 수행하지 않는다.
5. [배포 작업](../.github/workflows/deploy-web.yml)은 웹 전체 회귀 뒤에만 국내 연결판을 빌드한다. 메인 이미지의 게시 성공을 확인하고 훅은 예약 실행을 제외하고 한 번만 보낸다. 수신기는 고정 저장소의 메인과 배포 작업 결과, 이미지의 리비전 라벨을 확인한다. 교체 전에 이미지를 가져온다. 교체 중에는 잠시 중단될 수 있다. 기동 실패 시 직전 컨테이너의 복구를 시도한다. 이후 버전·DB·CORS와 4326에서 5186으로 변환한 합성 기준점을 확인하고 게시 후 실제 웹 정책도 다시 확인한다. 훅의 202 응답만으로 완료 처리하지 않는다.
6. 로컬에서 `python -B -m unittest discover -s tests -p test_seoul_hook.py -q`, `node --test tests/java-service.test.mjs tests/deliver-java.test.mjs`로 검사한다. 루프백 수신, GitHub 공개 기록 읽기, 컨테이너 모의 전환과 기존 배포판 외부 점검 범위를 구분한다. 실제 VM에서 루트리스 실행, TLS·인증, 리전·과금·로그, DB 권한과 복구 검사가 끝나기 전에는 실자료를 연결하지 않는다.
