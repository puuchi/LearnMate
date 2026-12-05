do $$ begin
  if (select count(*) from public.review_records
      where question_id='dddddddd-0000-4000-8000-000000000001') <> 1 then
    raise exception '同请求并发只能记一条评价';
  end if;
  if (select version from public.learning_progress
      where question_id='dddddddd-0000-4000-8000-000000000001') <> 2 then
    raise exception '同请求并发只能递增一次进度版本';
  end if;
  if (select count(*) from public.import_batches
      where request_id='eeeeeeee-0000-4000-8000-000000000001') <> 1 then
    raise exception '同请求并发只能留一条回执';
  end if;
end $$;
select 'same-request ok' as result;