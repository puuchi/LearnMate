\set S 'cccccccc-0000-4000-8000-000000000001'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set Q 'dddddddd-0000-4000-8000-000000000701'
begin;
select tests.use_today('2026-12-03');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.space_save_question(:'S',:'A',:'Q','最后有效评价','',null,null,gen_random_uuid());
select tests.review(:'S',:'A',:'Q','mastered');
reset role;
update public.learning_progress set stage=4,due_date='2026-12-04' where learner_id=:'A' and question_id=:'Q';
select tests.use_today('2026-12-04');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select tests.review(:'S',:'A',:'Q','unmastered') as failed \gset
select tests.eq(tests.item(:'S',:'A',null,:'Q','stage'),'3','第4档失败退到第3档');
select tests.eq(tests.item(:'S',:'A',null,:'Q','due_date'),'2026-12-05','失败次日巩固');
select public.space_again(:'S',:'A',:'Q',true,'2026-12-04',tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',null,:'Q','pending'),'false','本题留待再问不在普通随机候选，其他题不受影响');
select tests.review(:'S',:'A',:'Q','mastered') as success \gset
select tests.eq(tests.item(:'S',:'A',null,:'Q','stage'),'5','同日最后掌握从第4档起点升至第5档');
select tests.eq(:'success'::jsonb->>'due_date','2026-12-19','第5档15天，不保留中间失败的次日安排');
select public.space_undo(:'S',:'A',(:'success'::jsonb->>'record_id')::uuid,tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',null,:'Q','stage'),'3','撤销掌握恢复最后有效失败');
select tests.eq(tests.item(:'S',:'A',null,:'Q','due_date'),'2026-12-05','撤销后恢复次日巩固');
select public.space_undo(:'S',:'A',(:'failed'::jsonb->>'record_id')::uuid,tests.progress_version(:'A',:'Q'),gen_random_uuid());
select tests.eq(tests.item(:'S',:'A',null,:'Q','stage'),'4','当天全部撤销恢复原始档位');
select tests.eq(tests.item(:'S',:'A',null,:'Q','due_date'),'2026-12-04','当天全部撤销恢复当天待做');
reset role;
rollback;
