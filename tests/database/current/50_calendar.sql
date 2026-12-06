-- 单成员时间记录：先开始即落库、结束更新同一条、每位成员最多一条进行中，
-- 空间内任意角色都能代记/编辑/删除，跨空间严格隔离。日程不影响学习。
\set S 'cccccccc-0000-4000-8000-000000000001'
\set S2 'cccccccc-0000-4000-8000-000000000002'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set B 'aaaaaaaa-0000-4000-8000-000000000002'
\set C 'aaaaaaaa-0000-4000-8000-000000000003'
\set X 'bbbbbbbb-0000-4000-8000-000000000001'
\set R1 'eeeeeeee-0000-4000-8000-000000000001'
\set R2 'eeeeeeee-0000-4000-8000-000000000002'
\set R3 'eeeeeeee-0000-4000-8000-000000000003'
\set R4 'eeeeeeee-0000-4000-8000-000000000004'
\set RB 'eeeeeeee-0000-4000-8000-00000000000b'
begin;
-- 管理员补第三位成员（空间不再固定两人），并放一条空间B 的记录用于跨空间隔离断言。
insert into public.members(id,space_id,nickname,color) values (:'C',:'S','小周','#3366ff');
insert into public.schedules(id,space_id,title,starts_at,ends_at,member_id,created_by)
  values (:'RB',:'S2','空间B记录','2026-12-06T09:00+08','2026-12-06T09:30+08',:'X',:'X');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);

-- 先开始：标题可空、ends_at 为空，立即落库
select public.space_save_schedule(:'S',:'A',:'R1','','2026-12-06T09:00+08',null,:'A',null,gen_random_uuid());
select tests.eq((select ends_at is null from public.schedules where id=:'R1')::text,'true','先开始立即保存为进行中');
select tests.eq((select title from public.schedules where id=:'R1'),'','标题允许为空');
select tests.eq((select member_id::text from public.schedules where id=:'R1'),:'A','每条记录只归一位成员');
select tests.eq((select version::text from public.schedules where id=:'R1'),'1','新建记录版本从 1 开始');
select tests.eq(jsonb_array_length(public.space_schedules(:'S','2026-12-06T09:10+08','2026-12-06T09:20+08'))::text,'1','进行中的记录与窗口相交仍然可查到');

-- 两台设备同时开始：第二次必须被拒，不能覆盖原记录，也不能自动结束原记录
select tests.throws(format('select public.space_save_schedule(%L,%L,%L,''重复开始'',''2026-12-06T09:30+08'',null,%L,null,gen_random_uuid())',:'S',:'B',:'R2',:'A'),'ALREADY_RUNNING','同一成员第二次开始被清晰拒绝');
select tests.eq((select count(*)::text from public.schedules where space_id=:'S' and member_id=:'A' and ends_at is null),'1','进行中的记录没有被覆盖');
select tests.eq((select version::text from public.schedules where id=:'R1'),'1','被拒的第二次开始不改原记录版本');
select tests.eq((select count(*)::text from public.schedules where id=:'R2'),'0','被拒的开始没有留下新行');
select tests.eq((select starts_at = '2026-12-06T09:00+08'::timestamptz from public.schedules where id=:'R1')::text,'true','被拒的第二次开始不改原开始时间');

-- 空间内任意角色都能代记/编辑任一成员记录；创建者只作审计
select public.space_save_schedule(:'S',:'B',:'R1','代记标题','2026-12-06T09:05+08',null,:'A',1,gen_random_uuid());
select tests.eq((select title from public.schedules where id=:'R1'),'代记标题','另一角色可代记任一成员记录');
select tests.eq((select created_by::text from public.schedules where id=:'R1'),:'A','创建者仍是审计人而非归属限制');
select tests.eq((select version::text from public.schedules where id=:'R1'),'2','代记递增版本');

-- 第三位成员能创建、读取、被代改记录
select public.space_save_schedule(:'S',:'C',:'R3','','2026-12-06T10:00+08','2026-12-06T10:30+08',:'C',null,gen_random_uuid());
select tests.eq((select member_id::text from public.schedules where id=:'R3'),:'C','第三位成员可以创建记录');
select tests.eq((select count(*)::text from jsonb_array_elements(public.space_schedules(:'S','2026-12-06T10:00+08','2026-12-06T11:00+08')) e where e->>'member_id'=:'C'),'1','默认查询包含第三位成员记录');
select public.space_save_schedule(:'S',:'B',:'R3','小周默写','2026-12-06T10:00+08','2026-12-06T10:40+08',:'C',1,gen_random_uuid());
select tests.eq((select version::text from public.schedules where id=:'R3'),'2','任意角色可修改第三位成员记录');

-- 结束更新同一条：补 ends_at，版本递增；结束后才能再次开始
select public.space_save_schedule(:'S',:'B',:'R1','背题','2026-12-06T09:05+08','2026-12-06T09:35+08',:'A',2,gen_random_uuid());
select tests.eq((select count(*)::text from public.schedules where id=:'R1'),'1','结束更新同一条记录');
select tests.eq((select version::text from public.schedules where id=:'R1'),'3','结束递增版本');
select tests.eq((select ends_at is not null from public.schedules where id=:'R1')::text,'true','结束后不再进行中');
select public.space_save_schedule(:'S',:'A',:'R4','','2026-12-06T11:00+08',null,:'A',null,gen_random_uuid());
select tests.eq((select count(*)::text from public.schedules where space_id=:'S' and member_id=:'A' and ends_at is null),'1','结束后可以重新开始');

