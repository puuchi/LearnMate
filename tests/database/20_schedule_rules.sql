-- 调度规则：首次评价、普通到期、巩固日、末档封顶、同日失败优先且最多一档、逾期不额外惩罚。
\set ON_ERROR_STOP on
\set U1 '11111111-1111-4111-8111-111111111111'
\set U2 '22222222-2222-4222-8222-222222222222'
\set QA '00000000-0000-4000-8000-0000000002a1'
\set QB '00000000-0000-4000-8000-0000000002b1'
\set QC '00000000-0000-4000-8000-0000000002c1'
\set QD '00000000-0000-4000-8000-0000000002d1'
\set QE '00000000-0000-4000-8000-0000000002e1'

begin;
select tests.use_today('2025-06-02');

insert into public.questions (id, title, answer_markdown, source) values
  (:'QA', 'A 调度主线', '答案 A', 'test'),
  (:'QB', 'B 同日两次评价', '答案 B', 'test'),
  (:'QC', 'C 同日失败优先', '答案 C', 'test'),
  (:'QD', 'D 同日失败优先（反序）', '答案 D', 'test'),
  (:'QE', 'E 逾期题', '答案 E', 'test');

-- ---- D1：五道题都今天新学 ----------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', :'U1', true);
select public.mark_learned(array[:'QA', :'QB', :'QC', :'QD', :'QE']::uuid[], array[:'U1']::uuid[]);

select tests.eq(tests.today_field(:'U1', :'QA', 'reason'), 'new', '新学题进入今日题单，reason=new');
select tests.eq(tests.today_field(:'U1', :'QA', 'due_date'), '2025-06-02', '新学立即到期');
select tests.eq(tests.today_field(:'U1', :'QA', 'stage'), '1', '新学从第 1 档开始');
select tests.eq(tests.today_field(:'U1', :'QA', 'personal_pending'), 'true', '新学题待个人复习');
select tests.eq(tests.today_field(:'U1', :'QA', 'partner_pending'), 'true', '未做题也在互测队列');

-- ---- A：首次评价 → 次日 ------------------------------------------------------
select tests.eq(tests.submit(:'U1', :'QA', 'personal', 'mastered', null, '2025-06-02') ->> 'due_date',
  '2025-06-03', '首次评价成功排次日');
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QA'), '1', '首次评价成功仍是第 1 档');
select tests.eq(tests.today_field(:'U1', :'QA', 'completed_today'), 'true', '评价后当天标记完成');
select tests.eq(tests.today_field(:'U1', :'QA', 'reason'), 'new', '完成项的 reason 仍取当天首个评价前的来源');

-- B 也在 D1 完成首次评价，这样 D2 才是「普通到期」
select tests.submit(:'U1', :'QB', 'personal', 'mastered', null, '2025-06-02');

-- ---- D2：普通到期 → 进一档 ---------------------------------------------------
select tests.use_today('2025-06-03');


select tests.eq(tests.today_field(:'U1', :'QA', 'reason'), 'due', '到期日当天 reason=due');
select tests.eq(tests.submit(:'U1', :'QA', 'personal', 'mastered', null, '2025-06-03') ->> 'due_date',
  '2025-06-05', '正常到期成功：进一档，按第 2 档 2 天排期');
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QA'), '2', '正常到期成功后进入第 2 档');

-- ---- D2：同一天个人 + 互测都成功，只进一档 -----------------------------------
select tests.submit(:'U1', :'QB', 'personal', 'mastered', true, '2025-06-03');
select tests.eq(tests.today_field(:'U1', :'QB', 'partner_pending'), 'true', '勾了保留后进入互测队列');
select tests.eq(tests.today_field(:'U1', :'QB', 'personal_pending'), 'false', '个人完成后不再待个人复习');
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.eq(tests.submit(:'U1', :'QB', 'partner', 'mastered', null, '2025-06-03') ->> 'due_date',
  '2025-06-05', '同日互测也答对：仍然只按第 2 档排期');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QB'), '2', '同日两次成功最多进一档');
