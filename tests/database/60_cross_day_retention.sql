-- 跨日保留与提前补问（真实 PostgreSQL，同一迁移；Auth 身份仅测试夹具）。
\set U1 '11111111-1111-4111-8111-111111111111'
\set U2 '22222222-2222-4222-8222-222222222222'
\set Q1 '00000000-0000-4000-8000-000000000701'
\set Q2 '00000000-0000-4000-8000-000000000702'
begin;
insert into public.questions (id,title,answer_markdown) values
(:'Q1','提前补问成功','答案'),(:'Q2','提前补问失败','答案');
insert into public.learning_progress (learner_id,question_id,first_learned_on,stage,due_date,partner_requested_on) values
(:'U1',:'Q1','2025-05-20',3,'2025-06-05','2025-06-02'),
(:'U1',:'Q2','2025-05-20',3,'2025-06-05','2025-06-02');
select tests.use_today('2025-06-03');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'U2',true);
select tests.eq(tests.today_count(:'U1','personal'),'0','旧保留不会产生尚未到期的个人待做');
select tests.eq(tests.today_count(:'U1','partner'),'2','旧保留跨日进入互测');
select tests.eq(tests.today_total(:'U1'),'2','完整题单去重');
select tests.eq(tests.submit(:'U1',:'Q1','partner','mastered',null,'2025-06-03')->>'due_date','2025-06-05','提前补问成功不推迟既有日期');
select tests.eq(tests.today_field(:'U1',:'Q1','stage'),'3','提前补问成功不升档');
select tests.eq(tests.today_field(:'U1',:'Q1','partner_pending'),'false','提前补问成功清除待问');
select tests.eq(tests.submit(:'U1',:'Q2','partner','unmastered',null,'2025-06-03')->>'due_date','2025-06-04','提前补问失败次日巩固');
select tests.eq(tests.today_field(:'U1',:'Q2','stage'),'2','提前失败最多退一档');
select tests.eq(tests.today_field(:'U1',:'Q2','reinforcement'),'true','提前失败进入巩固');
select public.undo_review(tests.record_id(:'U1',:'Q2','partner','2025-06-03'),tests.progress_version(:'U1',:'Q2'));
select tests.eq(tests.today_field(:'U1',:'Q2','due_date'),'2025-06-05','撤销提前失败恢复原日期');
select tests.eq(tests.today_field(:'U1',:'Q2','partner_requested_on'),'2025-06-02','撤销恢复跨日保留起点');
select tests.eq(tests.today_field(:'U1',:'Q2','personal_pending'),'false','撤销补问不误增个人待做');
select tests.eq(tests.today_field(:'U1',:'Q2','partner_pending'),'true','撤销恢复互测资格');
select set_config('request.jwt.claim.sub',:'U1',true);
select public.set_partner_request(:'Q2',false,tests.progress_version(:'U1',:'Q2'));
select tests.eq(tests.today_count(:'U1','partner'),'0','本人明确取消才移除未问完的保留');
reset role;
rollback;
