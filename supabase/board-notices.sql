-- 새 게시판의 최초 공지 두 건만 만든다. 운영자가 수정하거나 숨긴 공지는 건드리지 않는다.
begin;
select pg_advisory_xact_lock(48210493);
insert into board_private.posts(owner_hash,kind,title,body)
select repeat('0',64),'notice',title,body
from (values
  ('교통 지도를 볼 때 자료 시각을 확인하세요',
   '지도와 챗봇은 수집 후 검증한 교통 자료를 한국 시간으로 표시합니다. 수집이 지연되면 이전 자료가 표시될 수 있습니다. 실시간 통행 상황이나 예상 도착 시간으로 해석하지 마세요.'),
  ('필지 이력에서 회차별 변화 건수 확인하기',
   '필지 이력에서 비교할 항목을 선택하고 엑셀 미리보기를 여세요. 변화 건수 옆 화살표를 누르면 지속·재발·신규·해결·확인 필요 건수와 합계가 표시됩니다. 다른 회차를 선택해 비교하거나 같은 숫자를 다시 눌러 접을 수 있습니다.')
) as initial(title,body)
where not exists(select from board_private.posts where kind='notice');
commit;