select tests.eq((select coalesce(partner_requested_on::text, '<null>') from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QB'), '<null>', '互测完成后解除保留');
select tests.eq(tests.today_field(:'U1', :'QB', 'completed_today'), 'true', '两种模式都完成后当天完成');

-- ---- D2：同日失败优先（个人成功 + 互测失败） ---------------------------------
select tests.submit(:'U1', :'QC', 'personal', 'mastered', true, '2025-06-03');
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.eq(tests.submit(:'U1', :'QC', 'partner', 'unmastered', null, '2025-06-03') ->> 'due_date',
  '2025-06-04', '同日出现未掌握：次日再做');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QC'), '1', '同日失败从起始档退一档，最低第 1 档');
select tests.eq((select reinforcement::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QC'), 'true', '同日失败进入巩固');

-- ---- D2：个人失败后互测成功，仍然失败优先 -----------------------------------
select tests.submit(:'U1', :'QD', 'personal', 'unmastered', true, '2025-06-03');
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.eq(tests.submit(:'U1', :'QD', 'partner', 'mastered', null, '2025-06-03') ->> 'due_date',
  '2025-06-04', '互测答对不能覆盖当天个人失败');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QD'), '1', '两条评价最多退一档');
select tests.eq((select reinforcement::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QD'), 'true', '个人失败后仍进入巩固');

-- ---- D3：正常到期成功 --------------------------------------------------------
select tests.use_today('2025-06-05');
select tests.eq(tests.submit(:'U1', :'QA', 'personal', 'mastered', null, '2025-06-05') ->> 'due_date',
  '2025-06-09', '第 2 档成功进第 3 档，按 4 天排期');

-- ---- D4：到期失败 → 退一档 + 次日巩固 ---------------------------------------
select tests.use_today('2025-06-09');
select tests.eq(tests.submit(:'U1', :'QA', 'personal', 'unmastered', null, '2025-06-09') ->> 'due_date',
  '2025-06-10', '失败次日巩固');
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QA'), '2', '失败从第 3 档退到第 2 档');

-- ---- D5：巩固日成功 → 清除巩固，沿用退回后的档位 ------------------------------
select tests.use_today('2025-06-10');
select tests.eq(tests.today_field(:'U1', :'QA', 'reinforcement'), 'true', '巩固日题单带巩固标记');
select tests.eq(tests.submit(:'U1', :'QA', 'personal', 'mastered', null, '2025-06-10') ->> 'due_date',
  '2025-06-12', '巩固成功沿用第 2 档（2 天），不再前进');
select tests.eq((select reinforcement::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QA'), 'false', '巩固成功清除巩固标记');

-- ---- D6：巩固后再正常成功才进一档 -------------------------------------------
select tests.use_today('2025-06-12');
select tests.eq(tests.submit(:'U1', :'QA', 'personal', 'mastered', null, '2025-06-12') ->> 'due_date',
  '2025-06-16', '巩固成功后下一次正常成功才进第 3 档');

-- ---- D7：末档封顶 ------------------------------------------------------------
reset role;
update public.learning_progress set stage = 6 where learner_id = :'U1' and question_id = :'QA';
set local role authenticated;
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.use_today('2025-06-16');
select tests.eq(tests.submit(:'U1', :'QA', 'personal', 'mastered', null, '2025-06-16') ->> 'due_date',
  '2025-07-16', '第 6 档（30 天）封顶，不再进档');
select tests.eq((select stage::text from public.learning_progress
                  where learner_id = :'U1' and question_id = :'QA'), '6', '末档保持第 6 档');

-- ---- 逾期：只影响显示，不额外惩罚 --------------------------------------------
select tests.use_today('2025-06-20');
select tests.eq(tests.today_field(:'U1', :'QE', 'reason'), 'overdue', '过了到期日显示逾期');
select tests.eq(tests.today_field(:'U1', :'QE', 'personal_pending'), 'true', '逾期题仍在个人待做');
select tests.eq(tests.submit(:'U1', :'QE', 'personal', 'mastered', null, '2025-06-20') ->> 'due_date',
  '2025-06-21', '新学当天缺席，第一次实际评价仍从第 1 档起，次日再做');

reset role;
rollback;