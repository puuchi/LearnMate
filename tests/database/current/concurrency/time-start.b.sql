begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
do $$
declare started boolean := false;
begin
  -- 稍晚进入，确保会话 A 已经持有空间级串行锁，这里是真正的并发等待。
  perform pg_sleep(0.3);
  begin
    perform public.space_save_schedule('cccccccc-0000-4000-8000-000000000001',   -- p_space
      'aaaaaaaa-0000-4000-8000-000000000002',                                    -- p_role（另一台设备的角色也能代记）
      'eeeeeeee-0000-4000-8000-0000000000a2',                                    -- p_id
      '设备B开始',                                                               -- p_title
      '2026-12-06T09:30+08',                                                     -- p_start
      null,                                                                      -- p_end：进行中
      'aaaaaaaa-0000-4000-8000-000000000001',                                    -- p_member：同一位成员
      null,                                                                      -- p_expected_version
      'ffffffff-0000-4000-8000-0000000000a2');                                   -- p_request_id
    started := true;
  exception when raise_exception then
    if position('ALREADY_RUNNING' in sqlerrm) = 0 then raise; end if;
  end;
  if started then
    raise exception '同一成员并发第二次开始必须被拒绝（ALREADY_RUNNING）';
  end if;
end $$;
commit;