-- 题库、批量导入和日程共用空间授权与幂等回执。
create function app.question_json(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select to_jsonb(q)||jsonb_build_object('uploaded_by',coalesce((select jsonb_agg(u.role_id order by u.role_id)
    from public.question_uploads u where u.question_id=q.id),'[]'::jsonb)) from public.questions q where q.id=p_id;
$$;
create function app.title_key(p_title text) returns text
language sql immutable set search_path='' as $$ select lower(btrim(regexp_replace(p_title,'\s+',' ','g'))) $$;

create function public.space_library(p_space uuid,p_source uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$ declare result jsonb; begin
  perform app.assert_space(p_space,p_source);
  select coalesce(jsonb_agg(app.question_json(q.id) order by q.title,q.id),'[]'::jsonb) into result
  from public.questions q where q.space_id=p_space and (p_source is null or exists(
    select 1 from public.question_uploads u where u.question_id=q.id and u.role_id=p_source));
  return result;
end $$;

create function public.space_save_question(p_space uuid,p_uploader uuid,p_id uuid,p_title text,p_answer text,p_source text,
 p_expected_version integer,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare payload jsonb; result jsonb; q public.questions;
begin
  perform app.assert_space(p_space,p_uploader);
  if p_uploader is null or p_id is null or p_title is null or btrim(p_title)='' then raise exception 'INVALID_ARGUMENT: 请输入题目'; end if;
  payload:=jsonb_build_object('op','question','uploader',p_uploader,'id',p_id,'title',p_title,'answer',p_answer,'source',p_source,'version',p_expected_version);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('imports:'||p_space::text,0));
  select * into q from public.questions where id=p_id for update;
  if found then
    if q.space_id<>p_space then raise exception 'FORBIDDEN' using errcode='42501'; end if;
    if q.version is distinct from p_expected_version then raise exception 'CONFLICT: 题目已被修改'; end if;
    update public.questions set title=btrim(p_title),answer_markdown=coalesce(p_answer,''),source=nullif(btrim(p_source),''),version=version+1,updated_at=now() where id=p_id;
  else
    if p_expected_version is not null then raise exception 'CONFLICT: 题目不存在'; end if;
    if exists(select 1 from public.questions where space_id=p_space and app.title_key(title)=app.title_key(p_title)) then
      raise exception 'DUPLICATE: 同名题已存在，请复用或在导入预览中明确保存为异题';
    end if;
    insert into public.questions(space_id,id,title,answer_markdown,source) values(p_space,p_id,btrim(p_title),coalesce(p_answer,''),nullif(btrim(p_source),''));
  end if;
  insert into public.question_uploads(space_id,role_id,question_id) values(p_space,p_uploader,p_id) on conflict do nothing;
  return app.receipt(p_space,p_request_id,payload,app.question_json(p_id));
end $$;

create function app.mark_roles(p_space uuid,p_roles uuid[],p_questions uuid[],p_skip_empty boolean default false) returns integer
language plpgsql security definer set search_path='' as $$ declare n integer; begin
  if p_roles is null or p_questions is null then raise exception 'INVALID_ARGUMENT'; end if;
  if exists(select 1 from unnest(p_roles) r where r is null or not exists(select 1 from public.members where space_id=p_space and id=r)) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if exists(select 1 from unnest(p_questions) x where x is null or not exists(select 1 from public.questions where space_id=p_space and id=x)) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if not p_skip_empty and exists(select 1 from public.questions where id=any(p_questions) and btrim(answer_markdown)='') then raise exception 'ANSWER_MISSING: 请先补充答案'; end if;
  insert into public.learning_progress(space_id,learner_id,question_id,first_learned_on,due_date)
    select distinct p_space,r,q.id,app.business_today(),app.business_today()
    from unnest(p_roles) r cross join public.questions q
    where q.id=any(p_questions) and btrim(q.answer_markdown)<>''
    order by r,q.id on conflict(learner_id,question_id) do nothing;
  get diagnostics n=row_count; return n;
end $$;
create function public.space_mark_learned(p_space uuid,p_role uuid,p_question_ids uuid[],p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$ declare payload jsonb; result jsonb; n integer; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED'; end if;
  payload:=jsonb_build_object('op','learn','role',p_role,'questions',p_question_ids);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  n:=app.mark_roles(p_space,array[p_role],p_question_ids);
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('count',n));
end $$;

create function public.space_confirm_import(p_space uuid,p_uploader uuid,p_batch_id uuid,p_items jsonb,p_learners uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare payload jsonb; result jsonb; item jsonb; qid uuid; q public.questions; action text; ids uuid[]:='{}'; learned integer;
begin
  perform app.assert_space(p_space,p_uploader);
  if p_uploader is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 or p_learners is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','import','uploader',p_uploader,'items',p_items,'learners',p_learners);
  result:=app.replay(p_space,p_batch_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('imports:'||p_space::text,0));
  for item in select value from jsonb_array_elements(p_items) loop
    qid:=(item->>'id')::uuid; action:=item->>'action';
    if qid is null or action is null or action not in ('create','reuse','update') or nullif(btrim(item->>'title'),'') is null then raise exception 'INVALID_ARGUMENT: 导入项缺少题目'; end if;
    select * into q from public.questions where id=qid for update;
    if action='create' then
      if found then raise exception 'CONFLICT: 题目 ID 已存在'; end if;
      if exists(select 1 from public.questions where space_id=p_space and app.title_key(title)=app.title_key(item->>'title'))
         and not coalesce((item->>'allow_duplicate')::boolean,false) then raise exception 'DUPLICATE: 请明确选择同名题处理方式'; end if;
      insert into public.questions(space_id,id,title,answer_markdown,source) values(p_space,qid,btrim(item->>'title'),coalesce(item->>'answer_markdown',''),nullif(btrim(item->>'source'),''));
    else
      if not found or q.space_id<>p_space then raise exception 'FORBIDDEN: 题目不属于该空间' using errcode='42501'; end if;
      if q.version is distinct from (item->>'expected_version')::integer then raise exception 'CONFLICT: 预览后题目已修改'; end if;
      if action='update' then
        update public.questions set title=btrim(item->>'title'),answer_markdown=coalesce(item->>'answer_markdown',''),
          source=nullif(btrim(item->>'source'),''),version=version+1,updated_at=now() where id=qid;
      end if;
    end if;
    insert into public.question_uploads(space_id,role_id,question_id) values(p_space,p_uploader,qid) on conflict do nothing;
    ids:=array_append(ids,qid);
  end loop;
  learned:=app.mark_roles(p_space,p_learners,ids,true);
  return app.receipt(p_space,p_batch_id,payload,jsonb_build_object('count',cardinality(ids),'learned_count',learned));
end $$;

create function public.space_schedules(p_space uuid,p_start timestamptz,p_end timestamptz) returns jsonb
language plpgsql stable security definer set search_path='' as $$ declare result jsonb; begin
  perform app.assert_space(p_space);
  if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>interval '400 days' then raise exception 'INVALID_ARGUMENT: 时间窗无效'; end if;
  select coalesce(jsonb_agg(to_jsonb(s) order by s.starts_at,s.id),'[]'::jsonb) into result from public.schedules s
    where s.space_id=p_space and s.starts_at<p_end and s.ends_at>p_start;
  return result;
end $$;
create function public.space_save_schedule(p_space uuid,p_role uuid,p_id uuid,p_title text,p_start timestamptz,p_end timestamptz,
 p_participants uuid[],p_expected_version integer,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$ declare s public.schedules; payload jsonb; result jsonb; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null or p_id is null or p_title is null or btrim(p_title)='' or p_start is null or p_end is null or p_end<=p_start
    or p_participants is null or cardinality(p_participants) not between 1 and 2 then raise exception 'INVALID_ARGUMENT: 请检查日程时间与参与人'; end if;
  payload:=jsonb_build_object('op','schedule','role',p_role,'id',p_id,'title',p_title,'start',p_start,'end',p_end,'participants',p_participants,'version',p_expected_version);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('schedule:'||p_id::text,0));
  select * into s from public.schedules where id=p_id for update;
  if found then
    if s.space_id<>p_space or not(p_role=any(s.participant_ids)) then raise exception 'FORBIDDEN: 当前角色不能修改该日程' using errcode='42501'; end if;
    if s.version is distinct from p_expected_version then raise exception 'CONFLICT: 日程已修改'; end if;
    update public.schedules set title=btrim(p_title),starts_at=p_start,ends_at=p_end,participant_ids=p_participants,
      version=version+1,updated_at=now() where id=p_id returning * into s;
  else
    if p_expected_version is not null then raise exception 'CONFLICT: 日程已删除'; end if;
    if not(p_role=any(p_participants)) then raise exception 'FORBIDDEN: 新建日程须含当前角色' using errcode='42501'; end if;
    insert into public.schedules(space_id,id,title,starts_at,ends_at,participant_ids,created_by)
      values(p_space,p_id,btrim(p_title),p_start,p_end,p_participants,p_role) returning * into s;
  end if;
  return app.receipt(p_space,p_request_id,payload,to_jsonb(s));
end $$;
create function public.space_delete_schedule(p_space uuid,p_role uuid,p_id uuid,p_expected_version integer,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$ declare s public.schedules; payload jsonb; result jsonb; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED'; end if;
  payload:=jsonb_build_object('op','delete_schedule','role',p_role,'id',p_id,'version',p_expected_version);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('schedule:'||p_id::text,0));
  select * into s from public.schedules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND: 日程已删除'; end if;
  if s.space_id<>p_space or not(p_role=any(s.participant_ids)) then raise exception 'FORBIDDEN: 当前角色不能删除该日程' using errcode='42501'; end if;
  if s.version is distinct from p_expected_version then raise exception 'CONFLICT: 日程已修改'; end if;
  delete from public.schedules where id=p_id;
  return app.receipt(p_space,p_request_id,payload,'{"deleted":true}'::jsonb);
end $$;
revoke all on function app.question_json(uuid),app.title_key(text),app.mark_roles(uuid,uuid[],uuid[],boolean) from public,anon,authenticated;
revoke all on function public.space_library(uuid,uuid),public.space_save_question(uuid,uuid,uuid,text,text,text,integer,uuid),
 public.space_mark_learned(uuid,uuid,uuid[],uuid),public.space_confirm_import(uuid,uuid,uuid,jsonb,uuid[]),
 public.space_schedules(uuid,timestamptz,timestamptz),public.space_save_schedule(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid[],integer,uuid),
 public.space_delete_schedule(uuid,uuid,uuid,integer,uuid) from public,anon;
grant execute on function public.space_library(uuid,uuid),public.space_save_question(uuid,uuid,uuid,text,text,text,integer,uuid),
 public.space_mark_learned(uuid,uuid,uuid[],uuid),public.space_confirm_import(uuid,uuid,uuid,jsonb,uuid[]),
 public.space_schedules(uuid,timestamptz,timestamptz),public.space_save_schedule(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid[],integer,uuid),
 public.space_delete_schedule(uuid,uuid,uuid,integer,uuid) to authenticated;
