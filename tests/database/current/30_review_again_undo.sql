\set S 'cccccccc-0000-4000-8000-000000000001'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set Q 'dddddddd-0000-4000-8000-000000000101'
begin;
select tests.use_today('2026-12-04');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.space_save_question(:'S',:'A',:'Q','调度与再练','答案',null,null,gen_random_uuid());
select tests.eq(tests.review(:'S',:'A',:'Q','mastered')->>'due_date','2026-12-05','首次成功次日');
select tests.throws(format('select tests.review(%L,%L,%L,''mastered'')',:'S',:'A',:'Q'),'ALREADY_COMPLETED','完成后不能无标记重复评价');
select tests.use_today('2026-12-05');
select tests.eq(tests.review(:'S',:'A',:'Q','mastered')->>'due_date','2026-12-07','正常成功进第2档');
select public.space_again(:'S',:'A',:'Q',true,'2026-12-05',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','due_date'),'2026-12-07','点击稍后再练不改排期');
select tests.eq(tests.pending(:'S',:'A',:'A'),'0','留待再问退出普通随机待做');
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','can_start'),'true','留待再问题仍可专门选取');
select tests.eq(tests.review(:'S',:'A',:'Q','unmastered')->>'due_date','2026-12-06','当天失败次日巩固');
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','stage'),'1','一天最多退一档');
select public.space_again(:'S',:'A',:'Q',true,'2026-12-05',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.review(:'S',:'A',:'Q','mastered')->>'due_date','2026-12-07','最后掌握覆盖中间失败，从当天起点升档');
select id as last_id from public.review_records where learner_id=:'A' and question_id=:'Q' and undone_at is null order by seq desc limit 1 \gset
select public.space_undo(:'S',:'A',:'last_id',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','reinforcement'),'true','撤销成功评价后失败仍有效');
select id as fail_id from public.review_records where learner_id=:'A' and question_id=:'Q' and undone_at is null order by seq desc limit 1 \gset
select public.space_undo(:'S',:'A',:'fail_id',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','due_date'),'2026-12-07','撤销失败恢复先前成功排期');
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','stage'),'2','同日成功最多升一档');
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','reason'),'again','撤销恢复再问资格，但不混入普通随机');
-- 独立取消后重新标记，撤销旧评价不得覆盖。
select public.space_again(:'S',:'A',:'Q',false,'2026-12-05',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select public.space_again(:'S',:'A',:'Q',true,'2026-12-05',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select id as normal_id from public.review_records where learner_id=:'A' and question_id=:'Q' and business_date='2026-12-05' and undone_at is null order by seq desc limit 1 \gset
select public.space_undo(:'S',:'A',:'normal_id',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','due_date'),'2026-12-05','当天全部撤销恢复当日起点');
select tests.eq(tests.item(:'S',:'A',:'A',:'Q','practice_again_on'),'2026-12-05','撤销保留后续独立标记');
select tests.review(:'S',:'A',:'Q','mastered');
select public.space_again(:'S',:'A',:'Q',true,'2026-12-05',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.use_today('2026-12-06');
select tests.eq(tests.pending(:'S',:'A',:'A'),'0','再练标记次日失效，不提前未到期题');
select tests.throws(format('select public.space_submit(%L,%L,%L,''mastered'',''2026-12-05'',%s,1,gen_random_uuid())',:'S',:'A',:'Q',tests.progress_version(:'A',:'Q')),'DATE_CHANGED','跨日旧卡不能提交');
-- 第2档正常成功→第3档4天，再失败回退至第2档，巩固日沿用2天。
select tests.use_today('2026-12-07');
select tests.eq(tests.review(:'S',:'A',:'Q','mastered')->>'due_date','2026-12-11','正常成功进入第3档');
select tests.use_today('2026-12-11');
select tests.eq(tests.review(:'S',:'A',:'Q','unmastered')->>'due_date','2026-12-12','失败次日巩固');
select tests.use_today('2026-12-12');
select tests.eq(tests.review(:'S',:'A',:'Q','mastered')->>'due_date','2026-12-14','巩固成功沿用退回后的2天');
reset role;
rollback;
