\set S 'cccccccc-0000-4000-8000-000000000001'
\set C 'aaaaaaaa-0000-4000-8000-000000000003'
\set OTHER 'bbbbbbbb-0000-4000-8000-000000000001'
\set Q 'dddddddd-0000-4000-8000-000000000601'
begin;
select tests.use_today('2026-12-04');
insert into public.members(id,space_id,nickname,color) values(:'C',:'S','第三位','#446b9b');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select tests.eq(jsonb_array_length(public.space_open('test-space-a-private-link-1234567890')->'members')::text,'3','三成员空间正常打开');
select public.space_save_question(:'S',:'C',:'Q','第三成员的题','',null,null,gen_random_uuid(),array['操作系统']);
select tests.eq(tests.pending(:'S',:'C',null),'1','第三成员可正常读写学习清单');
select tests.eq(tests.review(:'S',:'C',:'Q','mastered')->>'due_date','2026-12-05','第三成员空答案可评价');
select tests.throws(format('select public.space_tags(%L)', 'cccccccc-0000-4000-8000-000000000002'),'FORBIDDEN','标签接口不跨空间');
select tests.throws(format('select public.space_mark_learned(%L,%L,array[%L]::uuid[],gen_random_uuid())',:'S',:'OTHER',:'Q'),'FORBIDDEN','学习关系不跨空间成员');
select tests.throws(format('insert into public.trial_states(space_id,role_id,question_id) values(%L,%L,%L)',:'S',:'C',:'Q'),'permission denied','不能直接写试答状态');
select tests.throws(format('insert into public.tags(space_id,name) values(%L,''绕过'')',:'S'),'permission denied','不能直接写标签');
select tests.throws(format('select public.admin_add_member(%L,''越权'')',:'S'),'permission denied','成员维护仅维护端可用');
select tests.eq((select count(*)::text from public.tags),'1','新标签RLS只显示本空间');
reset role;
rollback;
