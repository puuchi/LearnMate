-- 并发开始之后：只留一条进行中的记录，原记录未被覆盖，只有成功的设备留下回执。
do $$
declare n integer; receipts integer;
begin
  select count(*) into n from public.schedules
   where space_id='cccccccc-0000-4000-8000-000000000001'
     and member_id='aaaaaaaa-0000-4000-8000-000000000001'
     and ends_at is null;
  if n <> 1 then
    raise exception '同一成员并发开始后必须恰好一条进行中，实际 %', n;
  end if;
  select count(*) into n from public.schedules
   where space_id='cccccccc-0000-4000-8000-000000000001';
  if n <> 1 then
    raise exception '并发开始只能留下一条记录，实际 %', n;
  end if;
  select count(*) into receipts from public.import_batches
   where request_id in ('ffffffff-0000-4000-8000-0000000000a1','ffffffff-0000-4000-8000-0000000000a2');
  if receipts <> 1 then
    raise exception '并发开始只能有一次写入回执，实际 %', receipts;
  end if;
  if not exists (
    select 1 from public.import_batches b
      join public.schedules s on s.id=(b.payload->>'id')::uuid
     where b.request_id in ('ffffffff-0000-4000-8000-0000000000a1','ffffffff-0000-4000-8000-0000000000a2')
       and s.ends_at is null and s.version=1) then
    raise exception '成功的那次开始必须原样保留（版本 1、仍进行中）';
  end if;
  select count(*) into n from public.schedules
   where space_id='cccccccc-0000-4000-8000-000000000001'
     and starts_at not in ('2026-12-06T09:00+08'::timestamptz, '2026-12-06T09:30+08'::timestamptz);
  if n <> 0 then
    raise exception '并发开始不能改写任何记录的起止时间';
  end if;
end $$;
select 'time-start ok' as result;