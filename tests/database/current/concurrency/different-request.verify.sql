do $$ declare n integer; begin
  select count(*) into n from public.review_records
    where question_id='dddddddd-0000-4000-8000-000000000002' and undone_at is null;
  if n <> 1 then raise exception '不同请求并发只能有一条有效评价，实际 %', n; end if;
  if (select version from public.learning_progress
      where question_id='dddddddd-0000-4000-8000-000000000002') <> 2 then
    raise exception '不同请求并发只能递增一次进度版本';
  end if;
  if (select count(*) from public.import_batches
      where request_id in ('eeeeeeee-0000-4000-8000-000000000002','eeeeeeee-0000-4000-8000-000000000003')) <> 1 then
    raise exception '只有成功的一次请求留下回执';
  end if;
end $$;
select 'different-request ok' as result;