begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$ begin
  begin
    perform public.space_save_schedule('cccccccc-0000-4000-8000-000000000001',   -- p_space
      'aaaaaaaa-0000-4000-8000-000000000001',                                    -- p_role（设备 A 的角色）
      'eeeeeeee-0000-4000-8000-0000000000a1',                                    -- p_id
      '设备A开始',                                                               -- p_title
      '2026-12-06T09:00+08',                                                     -- p_start
      null,                                                                      -- p_end：进行中
      'aaaaaaaa-0000-4000-8000-000000000001',                                    -- p_member
      null,                                                                      -- p_expected_version
      'ffffffff-0000-4000-8000-0000000000a1');                                   -- p_request_id
  exception when raise_exception then
    raise exception '设备A 的第一次开始不应失败：%', sqlerrm;
  end;
end $$;
-- 占住锁，让会话 B 真的在并发窗口里尝试开始。
select pg_sleep(1);
commit;