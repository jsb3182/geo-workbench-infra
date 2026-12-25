-- 활성화는 전송본과 SQL을 확인한 후 별도로 진행한다.
begin;
do $$begin
 if (select count(*) from traffic_jobs.reader)<>1 or
    (select count(*) from vault.decrypted_secrets where name='gw_traffic_its')<>1 or
    (select count(*) from traffic_private.snapshot)<>167 then raise exception '수집 준비 확인';end if;
end$$;
revoke execute on function traffic_private.install_traffic(text,text) from geo_traffic_sync;
select cron.schedule('gw-traffic-seoul','*/5 * * * *','call traffic_jobs.tick()');
commit;
select jobname,active,schedule from cron.job where jobname='gw-traffic-seoul';
