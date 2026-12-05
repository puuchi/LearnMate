-- 仅隔离测试库的时钟；不部署。
create or replace function app.business_today() returns date language sql stable set search_path='' as $$
 select coalesce(nullif(current_setting('app.test_today',true),'')::date,(now() at time zone 'Asia/Shanghai')::date)
$$;
insert into public.spaces(id,title,invite_hash) values
('cccccccc-0000-4000-8000-000000000001','空间A',encode(sha256(convert_to('test-space-a-private-link-1234567890','UTF8')),'hex')),
('cccccccc-0000-4000-8000-000000000002','空间B',encode(sha256(convert_to('test-space-b-private-link-1234567890','UTF8')),'hex'));
insert into public.members(id,space_id,nickname,color) values
('aaaaaaaa-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','小玲','#28594b'),
('aaaaaaaa-0000-4000-8000-000000000002','cccccccc-0000-4000-8000-000000000001','小陈','#9a7652'),
('bbbbbbbb-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000002','另一个角色','#28594b'),
('bbbbbbbb-0000-4000-8000-000000000002','cccccccc-0000-4000-8000-000000000002','另一个搭档','#9a7652');
insert into public.space_sessions(space_id,session_id) values
('cccccccc-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111'),
('cccccccc-0000-4000-8000-000000000001','22222222-2222-4222-8222-222222222222');
create function tests.item(s uuid,r uuid,source uuid,q uuid,f text) returns text language sql stable as $$
 select coalesce((select i->>f from jsonb_array_elements(public.space_today(s,r,source)->'items') i where i->>'question_id'=q::text),'<null>')
$$;
create function tests.pending(s uuid,r uuid,source uuid) returns text language sql stable as $$
 select count(*)::text from jsonb_array_elements(public.space_today(s,r,source)->'items') i where (i->>'pending')::boolean
$$;
create function tests.review(s uuid,r uuid,q uuid,rating text) returns jsonb language plpgsql as $$ declare v int; qv int; begin
 select coalesce((select version from public.learning_progress where learner_id=r and question_id=q),0) into v;
 select version into qv from public.questions where id=q;
 return public.space_submit(s,r,q,rating,app.business_today(),v,qv,gen_random_uuid());
end $$;
-- 日期助手只给测试角色；app.business_today 的测试执行权限也仅出现在本文件。
grant execute on function tests.item(uuid,uuid,uuid,uuid,text),tests.pending(uuid,uuid,uuid),tests.review(uuid,uuid,uuid,text),app.business_today() to authenticated;
