\set S 'cccccccc-0000-4000-8000-000000000001'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set B 'aaaaaaaa-0000-4000-8000-000000000002'
\set E 'ffffffff-0000-4000-8000-000000000001'
\set P 'ffffffff-0000-4000-8000-000000000002'
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.space_save_schedule(:'S',:'A',:'E','共同日程','2026-12-04T19:40+08','2026-12-04T20:10+08',array[:'A',:'B']::uuid[],null,gen_random_uuid());
select public.space_save_schedule(:'S',:'B',:'E','共同日程改期','2026-12-04T20:00+08','2026-12-04T20:30+08',array[:'A',:'B']::uuid[],1,gen_random_uuid());
select tests.eq(jsonb_array_length(public.space_schedules(:'S','2026-12-04T00:00+08','2026-12-05T00:00+08'))::text,'1','共同日程改期仍只有一条');
select tests.eq((select version::text from public.schedules where id=:'E'),'2','改期递增版本');
select tests.throws(format('select public.space_save_schedule(%L,%L,%L,''过时修改'',''2026-12-04T20:00+08'',''2026-12-04T20:30+08'',array[%L,%L]::uuid[],1,gen_random_uuid())',:'S',:'A',:'E',:'A',:'B'),'CONFLICT','日程过期版本被拒');
select public.space_save_schedule(:'S',:'A',:'P','个人日程','2026-12-04T19:00+08','2026-12-04T19:30+08',array[:'A']::uuid[],null,gen_random_uuid());
select tests.throws(format('select public.space_delete_schedule(%L,%L,%L,1,gen_random_uuid())',:'S',:'B',:'P'),'FORBIDDEN','当前角色不能删除另一角色个人日程');
select tests.throws(format('select public.space_save_schedule(%L,%L,gen_random_uuid(),''错误时间'',''2026-12-04T20:00+08'',''2026-12-04T19:30+08'',array[%L]::uuid[],null,gen_random_uuid())',:'S',:'A',:'A'),'INVALID_ARGUMENT','结束必须晚于开始');
select tests.throws(format('select public.space_save_schedule(%L,%L,gen_random_uuid(),''跨空间参与'',''2026-12-04T20:00+08'',''2026-12-04T20:30+08'',array[%L,''bbbbbbbb-0000-4000-8000-000000000001'']::uuid[],null,gen_random_uuid())',:'S',:'A',:'A'),'INVALID_PARTICIPANTS','参与者不能跨空间');
select gen_random_uuid() as req \gset
select public.space_delete_schedule(:'S',:'B',:'E',2,:'req');
select tests.eq(public.space_delete_schedule(:'S',:'B',:'E',2,:'req')->>'deleted','true','删除成功但响应丢失可安全重试');
select tests.eq((select count(*)::text from public.learning_progress),'0','建改删日程不创建学习进度');
reset role;
rollback;
