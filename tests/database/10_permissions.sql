-- 权限边界：匿名无访问、非白名单读不到、成员只读、写入只能走受控函数。
\set ON_ERROR_STOP on
\set U1 '11111111-1111-4111-8111-111111111111'
\set U2 '22222222-2222-4222-8222-222222222222'
\set OUTSIDER '99999999-9999-4999-8999-999999999999'
\set Q1 '00000000-0000-4000-8000-000000000101'

begin;
select tests.use_today('2025-06-02');

-- 夹具：一道题 + 小林学过（超级用户直接写，绕过 RLS 仅用于准备数据）
insert into public.questions (id, title, answer_markdown, source)
values (:'Q1', '权限夹具题', '答案', 'test');
insert into public.learning_progress
  (learner_id, question_id, first_learned_on, stage, reinforcement, due_date, version)
values (:'U1', :'Q1', '2025-06-02', 1, false, '2025-06-02', 1);

-- ---- 匿名 ------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claim.sub', '', true);

select tests.throws('select count(*) from public.questions',
  'permission denied', '匿名不能读题库');
select tests.throws('select count(*) from public.learning_progress',
  'permission denied', '匿名不能读进度');
select tests.throws('select count(*) from public.members',
  'permission denied', '匿名不能读成员');
select tests.throws('select public.get_today(''11111111-1111-4111-8111-111111111111'')',
  'permission denied', '匿名不能调 get_today');
select tests.throws('select public.mark_learned(array[''00000000-0000-4000-8000-000000000101'']::uuid[], array[''11111111-1111-4111-8111-111111111111'']::uuid[])',
  'permission denied', '匿名不能调 mark_learned');
select tests.throws('select public.submit_review(''11111111-1111-4111-8111-111111111111''::uuid, ''00000000-0000-4000-8000-000000000101''::uuid, ''personal'', ''mastered'', null, ''2025-06-02''::date, 1, gen_random_uuid())',
  'permission denied', '匿名不能调 submit_review');
select tests.throws('select public.undo_review(gen_random_uuid(), 1)',
  'permission denied', '匿名不能调 undo_review');
select tests.throws('select public.set_partner_request(''00000000-0000-4000-8000-000000000101''::uuid, true, 1)',
  'permission denied', '匿名不能调 set_partner_request');
select tests.throws('select public.save_question(null, ''题'', ''答案'', null, null)',
  'permission denied', '匿名不能调 save_question');

reset role;

-- ---- 登录但不是白名单成员 ---------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', :'OUTSIDER', true);

select tests.eq((select count(*)::text from public.questions), '0', '非白名单读不到题库（RLS 过滤）');
select tests.eq((select count(*)::text from public.members), '0', '非白名单读不到成员');
select tests.eq((select count(*)::text from public.learning_progress), '0', '非白名单读不到进度');
select tests.eq((select count(*)::text from public.review_records), '0', '非白名单读不到评价历史');
select tests.throws('select public.get_today(''11111111-1111-4111-8111-111111111111'')',
  'FORBIDDEN', '非白名单不能调 get_today');
select tests.throws('select public.submit_review(''11111111-1111-4111-8111-111111111111''::uuid, ''00000000-0000-4000-8000-000000000101''::uuid, ''personal'', ''mastered'', null, ''2025-06-02''::date, 1, gen_random_uuid())',
  'FORBIDDEN', '非白名单不能提交评价');
select tests.throws('select public.mark_learned(array[''00000000-0000-4000-8000-000000000101'']::uuid[], array[''11111111-1111-4111-8111-111111111111'']::uuid[])',
  'FORBIDDEN', '非白名单不能标记已学');

-- ---- 没有 sub 的登录会话 ----------------------------------------------------
select set_config('request.jwt.claim.sub', '', true);
select tests.throws('select public.get_today(''11111111-1111-4111-8111-111111111111'')',
  'UNAUTHENTICATED', '没有 JWT sub 的会话不能调 RPC');

-- ---- 成员：可读，但只能经受控函数写入 ---------------------------------------
select set_config('request.jwt.claim.sub', :'U1', true);

select tests.eq((select count(*)::text from public.members), '2', '成员可以读成员表');
select tests.eq((select nickname from public.members where user_id = :'U2'), '小周', '成员可以读搭档资料');
select tests.eq((select count(*)::text from public.questions), '1', '成员可以读题库');
select tests.eq((select count(*)::text from public.learning_progress), '1', '成员可以读进度');

select tests.throws('insert into public.questions (title, answer_markdown) values (''直写'', ''x'')',
  'permission denied', '成员不能直接插题');
select tests.throws('update public.questions set title = ''改''',
  'permission denied', '成员不能直接改题');
select tests.throws('delete from public.questions',
  'permission denied', '成员不能直接删题');
select tests.throws('update public.learning_progress set stage = 5',
  'permission denied', '成员不能直接改进度');
select tests.throws('insert into public.learning_progress (learner_id, question_id, first_learned_on, due_date) values (gen_random_uuid(), gen_random_uuid(), current_date, current_date)',
  'permission denied', '成员不能直接插进度');
select tests.throws('insert into public.review_records (request_id) values (gen_random_uuid())',
  'permission denied', '成员不能直接插评价记录');
select tests.throws('update public.review_records set rating = ''mastered''',
  'permission denied', '成员不能直接改评价记录');
select tests.throws('update public.members set nickname = ''改名''',
  'permission denied', '成员不能直接改成员表');
select tests.throws('insert into public.schedules (title, starts_at, ends_at, participant_ids, created_by) values (''x'', now(), now() + interval ''1 hour'', array[gen_random_uuid()], gen_random_uuid())',
  'permission denied', '成员不能直接写日程');
select tests.throws('select app.business_today()',
  'permission denied', '成员不能直接调内部时间函数');

-- 内部辅助函数同样不可执行
select tests.throws('select app.recompute_schedule(gen_random_uuid(), gen_random_uuid(), current_date)',
  'permission denied', '成员不能直接调内部排期函数');

reset role;
rollback;