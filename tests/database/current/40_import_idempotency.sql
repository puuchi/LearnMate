\set S 'cccccccc-0000-4000-8000-000000000001'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set B 'aaaaaaaa-0000-4000-8000-000000000002'
\set Q 'dddddddd-0000-4000-8000-000000000201'
\set M 'eeeeeeee-0000-4000-8000-000000000201'
begin;
select tests.use_today('2026-12-04');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select '[{"id":"dddddddd-0000-4000-8000-000000000201","title":"有答案","answer_markdown":"原答案","source":"语雀","action":"create","expected_version":null},{"id":"dddddddd-0000-4000-8000-000000000202","title":"没答案","answer_markdown":"","source":"语雀","action":"create","expected_version":null}]'::jsonb as items \gset
select public.space_confirm_import(:'S',:'A',:'M',:'items'::jsonb,array[:'A']::uuid[]) as receipt \gset
select tests.eq((:'receipt'::jsonb->>'learned_count'),'2','有标题即可导入并建立当天学习关系');
select tests.ok(public.space_confirm_import(:'S',:'A',:'M',:'items'::jsonb,array[:'A']::uuid[])=:'receipt'::jsonb,'同批次重试返回原回执');
select tests.eq(jsonb_array_length(public.space_library(:'S',null))::text,'2','重复确认不造重复题');
select tests.eq((select count(*)::text from public.learning_progress),'2','重复确认不造重复进度');
select tests.throws(format('select public.space_confirm_import(%L,%L,%L,%L::jsonb,array[%L]::uuid[])',:'S',:'A',:'M',:'items',:'B'),'REQUEST_MISMATCH','同批次不能改学习角色');
select tests.throws(format('select public.space_confirm_import(%L,%L,gen_random_uuid(),''[{"id":"dddddddd-0000-4000-8000-000000000203","title":"有答案","answer_markdown":"不同内容","action":"create"}]''::jsonb,array[]::uuid[])',:'S',:'A'),'DUPLICATE','同名不同内容不能静默新建');
select public.space_confirm_import(:'S',:'B',gen_random_uuid(),'[{"id":"dddddddd-0000-4000-8000-000000000203","title":"有答案","answer_markdown":"不同内容","action":"create","allow_duplicate":true}]'::jsonb,array[]::uuid[]);
select tests.eq((select count(*)::text from public.learning_progress),'3','空学习者数组仍默认让上传者加入');
select public.space_save_question(:'S',:'B','dddddddd-0000-4000-8000-000000000203','有答案','允许编辑原本已确认的同名异题',null,1,gen_random_uuid());
select public.space_save_question(:'S',:'A',:'Q','有答案','编辑后的答案','语雀',1,gen_random_uuid());
select tests.throws(format('select public.space_confirm_import(%L,%L,gen_random_uuid(),''[{"id":"dddddddd-0000-4000-8000-000000000201","title":"有答案","answer_markdown":"过时答案","action":"update","expected_version":1}]''::jsonb,array[]::uuid[])',:'S',:'A'),'CONFLICT','预览版本过期不能覆盖答案');
select tests.eq((select answer_markdown from public.questions where id=:'Q'),'编辑后的答案','版本冲突完整回滚');
-- 评价完整请求内容幂等，跨日仍返回旧回执。
select tests.progress_version(:'A',:'Q') as pv \gset
select gen_random_uuid() as request \gset
select public.space_submit(:'S',:'A',:'Q','mastered','2026-12-04',:pv,2,:'request') as reviewed \gset
select tests.ok(public.space_submit(:'S',:'A',:'Q','mastered','2026-12-04',:pv,2,:'request')=:'reviewed'::jsonb,'评价重复提交只计一次');
select tests.throws(format('select public.space_submit(%L,%L,%L,''unmastered'',''2026-12-04'',%s,2,%L)',:'S',:'A',:'Q',:pv,:'request'),'REQUEST_MISMATCH','同请求不可改评价');
select tests.throws(format('select public.space_submit(%L,%L,%L,''mastered'',''2026-12-05'',%s,2,%L)',:'S',:'A',:'Q',:pv,:'request'),'REQUEST_MISMATCH','同请求不可改日期');
select tests.use_today('2026-12-05');
select tests.ok(public.space_submit(:'S',:'A',:'Q','mastered','2026-12-04',:pv,2,:'request')=:'reviewed'::jsonb,'跨日重试原请求返回原回执');
select tests.eq((select count(*)::text from public.review_records),'1','重试无重复记录');
reset role;
rollback;
