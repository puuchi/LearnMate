-- 撤销：按剩余有效记录重算、恢复队列与排期、保留独立变更、只允许撤销本人当天最近一条。
\set ON_ERROR_STOP on
\set U1 '11111111-1111-4111-8111-111111111111'
\set U2 '22222222-2222-4222-8222-222222222222'
\set Q1 '00000000-0000-4000-8000-000000000501'
\set Q2 '00000000-0000-4000-8000-000000000502'
\set Q3 '00000000-0000-4000-8000-000000000503'
\set Q4 '00000000-0000-4000-8000-000000000504'
\set Q5 '00000000-0000-4000-8000-000000000505'

begin;
select tests.use_today('2025-06-02');

insert into public.questions (id, title, answer_markdown, source) values
  (:'Q1', '撤销恢复排期', '答案 1', 'test'),
  (:'Q2', '同日两条记录', '答案 2', 'test'),
  (:'Q3', '独立的保留变更', '答案 3', 'test'),
  (:'Q4', '昨天的记录', '答案 4', 'test'),
  (:'Q5', '别人的记录', '答案 5', 'test');

set local role authenticated;
select set_config('request.jwt.claim.sub', :'U1', true);
select public.mark_learned(array[:'Q1', :'Q2', :'Q3', :'Q4', :'Q5']::uuid[], array[:'U1']::uuid[]);

-- ---- 撤销恢复排期与队列 ------------------------------------------------------
select tests.submit(:'U1', :'Q1', 'personal', 'mastered', null, '2025-06-02');
select tests.submit(:'U1', :'Q2', 'personal', 'mastered', null, '2025-06-02');
select tests.use_today('2025-06-03');
select tests.submit(:'U1', :'Q1', 'personal', 'mastered', null, '2025-06-03');
select tests.eq(tests.today_field(:'U1', :'Q1', 'due_date'), '2025-06-05', '正常复习后到期日推后');
select tests.eq(tests.today_field(:'U1', :'Q1', 'personal_pending'), 'false', '复习完当天不再待做');

select tests.throws(
  format('select public.undo_review(%L::uuid, 1)', tests.record_id(:'U1', :'Q1', 'personal', '2025-06-03')),
  'CONFLICT', '用过期版本撤销被拒绝');

select tests.eq(
  public.undo_review(tests.record_id(:'U1', :'Q1', 'personal', '2025-06-03'),
                     tests.progress_version(:'U1', :'Q1')) ->> 'due_date',
  '2025-06-03', '撤销后到期日回到评价前');
select tests.eq(tests.today_field(:'U1', :'Q1', 'personal_pending'), 'true', '撤销后题目回到今日个人队列');
select tests.eq(tests.today_field(:'U1', :'Q1', 'partner_pending'), 'true', '撤销后题目回到互测队列');
select tests.eq(tests.today_field(:'U1', :'Q1', 'due_date'), '2025-06-03', '撤销后今日展示仍为到期');
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'Q1'), '1', '撤销后档位回到评价前');
select tests.throws(
  format('select public.undo_review(%L::uuid, %s)',
         (select r.id from public.review_records r
           where r.learner_id = :'U1' and r.question_id = :'Q1'
             and r.business_date = '2025-06-03' and r.mode = 'personal'),
         tests.progress_version(:'U1', :'Q1')),
  'ALREADY_UNDONE', '已撤销的记录不能再撤销');
select tests.eq((select count(*)::text from public.review_records
                  where learner_id = :'U1' and question_id = :'Q1'), '2', '撤销保留历史记录');

-- ---- 同一天两条记录：逐条撤销 -------------------------------------------------
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.submit(:'U1', :'Q2', 'personal', 'mastered', true, '2025-06-03');
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.submit(:'U1', :'Q2', 'partner', 'mastered', null, '2025-06-03');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.eq(tests.today_field(:'U1', :'Q2', 'completed_today'), 'true', '两条记录后当天完成');

-- 先撤后面的互测评价（由提问者本人撤销）→ 保留恢复
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.eq(
  public.undo_review(tests.record_id(:'U1', :'Q2', 'partner', '2025-06-03'),
                     tests.progress_version(:'U1', :'Q2')) ->> 'due_date',
  '2025-06-05', '撤销互测后仍按个人那条记录排期');
