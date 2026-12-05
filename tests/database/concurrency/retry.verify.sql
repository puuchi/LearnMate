select tests.eq((select count(*)::text from public.review_records where question_id='00000000-0000-4000-8000-000000000601'),'1','两个会话同一请求只记一次');
select tests.eq((select version::text from public.learning_progress where question_id='00000000-0000-4000-8000-000000000601'),'2','并发重试只增加一个版本');
