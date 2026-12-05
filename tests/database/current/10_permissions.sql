\set S 'cccccccc-0000-4000-8000-000000000001'
\set B 'cccccccc-0000-4000-8000-000000000002'
\set R 'aaaaaaaa-0000-4000-8000-000000000001'
begin;
select tests.use_today('2026-12-04');
set local role anon;
select tests.throws('select * from public.members',null,'无会话不能读取角色');
select tests.throws('select public.space_open(''test-space-a-private-link-1234567890'')',null,'无会话不能兑换链接');
reset role;
delete from public.space_sessions where session_id='11111111-1111-4111-8111-111111111111';
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select tests.throws(format('select public.space_context(%L::uuid)',:'S'),'FORBIDDEN','未授权会话不能恢复空间');
select tests.throws('select public.space_open(''this-is-an-invalid-key-with-enough-length'')','INVALID_LINK','错误链接被拒');
select tests.eq(public.space_open('test-space-a-private-link-1234567890')->>'id',:'S','私密链接授予指定空间');
select tests.eq((select count(*)::text from public.members),'2','RLS只显示该空间两个角色');
select tests.throws(format('select public.space_library(%L::uuid,null)',:'B'),'FORBIDDEN','不能读取另一个空间');
select tests.throws(format('select public.space_today(%L::uuid,%L::uuid,''bbbbbbbb-0000-4000-8000-000000000001'')',:'S',:'R'),'FORBIDDEN','不能跨空间取来源角色');
select tests.throws('insert into public.questions(title,answer_markdown) values(''越权'',''答案'')',null,'客户端不能直接写表');
select tests.throws(format('select public.get_today(%L::uuid)',:'R'),null,'旧接口已撤权');
select tests.throws('select * from public.spaces',null,'不暴露空间密钥hash');
select tests.throws('select * from public.space_sessions',null,'不能枚举会话授权');
select tests.throws('select public.admin_create_space(gen_random_uuid(),repeat(''a'',40),''非法'',array[''甲'',''乙''])',null,'客户端不能创建空间');
reset role;
rollback;
