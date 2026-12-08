\set S 'cccccccc-0000-4000-8000-000000000001'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set TOKEN '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.space_create_note_connection(:'S',:'A','obsidian','测试连接',:'TOKEN',gen_random_uuid())->>'id' as cid \gset
select tests.eq(jsonb_array_length(public.space_note_connections(:'S'))::text,'1','连接绑定到空间且可列出');
set local role anon;
select tests.throws('select * from public.note_connections','permission denied','插件不能读取连接凭据表');
select tests.throws('select public.space_library(''cccccccc-0000-4000-8000-000000000001'',null)','permission denied','连接不能读取整个题库');
select jsonb_build_array(jsonb_build_object('namespace','vault','document_key','stable-note-id','item_key','root','title','来源原题','answer_markdown','原答案','source_url','obsidian://open?vault=test&file=note','base_revision',null)) as items \gset
select gen_random_uuid() as rid \gset
select public.note_receive(:'TOKEN',:'rid',:'items') as receipt \gset
select tests.eq(:'receipt'::jsonb->'items'->0->>'status','created','首次发送创建题目');
select tests.ok(public.note_receive(:'TOKEN',:'rid',:'items')=:'receipt'::jsonb,'重试返回相同回执');
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'items')->'items'->0->>'status','unchanged','再次点击发送不重复创建');
select :'receipt'::jsonb->'items'->0->>'question_id' as qid \gset
select jsonb_set(jsonb_set(jsonb_set(:'items'::jsonb,'{0,title}','"来源改名"'),'{0,answer_markdown}','"源笔记修改"'),'{0,base_revision}','1') as changed \gset
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'changed')->'items'->0->>'status','updated','按固定编号识别改名并更新');
set local role authenticated;
select public.space_save_question(:'S',:'A',:'qid','来源改名','系统修改',null,2,gen_random_uuid());
set local role anon;
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'changed')->'items'->0->>'status','unchanged','源未变时保留系统修改');
select jsonb_set(jsonb_set(:'changed'::jsonb,'{0,answer_markdown}','"源再次修改"'),'{0,base_revision}','2') as conflicted \gset
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'conflicted')->'items'->0->>'status','conflict','两边修改产生冲突');
set local role authenticated;
select public.space_note_conflicts(:'S')->0->>'id' as conflict \gset
select public.space_note_conflicts(:'S')->0->>'question_version' as conflict_v \gset
select public.space_resolve_note_conflict(:'S',:'conflict','system',:'conflict_v',gen_random_uuid());
select tests.eq(public.space_library(:'S',null)->0->>'answer_markdown','系统修改','选择保留系统版本');
select tests.eq(public.space_library(:'S',null)->0->'learning_states'->0->>'stage','1','更新不重置或重复建立进度');
set local role anon;
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'conflicted')->'items'->0->>'status','unchanged','确认冲突后同内容不再反复提示');
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'changed')->'items'->0->>'status','stale','旧设备版本不能覆盖新来源');
set local role authenticated;
select public.space_note_conflicts(:'S')->0->>'id' as conflict \gset
select public.space_note_conflicts(:'S')->0->>'question_version' as conflict_v \gset
select public.space_resolve_note_conflict(:'S',:'conflict','system',:'conflict_v',gen_random_uuid());
set local role anon;
select jsonb_set(:'items'::jsonb,'{0,document_key}','"second-note"') as second \gset
-- This title is now different; force a same-title candidate.
select jsonb_set(:'second'::jsonb,'{0,title}','"来源改名"') as second \gset
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'second')->'items'->0->>'status','duplicate','同名不同来源不静默合并');
set local role authenticated;
select public.space_note_conflicts(:'S')->0->>'id' as conflict \gset
select public.space_note_conflicts(:'S')->0->>'question_version' as conflict_v \gset
select public.space_resolve_note_conflict(:'S',:'conflict','separate',:'conflict_v',gen_random_uuid());
select tests.eq(jsonb_array_length(public.space_library(:'S',null))::text,'2','明确作为异题保存');
select public.space_revoke_note_connection(:'S',:'cid');
set local role anon;
select tests.throws(format('select public.note_receive(%L,gen_random_uuid(),%L::jsonb)',:'TOKEN',:'items'),'UNAUTHORIZED','解除连接立即拒绝发送');
reset role;
insert into storage.objects(bucket_id,name) values('note-assets',:'S'||'/'||repeat('a',64)),('note-assets','cccccccc-0000-4000-8000-000000000002/'||repeat('b',64));
set local role authenticated;
select tests.eq((select count(*)::text from storage.objects),'1','图片权限只允许本空间');
select tests.throws('insert into storage.objects(bucket_id,name) values(''note-assets'',''fake'')','permission denied','网页不能绕过连接直接写图片');
reset role;
rollback;
