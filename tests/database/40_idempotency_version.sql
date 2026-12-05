-- 请求幂等与版本：同请求同内容返回原回执、不同内容拒绝、跨日重试、过期日期拒绝、版本冲突。
\set ON_ERROR_STOP on
\set U1 '11111111-1111-4111-8111-111111111111'
\set U2 '22222222-2222-4222-8222-222222222222'
\set Q1 '00000000-0000-4000-8000-000000000401'
\set Q2 '00000000-0000-4000-8000-000000000402'
\set Q3 '00000000-0000-4000-8000-000000000403'
\set R1 'aaaaaaaa-0000-4000-8000-000000000001'

begin;
select tests.use_today('2025-06-02');

insert into public.questions (id, title, answer_markdown, source) values
  (:'Q1', '幂等主线题', '答案 1', 'test'),
  (:'Q2', '日期校验题', '答案 2', 'test'),
  (:'Q3', '先互测后个人', '答案 3', 'test');

set local role authenticated;
select set_config('request.jwt.claim.sub', :'U1', true);
select public.mark_learned(array[:'Q1', :'Q2', :'Q3']::uuid[], array[:'U1']::uuid[]);

create temp table receipt (j jsonb);

-- ---- 同一请求重试 ------------------------------------------------------------
insert into receipt
select public.submit_review(:'U1'::uuid, :'Q1'::uuid, 'personal', 'mastered', null,
                            '2025-06-02'::date, 1, :'R1'::uuid);
select tests.eq((select j ->> 'due_date' from receipt), '2025-06-03', '首次提交成功并返回到期日');
select tests.eq((select j ->> 'version' from receipt), '2', '首次提交返回新版本');
select tests.eq(
  public.submit_review(:'U1'::uuid, :'Q1'::uuid, 'personal', 'mastered', null,
                       '2025-06-02'::date, 1, :'R1'::uuid)::text,
  (select j::text from receipt),
  '同一请求 ID 重复提交返回完全相同的回执');
select tests.eq((select count(*)::text from public.review_records where request_id = :'R1'::uuid),
  '1', '同一请求只写一条评价记录');

-- ---- 同一请求不同内容 --------------------------------------------------------
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''unmastered'', null, ''2025-06-02''::date, 1, %L::uuid)',
         :'U1', :'Q1', :'R1'),
  'REQUEST_MISMATCH', '同一请求 ID 但评价内容不同被拒绝');
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', true, ''2025-06-02''::date, 1, %L::uuid)',
         :'U1', :'Q1', :'R1'),
  'REQUEST_MISMATCH', '同一请求 ID 但保留选择不同被拒绝');
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-06-03''::date, 1, %L::uuid)', :'U1', :'Q1', :'R1'),
  'REQUEST_MISMATCH', '同请求不能偷偷改日期');
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-06-02''::date, 2, %L::uuid)', :'U1', :'Q1', :'R1'),
  'REQUEST_MISMATCH', '同请求不能偷偷改所见版本');

-- ---- 过期日期 / 缺失日期 / 缺失请求 ID ---------------------------------------
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-05-31''::date, 1, gen_random_uuid())',
         :'U1', :'Q2'),
  'DATE_CHANGED', '题卡日期过期（更早的日期）被拒绝');
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, null, 1, gen_random_uuid())',
         :'U1', :'Q2'),
  'DATE_CHANGED', '没有所见日期的提交被拒绝');
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-06-02''::date, 1, null)',
         :'U1', :'Q2'),
  'REQUEST_REQUIRED', '没有请求 ID 的提交被拒绝');

-- ---- 同日同模式只能一条有效评价 ----------------------------------------------
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-06-02''::date, 2, gen_random_uuid())',
         :'U1', :'Q1'),
  'ALREADY_COMPLETED', '同日同模式第二条有效评价被拒绝');

-- ---- 跨日重试仍返回原回执 ----------------------------------------------------
select tests.use_today('2025-06-03');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.eq(
  public.submit_review(:'U1'::uuid, :'Q1'::uuid, 'personal', 'mastered', null,
                       '2025-06-03'::date, 2, gen_random_uuid()) ->> 'due_date',
  '2025-06-05', '次日正常复习成功，进入第 2 档');
select tests.eq(
  public.submit_review(:'U1'::uuid, :'Q1'::uuid, 'personal', 'mastered', null,
                       '2025-06-02'::date, 1, :'R1'::uuid)::text,
  (select j::text from receipt),
  '跨日再试原请求 ID 仍返回原回执（原到期日、原版本）');
select tests.eq(tests.progress_version(:'U1', :'Q1')::text, '3', '跨日重试不改变当前进度版本');
select tests.eq((select count(*)::text from public.review_records
                  where learner_id = :'U1' and question_id = :'Q1'), '2', '跨日重试不新增评价');
-- 换搭档身份试一下：个人已完成且未保留的题不在互测队列
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''partner'', ''mastered'', null, ''2025-06-03''::date, 3, gen_random_uuid())',
         :'U1', :'Q1'),
  'NOT_IN_QUEUE', '个人已完成且未保留的题不能被互测评价');

-- ---- 版本冲突：仍在队列中的题也必须核对所见版本 -------------------------------
select set_config('request.jwt.claim.sub', :'U1', true);
select public.set_partner_request(:'Q2'::uuid, true, 1);
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-06-03''::date, 1, gen_random_uuid())', :'U1', :'Q2'),
  'CONFLICT', '用过时的进度版本提交被拒绝');

-- ---- 先互测即完成：不能再提交一次个人评价 ------------------------------------
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.eq(tests.submit(:'U1', :'Q3', 'partner', 'unmastered', null, '2025-06-03') ->> 'due_date',
  '2025-06-04', '先互测失败：次日巩固');
select tests.eq(tests.today_field(:'U1', :'Q3', 'personal_pending'), 'false', '先互测后不在个人队列');
select tests.eq(tests.today_field(:'U1', :'Q3', 'completed_today'), 'true', '先互测后今天已完成');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-06-03''::date, %s, gen_random_uuid())',
    :'U1', :'Q3', tests.progress_version(:'U1', :'Q3')),
  'NOT_IN_QUEUE', '先完成互测，不能再评个人模式');

-- ---- 题目版本存证：submit 只带进度版本，服务端记录当时题版本 ------------------
select tests.eq((select r.question_version::text from public.review_records r
                  where r.request_id = :'R1'::uuid), '1', '评价记录里存了当时的题目版本');
select tests.eq((select count(*)::text from public.review_records
                  where learner_id = :'U1' and question_id = :'Q1'
                    and before_snapshot ->> 'due_date' = '2025-06-02'), '1',
  '第一次评价保存了评价前的进度快照');
select tests.eq((select after_due_date::text from public.review_records
                  where request_id = :'R1'::uuid), '2025-06-03', '评价记录保存了成功回执的到期日');
select tests.eq((select after_version::text from public.review_records
                  where request_id = :'R1'::uuid), '2', '评价记录保存了成功回执的版本');

reset role;
rollback;