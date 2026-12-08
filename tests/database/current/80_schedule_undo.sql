\set S 'cccccccc-0000-4000-8000-000000000001'
\set B 'cccccccc-0000-4000-8000-000000000002'
\set R 'aaaaaaaa-0000-4000-8000-000000000001'
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.space_save_schedule(:'S',:'R','dddddddd-0000-4000-8000-000000000099','阅读','2026-12-08 10:00+08','2026-12-08 11:00+08',:'R',null,'eeeeeeee-0000-4000-8000-000000000091');
select public.space_delete_schedule(:'S',:'R','dddddddd-0000-4000-8000-000000000099',1,'eeeeeeee-0000-4000-8000-000000000092');
select tests.throws(format('select public.space_restore_deleted_schedule(%L::uuid,%L::uuid,%L::uuid,gen_random_uuid())',:'B',:'R','eeeeeeee-0000-4000-8000-000000000092'),'FORBIDDEN','不能跨空间恢复记录');
select tests.eq(public.space_restore_deleted_schedule(:'S',:'R','eeeeeeee-0000-4000-8000-000000000092','eeeeeeee-0000-4000-8000-000000000093')->>'title','阅读','恢复删除的记录');
select tests.eq(public.space_restore_deleted_schedule(:'S',:'R','eeeeeeee-0000-4000-8000-000000000092','eeeeeeee-0000-4000-8000-000000000093')->>'version','2','相同请求可重试');
select tests.throws(format('select public.space_restore_deleted_schedule(%L::uuid,%L::uuid,%L::uuid,gen_random_uuid())',:'S',:'R','eeeeeeee-0000-4000-8000-000000000092'),'CONFLICT','删除只能撤销一次');
rollback;
