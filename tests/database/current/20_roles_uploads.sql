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
select public.space_save_question(:'S',:'A',:'Q1','甲的题','答案一',null,null,gen_random_uuid(),array['操作系统']);
select public.space_save_question(:'S',:'B',:'Q2','乙的题','答案二',null,null,gen_random_uuid());
select public.space_save_question(:'S',:'A',:'Q3','答案选填','',null,null,gen_random_uuid());
select tests.eq(tests.pending(:'S',:'A',:'A'),'2','自己的新增题含空答案自动当天待复习');
select tests.eq(jsonb_array_length(public.space_library(:'S',:'B'))::text,'1','上传来源仍可过滤');
select tests.eq((select count(*)::text from public.learning_progress),'3','三个上传题各自建立上传者学习关系');
select tests.eq(jsonb_array_length(public.space_today(:'S',:'A',:'B')->'items')::text,'0','未加入他人题不进入正式题单');
select tests.eq(public.space_today(:'S',:'A',:'B',null,'trial')->'items'->0->>'can_start','true','他人未加入题可试答');
select public.space_submit(:'S',:'A',:'Q2','unmastered','2026-12-04',0,1,gen_random_uuid(),true) as tried \gset
select tests.eq(:'tried'::jsonb->>'due_date',null,'试答无下次到期日');
select tests.eq((select count(*)::text from public.learning_progress where learner_id=:'A' and question_id=:'Q2'),'0','试答不创建长期学习关系');
select public.space_mark_learned(:'S',:'A',array[:'Q2']::uuid[],gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',:'B',:'Q2','pending'),'true','试答后同日加入仍是当天待复习');
select tests.eq(tests.item(:'S',:'A',:'B',:'Q2','completed_today'),'false','试答不提前完成正式学习');
select tests.eq(tests.item(:'S',:'A',:'B',:'Q2','stage'),'1','加入不继承试答档位');
select tests.eq(tests.review(:'S',:'A',:'Q2','mastered')->>'due_date','2026-12-05','正式首次掌握按一日排期，不追溯试答');
select tests.eq(tests.item(:'S',:'A',:'B',:'Q2','reinforcement'),'false','先前试答未掌握不污染正式巩固');
select tests.eq((select due_date::text from public.learning_progress where learner_id=:'B' and question_id=:'Q2'),'2026-12-04','他人进度不变');
select tests.eq((select count(*)::text from public.question_uploads where question_id=:'Q2'),'1','加入和答题不改变上传关系');
select public.space_save_question(:'S',:'B',:'Q1','甲的题','修正错字',null,1,gen_random_uuid(),array['操作系统',' OS ','os']);
select tests.eq((select count(*)::text from public.question_uploads where question_id=:'Q1'),'1','代改内容不添加上传关系');
select tests.eq((select count(*)::text from public.learning_progress where learner_id=:'B' and question_id=:'Q1'),'0','代改内容不创建学习关系');
select tests.eq(jsonb_array_length(public.space_tags(:'S'))::text,'2','同空间标签规范化去重');
select tests.eq(jsonb_array_length(public.space_today(:'S',:'A',null,'os')->'items')::text,'1','个人题单按标签筛选');
select tests.eq(jsonb_array_length(public.space_today(:'S',:'A',null)->'items')::text,'3','正式题单汇总自己和主动加入的他人题');
select public.space_confirm_import(:'S',:'A',gen_random_uuid(),jsonb_build_array(jsonb_build_object('id',:'Q2','title','乙的题','answer_markdown','不应覆盖','source',null,'action','reuse','expected_version',1)),array[]::uuid[]);
select tests.eq((select count(*)::text from public.question_uploads where question_id=:'Q2'),'2','显式导入复用可补上传关系');
select tests.eq((select answer_markdown from public.questions where id=:'Q2'),'答案二','复用不覆盖正文');
select tests.eq(tests.item(:'S',:'A',:'B',:'Q2','completed_today'),'true','重复加入不重置已完成状态');
select tests.eq(tests.review(:'S',:'A',:'Q3','mastered')->>'due_date','2026-12-05','没有答案也可评价和排期');
select public.space_save_question(:'S',:'A',:'Q1','甲的题','修正错字',null,2,gen_random_uuid(),array[]::text[]);
select tests.eq(jsonb_array_length(public.space_tags(:'S'))::text,'0','移除最后引用后不残留幽灵标签');
select tests.throws(format('select public.space_save_question(%L,%L,%L,''乙的题'',''答案'',null,3,gen_random_uuid())',:'S',:'A',:'Q1'),'DUPLICATE','改名引入同名题须明确处理');
reset role;
rollback;
