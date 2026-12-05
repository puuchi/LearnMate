select tests.eq((select count(*)::text from public.review_records where question_id='00000000-0000-4000-8000-000000000602'),'1','两端不同请求同时评同题，只一条有效');
select tests.eq((select version::text from public.learning_progress where question_id='00000000-0000-4000-8000-000000000602'),'2','两端竞争只增加一个进度版本');
