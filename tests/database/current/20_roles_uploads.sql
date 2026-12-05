\set S 'cccccccc-0000-4000-8000-000000000001'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set B 'aaaaaaaa-0000-4000-8000-000000000002'
\set Q1 'dddddddd-0000-4000-8000-000000000001'
\set Q2 'dddddddd-0000-4000-8000-000000000002'
\set Q3 'dddddddd-0000-4000-8000-000000000003'
begin;
select tests.use_today('2026-12-04');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.space_save_question(:'S',:'A',:'Q1','小玲上传的题','答案一',null,null,gen_random_uuid());
select public.space_save_question(:'S',:'B',:'Q2','小陈上传的题','答案二',null,null,gen_random_uuid());
select public.space_save_question(:'S',:'A',:'Q3','缺答案的题','',null,null,gen_random_uuid());
select tests.eq(tests.pending(:'S',:'A',:'A'),'0','仅入库不增加待做');
select tests.eq(jsonb_array_length(public.space_library(:'S',:'B'))::text,'1','来源筛选只有本人上传');
select public.space_today(:'S',:'A',:'B');
select tests.eq((select count(*)::text from public.learning_progress),'0','浏览题单和搭档题均不创建进度');
select public.space_mark_learned(:'S',:'A',array[:'Q1']::uuid[],gen_random_uuid());
select public.space_mark_learned(:'S',:'B',array[:'Q2']::uuid[],gen_random_uuid());
select tests.eq(tests.pending(:'S',:'A',:'A'),'1','自己的默认待答只来自自己');
select tests.eq(tests.pending(:'S',:'B',:'B'),'1','搭档有自己的题单');
select tests.eq(tests.review(:'S',:'A',:'Q2','unmastered')->>'due_date','2026-12-05','小玲练搭档题答错，次日复习');
select tests.eq((select due_date::text from public.learning_progress where learner_id=:'B' and question_id=:'Q2'),'2026-12-04','小陈的到期日不受影响');
select tests.eq(tests.pending(:'S',:'B',:'B'),'1','小陈待答数不受影响');
select tests.eq((select count(*)::text from public.question_uploads where question_id=:'Q2'),'1','答题不改变上传关系');
select tests.eq(tests.item(:'S',:'A',:'B',:'Q2','reinforcement'),'true','只给答题角色设置巩固');
select public.space_confirm_import(:'S',:'A',gen_random_uuid(),jsonb_build_array(jsonb_build_object('id',:'Q2','title','小陈上传的题','answer_markdown','不应覆盖','source',null,'action','reuse','expected_version',1)),array[]::uuid[]);
select tests.eq((select count(*)::text from public.question_uploads where question_id=:'Q2'),'2','同一题保留两人上传关系');
select tests.eq((select answer_markdown from public.questions where id=:'Q2'),'答案二','复用不静默覆盖答案');
select tests.eq((select count(*)::text from public.questions where id=:'Q2'),'1','同题复用不复制正文');
select tests.throws(format('select public.space_mark_learned(%L::uuid,%L::uuid,array[%L]::uuid[],gen_random_uuid())',:'S',:'A',:'Q3'),'ANSWER_MISSING','缺答案不得标记已学');
select public.space_mark_learned(:'S',:'A',array[:'Q2']::uuid[],gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',:'B',:'Q2','reinforcement'),'true','重复标记不重置答题状态');
reset role;
rollback;