-- 各成员时间可以重叠：另一位成员同一时段也能进行中
select public.space_save_schedule(:'S',:'A',gen_random_uuid(),'','2026-12-06T11:00+08',null,:'C',null,gen_random_uuid());
select tests.eq((select count(*)::text from public.schedules where space_id=:'S' and ends_at is null),'2','不同成员的进行中记录可以重叠');

-- 参数与空间边界
select tests.throws(format('select public.space_save_schedule(%L,%L,gen_random_uuid(),''倒序'',''2026-12-06T11:00+08'',''2026-12-06T10:00+08'',%L,null,gen_random_uuid())',:'S',:'A',:'A'),'INVALID_ARGUMENT','结束必须晚于开始');
select tests.throws(format('select public.space_save_schedule(%L,%L,gen_random_uuid(),''跨空间成员'',''2026-12-06T11:00+08'',null,%L,null,gen_random_uuid())',:'S',:'A',:'X'),'FORBIDDEN','归属成员不能跨空间');
select tests.throws(format('select public.space_save_schedule(%L,%L,%L,''跨空间记录'',''2026-12-06T09:00+08'',''2026-12-06T09:30+08'',%L,1,gen_random_uuid())',:'S',:'A',:'RB',:'A'),'FORBIDDEN','不能修改其他空间的记录');
select tests.throws(format('select public.space_delete_schedule(%L,%L,%L,1,gen_random_uuid())',:'S',:'A',:'RB'),'FORBIDDEN','不能删除其他空间的记录');
select tests.eq((select count(*)::text from jsonb_array_elements(public.space_schedules(:'S','2026-12-06T00:00+08','2026-12-07T00:00+08')) e where e->>'id'=:'RB'),'0','其他空间记录不会出现在本空间查询里');

-- 版本冲突与幂等：同请求重试、请求 ID 改内容
select tests.throws(format('select public.space_save_schedule(%L,%L,%L,''过时修改'',''2026-12-06T09:05+08'',''2026-12-06T09:35+08'',%L,2,gen_random_uuid())',:'S',:'A',:'R1',:'A'),'CONFLICT','过期版本被拒');
select gen_random_uuid() as req \gset
select public.space_save_schedule(:'S',:'A',:'R3','幂等标题','2026-12-06T10:00+08','2026-12-06T10:40+08',:'C',2,:'req');
select tests.eq(public.space_save_schedule(:'S',:'A',:'R3','幂等标题','2026-12-06T10:00+08','2026-12-06T10:40+08',:'C',2,:'req')->>'version','3','同请求重试返回同一结果');
select tests.eq((select count(*)::text from public.schedules where id=:'R3'),'1','同请求重试不重复写入');
select tests.throws(format('select public.space_save_schedule(%L,%L,%L,''改了内容'',''2026-12-06T10:00+08'',''2026-12-06T10:40+08'',%L,2,%L)',:'S',:'A',:'R3',:'C',:'req'),'REQUEST_MISMATCH','同一请求 ID 改内容被拒');

-- 删除：任何角色都能删任一成员记录，响应丢失可安全重试
select gen_random_uuid() as del \gset
select public.space_delete_schedule(:'S',:'B',:'R3',3,:'del');
select tests.eq(public.space_delete_schedule(:'S',:'B',:'R3',3,:'del')->>'deleted','true','删除响应丢失可安全重试');
select tests.eq((select count(*)::text from public.schedules where id=:'R3'),'0','删除后记录不再存在');
select tests.throws(format('select public.space_delete_schedule(%L,%L,%L,1,gen_random_uuid())',:'S',:'A',:'R3'),'NOT_FOUND','重复删除给出明确结果');

reset role;
-- 结构演进：旧参与人数组下线，单成员归属与历史来源列就绪，旧签名不可再绕过
select tests.eq((select count(*)::text from information_schema.columns where table_schema='public' and table_name='schedules' and column_name='participant_ids'),'0','旧参与人数组列已移除');
select tests.eq((select count(*)::text from information_schema.columns where table_schema='public' and table_name='schedules' and column_name in ('member_id','legacy_schedule_id')),'2','单成员归属与历史来源列已就绪');
select tests.eq((select count(*)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='space_save_schedule'),'1','旧带参与人的保存签名已下线');
select tests.eq(has_function_privilege('anon','public.space_save_schedule(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer,uuid)','execute')::text,'false','anon 不能调用保存');
select tests.eq(has_function_privilege('authenticated','public.space_save_schedule(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer,uuid)','execute')::text,'true','authenticated 可调用保存');
select tests.eq(has_function_privilege('authenticated','app.schedule_json(public.schedules)','execute')::text,'false','内部 helper 不对客户端开放');
-- DDL 兜底：即使绕过 RPC 也不能出现两条进行中或倒序的完整记录
select tests.throws(format('insert into public.schedules(space_id,title,starts_at,ends_at,member_id,created_by) values(%L,''绕过'',''2026-12-06T12:00+08'',null,%L,%L)',:'S',:'A',:'A'),'schedules_one_running_per_member_idx','同一成员最多一条进行中由唯一索引兜底');
select tests.throws(format('insert into public.schedules(space_id,title,starts_at,ends_at,member_id,created_by) values(%L,''倒序'',''2026-12-06T12:00+08'',''2026-12-06T11:00+08'',%L,%L)',:'S',:'C',:'C'),'schedules_time_order','完整记录结束必须晚于开始');

select tests.eq((select count(*)::text from public.learning_progress),'0','时间记录不创建学习进度');
rollback;