select tests.eq(tests.today_field(:'U1', :'Q2', 'partner_pending'), 'true', '撤销互测后题目恢复到待问队列');
select tests.eq(tests.today_field(:'U1', :'Q2', 'partner_requested_on'), '2025-06-03', '撤销还原之前的保留');

-- 再撤个人评价（由学习者本人撤销）→ 回到当天起点
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.eq(
  public.undo_review(tests.record_id(:'U1', :'Q2', 'personal', '2025-06-03'),
                     tests.progress_version(:'U1', :'Q2')) ->> 'due_date',
  '2025-06-03', '撤销最后一条后回到当天评价前的状态');
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'Q2'), '1', '撤销最后一条后档位也还原');
select tests.eq(tests.today_field(:'U1', :'Q2', 'personal_pending'), 'true', '撤销最后一条后恢复个人待做');

-- ---- 不是最近一条有效评价时拒绝撤销 -------------------------------------------
select tests.submit(:'U1', :'Q2', 'personal', 'mastered', true, '2025-06-03');
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.submit(:'U1', :'Q2', 'partner', 'mastered', null, '2025-06-03');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.throws(
  format('select public.undo_review(%L::uuid, %s)',
         tests.record_id(:'U1', :'Q2', 'personal', '2025-06-03'),
         tests.progress_version(:'U1', :'Q2')),
  'NOT_LATEST', '只能撤销最近一条有效评价');

-- ---- 独立的保留变更不被撤销破坏 -----------------------------------------------
select tests.use_today('2025-06-02');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.submit(:'U1', :'Q3', 'personal', 'mastered', true, '2025-06-02');
select tests.eq((public.set_partner_request(:'Q3'::uuid, false,
                   tests.progress_version(:'U1', :'Q3'))) ->> 'version', '3', '取消保留后版本 +1');
select tests.eq(
  public.undo_review(tests.record_id(:'U1', :'Q3', 'personal', '2025-06-02'),
                     tests.progress_version(:'U1', :'Q3')) ->> 'due_date',
  '2025-06-02', '撤销后到期日回到学习当天');
select tests.eq(tests.today_field(:'U1', :'Q3', 'partner_requested_on'), '<missing>', '撤销后保留标记为空');
select tests.eq((select coalesce(partner_requested_on::text, '<null>') from public.learning_progress
                  where learner_id = :'U1' and question_id = :'Q3'), '<null>',
  '撤销不会把后来取消的保留改回来');

-- 取消后又在同日重新保留：日期看似相同，仍属独立新请求，撤销不得抹掉。
select tests.submit(:'U1', :'Q3', 'personal', 'mastered', true, '2025-06-02');
select public.set_partner_request(:'Q3'::uuid, false, tests.progress_version(:'U1', :'Q3'));
select public.set_partner_request(:'Q3'::uuid, true, tests.progress_version(:'U1', :'Q3'));
select public.undo_review(tests.record_id(:'U1', :'Q3', 'personal', '2025-06-02'), tests.progress_version(:'U1', :'Q3'));
select tests.eq(tests.today_field(:'U1', :'Q3', 'partner_requested_on'), '2025-06-02', '撤销不覆盖独立的重新保留');

-- ---- 只能撤销今天的、本人提交的记录 -------------------------------------------
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.submit(:'U1', :'Q4', 'personal', 'mastered', null, '2025-06-02');
select tests.submit(:'U1', :'Q5', 'personal', 'mastered', null, '2025-06-02');

select tests.use_today('2025-06-03');
select tests.throws(
  format('select public.undo_review(%L::uuid, %s)',
         tests.record_id(:'U1', :'Q4', 'personal', '2025-06-02'),
         tests.progress_version(:'U1', :'Q4')),
  'DATE_CHANGED', '撤销昨天的评价被拒绝');

select set_config('request.jwt.claim.sub', :'U2', true);
select tests.throws(
  format('select public.undo_review(%L::uuid, %s)',
         tests.record_id(:'U1', :'Q5', 'personal', '2025-06-02'),
         tests.progress_version(:'U1', :'Q5')),
  'FORBIDDEN', '不能撤销别人提交的评价');

reset role;
rollback;