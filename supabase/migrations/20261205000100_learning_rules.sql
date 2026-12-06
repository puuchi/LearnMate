-- 产品规则升级：多成员、显式学习关系、无排期试答、最后有效评价、标签。
-- learning_progress 的存在即正式学习关系；旧进度/评价原样保留，不追溯重算历史。
begin;

-- 不再把人数、姓名或唯一搭档当成权限规则。
drop trigger members_fixed_limit on public.members;
drop function app.members_fixed_limit();
create or replace function public.admin_create_space(p_id uuid,p_key text,p_title text,p_names text[] default array['小玲','小陈']) returns jsonb
language plpgsql security definer set search_path='' as $$
declare h text; s public.spaces; n text; i integer:=0; palette text[]:=array['#28594b','#9a7652','#446b9b','#79579b','#8b6336','#397e78'];
begin
  if p_id is null or p_key is null or length(p_key) not between 32 and 200 or p_names is null or cardinality(p_names)<1
    or exists(select 1 from unnest(p_names) x where x is null or length(btrim(x)) not between 1 and 40) then raise exception 'INVALID_ARGUMENT'; end if;
  h:=encode(sha256(convert_to(p_key,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  select * into s from public.spaces where id=p_id for update;
  if found then
    if s.invite_hash is not null and s.invite_hash<>h then raise exception 'CONFLICT: 空间已有不同密钥'; end if;
    update public.spaces set invite_hash=h,title=p_title where id=p_id;
  else insert into public.spaces(id,title,invite_hash) values(p_id,p_title,h); end if;
  if not exists(select 1 from public.members where space_id=p_id) then
    foreach n in array p_names loop
      i:=i+1;
      insert into public.members(id,space_id,nickname,color) values(gen_random_uuid(),p_id,btrim(n),palette[1+(i-1)%cardinality(palette)]);
    end loop;
  end if;
  return app.context(p_id);
end $$;
create function public.admin_add_member(p_space uuid,p_name text,p_color text default '#446b9b') returns jsonb
language plpgsql security definer set search_path='' as $$ declare m public.members; begin
  perform 1 from public.spaces where id=p_space for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  insert into public.members(id,space_id,nickname,color) values(gen_random_uuid(),p_space,btrim(p_name),p_color) returning * into m;
  return to_jsonb(m);
end $$;
revoke all on function public.admin_add_member(uuid,text,text) from public,anon,authenticated;
grant execute on function public.admin_add_member(uuid,text,text) to service_role;
create or replace function public.space_open(p_key text) returns jsonb
language plpgsql security definer set search_path='' as $$ declare sid uuid; begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED' using errcode='42501'; end if;
  if p_key is null or length(p_key) not between 32 and 200 then raise exception 'INVALID_LINK'; end if;
  select id into sid from public.spaces where invite_hash=encode(sha256(convert_to(p_key,'UTF8')),'hex');
  if sid is null then raise exception 'INVALID_LINK'; end if;
  if not exists(select 1 from public.members where space_id=sid) then raise exception 'CONFIGURATION: 空间尚未配置成员'; end if;
  insert into public.space_sessions(space_id,session_id) values(sid,auth.uid()) on conflict do nothing;
  return app.context(sid);
end $$;

alter table public.review_records add column is_trial boolean not null default false;
create table public.trial_states (
  space_id uuid not null references public.spaces(id),
  role_id uuid not null,
  question_id uuid not null,
  version integer not null default 0 check(version>=0),
  practice_again_on date,
  again_changed_version integer not null default 0,
  primary key(role_id,question_id),
  foreign key(space_id,role_id) references public.members(space_id,id),
  foreign key(space_id,question_id) references public.questions(space_id,id) on delete cascade
);
create table public.tags (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id),
  name text not null check(length(btrim(name)) between 1 and 60),
  unique(space_id,id)
);
create unique index tags_space_name on public.tags(space_id,app.title_key(name));
create table public.question_tags (
  space_id uuid not null references public.spaces(id),
  question_id uuid not null,
  tag_id uuid not null,
  primary key(question_id,tag_id),
  foreign key(space_id,question_id) references public.questions(space_id,id) on delete cascade,
  foreign key(space_id,tag_id) references public.tags(space_id,id) on delete cascade
);
do $$ declare t text; begin
  foreach t in array array['trial_states','tags','question_tags'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public,anon,authenticated',t);
    execute format('grant select on table public.%I to authenticated',t);
    execute format('create policy space_read on public.%I for select to authenticated using(app.can_access(space_id))',t);
    execute format('grant all on table public.%I to service_role',t);
  end loop;
end $$;

create function app.set_question_tags(p_space uuid,p_question uuid,p_tags text[]) returns void
language plpgsql security definer set search_path='' as $$ declare n text; tid uuid; begin
  if p_tags is null then return; end if;
  if cardinality(p_tags)>30 or exists(select 1 from unnest(p_tags) x where x is null or length(btrim(x)) not between 1 and 60) then raise exception 'INVALID_TAGS'; end if;
  if not exists(select 1 from public.questions where id=p_question and space_id=p_space) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  delete from public.question_tags where space_id=p_space and question_id=p_question;
  for n in select distinct btrim(x) from unnest(p_tags) x loop
    insert into public.tags(space_id,name) values(p_space,n) on conflict do nothing;
    select id into tid from public.tags where space_id=p_space and app.title_key(name)=app.title_key(n);
    insert into public.question_tags(space_id,question_id,tag_id) values(p_space,p_question,tid) on conflict do nothing;
  end loop;
  delete from public.tags t where t.space_id=p_space and not exists(select 1 from public.question_tags qt where qt.tag_id=t.id);
end $$;
revoke all on function app.set_question_tags(uuid,uuid,text[]) from public,anon,authenticated;
create or replace function app.question_json(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select to_jsonb(q)||jsonb_build_object(
   'uploaded_by',coalesce((select jsonb_agg(u.role_id order by u.role_id) from public.question_uploads u where u.question_id=q.id),'[]'::jsonb),
   'tags',coalesce((select jsonb_agg(t.name order by t.name) from public.question_tags qt join public.tags t on t.id=qt.tag_id where qt.question_id=q.id),'[]'::jsonb),
   'learning_states',coalesce((select jsonb_agg(jsonb_build_object('role_id',lp.learner_id,'stage',lp.stage,'reinforcement',lp.reinforcement,'due_date',lp.due_date,'version',lp.version) order by lp.learner_id) from public.learning_progress lp where lp.question_id=q.id),'[]'::jsonb))
 from public.questions q where q.id=p_id;
$$;
create function public.space_tags(p_space uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$ declare result jsonb; begin
  perform app.assert_space(p_space);
  select coalesce(jsonb_agg(name order by name),'[]'::jsonb) into result from public.tags where space_id=p_space;
  return result;
end $$;
revoke all on function public.space_tags(uuid) from public,anon;
grant execute on function public.space_tags(uuid) to authenticated;

-- 此签名保留迁移兼容参数，但缺答案不再影响加入。调用方在相同空间学习事务锁内使用。
create or replace function app.mark_roles(p_space uuid,p_roles uuid[],p_questions uuid[],p_skip_empty boolean default false) returns integer
language plpgsql security definer set search_path='' as $$ declare n integer; begin
  if p_roles is null or p_questions is null then raise exception 'INVALID_ARGUMENT'; end if;
  if exists(select 1 from unnest(p_roles) r where r is null or not exists(select 1 from public.members where space_id=p_space and id=r))
    or exists(select 1 from unnest(p_questions) q where q is null or not exists(select 1 from public.questions where space_id=p_space and id=q)) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  insert into public.learning_progress(space_id,learner_id,question_id,first_learned_on,due_date)
    select distinct p_space,r,q,app.business_today(),app.business_today() from unnest(p_roles) r cross join unnest(p_questions) q
    order by r,q on conflict(learner_id,question_id) do nothing;
  get diagnostics n=row_count; return n;
end $$;
create or replace function public.space_mark_learned(p_space uuid,p_role uuid,p_question_ids uuid[],p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$ declare payload jsonb; result jsonb; n integer; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED'; end if;
  payload:=jsonb_build_object('op','learn','role',p_role,'questions',p_question_ids);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  n:=app.mark_roles(p_space,array[p_role],p_question_ids);
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('count',n));
end $$;

drop function public.space_save_question(uuid,uuid,uuid,text,text,text,integer,uuid);
create function public.space_save_question(p_space uuid,p_uploader uuid,p_id uuid,p_title text,p_answer text,p_source text,
 p_expected_version integer,p_request_id uuid,p_tags text[] default null) returns jsonb
language plpgsql security definer set search_path='' as $$ declare payload jsonb; result jsonb; q public.questions; begin
  perform app.assert_space(p_space,p_uploader);
  if p_uploader is null or p_id is null or p_title is null or btrim(p_title)='' then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','question','uploader',p_uploader,'id',p_id,'title',p_title,'answer',p_answer,'source',p_source,'version',p_expected_version);
  if p_tags is not null then payload:=payload||jsonb_build_object('tags',p_tags); end if;
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  select * into q from public.questions where id=p_id for update;
  if found then
    if q.space_id<>p_space then raise exception 'FORBIDDEN' using errcode='42501'; end if;
    if q.version is distinct from p_expected_version then raise exception 'CONFLICT: 题目已修改'; end if;
    if app.title_key(p_title) is distinct from app.title_key(q.title) and exists(select 1 from public.questions other where other.space_id=p_space and other.id<>p_id and app.title_key(other.title)=app.title_key(p_title)) then raise exception 'DUPLICATE: 改名与已有题同名，请在导入预览明确处理'; end if;
    update public.questions set title=btrim(p_title),answer_markdown=coalesce(p_answer,''),source=nullif(btrim(p_source),''),version=version+1,updated_at=now() where id=p_id;
    -- 内容修正不是上传，也不是加入学习。
  else
    if p_expected_version is not null then raise exception 'CONFLICT: 题目不存在'; end if;
    if exists(select 1 from public.questions where space_id=p_space and app.title_key(title)=app.title_key(p_title)) then raise exception 'DUPLICATE: 请复用或明确保存为异题'; end if;
    insert into public.questions(space_id,id,title,answer_markdown,source) values(p_space,p_id,btrim(p_title),coalesce(p_answer,''),nullif(btrim(p_source),''));
    insert into public.question_uploads(space_id,role_id,question_id) values(p_space,p_uploader,p_id);
    perform app.mark_roles(p_space,array[p_uploader],array[p_id]);
  end if;
  perform app.set_question_tags(p_space,p_id,p_tags);
  return app.receipt(p_space,p_request_id,payload,app.question_json(p_id));
end $$;
revoke all on function public.space_save_question(uuid,uuid,uuid,text,text,text,integer,uuid,text[]) from public,anon;
grant execute on function public.space_save_question(uuid,uuid,uuid,text,text,text,integer,uuid,text[]) to authenticated;

create or replace function public.space_confirm_import(p_space uuid,p_uploader uuid,p_batch_id uuid,p_items jsonb,p_learners uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare payload jsonb; result jsonb; item jsonb; qid uuid; q public.questions; action text; ids uuid[]:='{}'; learned integer; tag_names text[];
begin
  perform app.assert_space(p_space,p_uploader);
  if p_uploader is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 or p_learners is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','import','uploader',p_uploader,'items',p_items,'learners',p_learners);
  result:=app.replay(p_space,p_batch_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  for item in select value from jsonb_array_elements(p_items) loop
    qid:=(item->>'id')::uuid; action:=item->>'action';
    if qid is null or action is null or action not in ('create','reuse','update') or nullif(btrim(item->>'title'),'') is null then raise exception 'INVALID_ARGUMENT'; end if;
    select * into q from public.questions where id=qid for update;
    if action='create' then
      if found then raise exception 'CONFLICT: 题目 ID 已存在'; end if;
      if exists(select 1 from public.questions where space_id=p_space and app.title_key(title)=app.title_key(item->>'title')) and not coalesce((item->>'allow_duplicate')::boolean,false) then raise exception 'DUPLICATE'; end if;
      insert into public.questions(space_id,id,title,answer_markdown,source) values(p_space,qid,btrim(item->>'title'),coalesce(item->>'answer_markdown',''),nullif(btrim(item->>'source'),''));
    else
      if not found or q.space_id<>p_space then raise exception 'FORBIDDEN' using errcode='42501'; end if;
      if q.version is distinct from (item->>'expected_version')::integer then raise exception 'CONFLICT: 预览后题目已修改'; end if;
      if action='update' then
        if app.title_key(item->>'title') is distinct from app.title_key(q.title) and exists(select 1 from public.questions other where other.space_id=p_space and other.id<>qid and app.title_key(other.title)=app.title_key(item->>'title')) and not coalesce((item->>'allow_duplicate')::boolean,false) then raise exception 'DUPLICATE: 改名与已有题同名，请明确确认异题'; end if;
        update public.questions set title=btrim(item->>'title'),answer_markdown=coalesce(item->>'answer_markdown',''),source=nullif(btrim(item->>'source'),''),version=version+1,updated_at=now() where id=qid;
      end if;
    end if;
    if item ? 'tags' and action<>'reuse' then
      if jsonb_typeof(item->'tags')<>'array' or exists(select 1 from jsonb_array_elements(item->'tags') t where jsonb_typeof(t)<>'string') then raise exception 'INVALID_TAGS'; end if;
      select coalesce(array_agg(value),'{}'::text[]) into tag_names from jsonb_array_elements_text(item->'tags');
      perform app.set_question_tags(p_space,qid,tag_names);
    end if;
    insert into public.question_uploads(space_id,role_id,question_id) values(p_space,p_uploader,qid) on conflict do nothing;
    ids:=array_append(ids,qid);
  end loop;
  -- 上传者默认加入，p_learners 仅追加其他学习者；不能通过空数组绕过上传者学习关系。
  learned:=app.mark_roles(p_space,array_append(p_learners,p_uploader),ids);
  return app.receipt(p_space,p_batch_id,payload,jsonb_build_object('count',cardinality(ids),'learned_count',learned));
end $$;

create or replace function app.recompute_schedule(p_learner uuid,p_question uuid,p_today date)
returns table(p_stage integer,p_reinforcement boolean,p_due_date date)
language plpgsql stable security definer set search_path='' as $$
declare first_row public.review_records; last_row public.review_records; base_stage integer; base_reinforcement boolean; base_due date; begin
  select * into first_row from public.review_records where learner_id=p_learner and question_id=p_question and business_date=p_today and not is_trial order by seq limit 1;
  if not found then return query select lp.stage,lp.reinforcement,lp.due_date from public.learning_progress lp where lp.learner_id=p_learner and lp.question_id=p_question; return; end if;
  base_stage:=(first_row.before_snapshot->>'stage')::integer;
  base_reinforcement:=(first_row.before_snapshot->>'reinforcement')::boolean;
  base_due:=(first_row.before_snapshot->>'due_date')::date;
  select * into last_row from public.review_records where learner_id=p_learner and question_id=p_question and business_date=p_today and not is_trial and undone_at is null order by seq desc limit 1;
  if not found then return query select base_stage,base_reinforcement,base_due;
  elsif last_row.rating='unmastered' then return query select greatest(1,base_stage-1),true,p_today+1;
  elsif base_reinforcement then return query select base_stage,false,p_today+app.interval_days(base_stage);
  elsif not exists(select 1 from public.review_records where learner_id=p_learner and question_id=p_question and not is_trial and business_date<p_today and undone_at is null) then return query select 1,false,p_today+1;
  else return query select least(6,base_stage+1),false,p_today+app.interval_days(least(6,base_stage+1)); end if;
end $$;

drop function public.space_today(uuid,uuid,uuid);
create function public.space_today(p_space uuid,p_role uuid,p_source uuid default null,p_tag text default null,p_scope text default 'learning') returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare d date:=app.business_today(); result jsonb; last_row jsonb; trial boolean:=p_scope='trial'; begin
  perform app.assert_space(p_space,p_role); perform app.assert_space(p_space,p_source);
  if p_role is null or p_scope is null or p_scope not in ('learning','trial') then raise exception 'INVALID_ARGUMENT'; end if;
  select jsonb_build_object('record_id',r.id,'question_id',r.question_id,'version',case when r.is_trial then ts.version else lp.version end) into last_row
    from public.review_records r left join public.learning_progress lp on lp.learner_id=r.learner_id and lp.question_id=r.question_id
    left join public.trial_states ts on ts.role_id=r.learner_id and ts.question_id=r.question_id
    where r.space_id=p_space and r.learner_id=p_role and r.business_date=d and r.undone_at is null and r.is_trial=trial and (not trial or lp.learner_id is null)
    order by r.seq desc limit 1;
  with candidates as (
    select q.*,lp.learner_id,lp.first_learned_on,lp.due_date,lp.stage,lp.reinforcement,
      case when trial then ts.practice_again_on else lp.practice_again_on end as again_on,
      case when trial then coalesce(ts.version,0) else lp.version end as progress_version,
      exists(select 1 from public.review_records r where r.learner_id=p_role and r.question_id=q.id and r.business_date=d and r.is_trial=trial and r.undone_at is null) as reviewed,
      (select r.id from public.review_records r where r.learner_id=p_role and r.question_id=q.id and r.business_date=d and r.is_trial=trial and r.undone_at is null order by r.seq desc limit 1) as latest_id,
      (select r.before_snapshot from public.review_records r where r.learner_id=p_role and r.question_id=q.id and r.business_date=d and not r.is_trial order by r.seq limit 1) as day_base
    from public.questions q left join public.learning_progress lp on lp.question_id=q.id and lp.learner_id=p_role
    left join public.trial_states ts on ts.question_id=q.id and ts.role_id=p_role
    where q.space_id=p_space and ((trial and lp.learner_id is null) or (not trial and lp.learner_id is not null))
      and (p_source is null or exists(select 1 from public.question_uploads u where u.question_id=q.id and u.role_id=p_source))
      and (nullif(btrim(p_tag),'') is null or exists(select 1 from public.question_tags qt join public.tags t on t.id=qt.tag_id where qt.question_id=q.id and app.title_key(t.name)=app.title_key(p_tag)))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'question_id',c.id,'title',c.title,'answer_markdown',c.answer_markdown,'source',c.source,'question_version',c.version,
    'version',c.progress_version,'first_learned_on',c.first_learned_on,'due_date',c.due_date,'stage',coalesce(c.stage,1),'reinforcement',coalesce(c.reinforcement,false),
    'practice_again_on',c.again_on,'learned',c.learner_id is not null,'is_trial',trial,
    'pending',not c.reviewed and (trial or c.due_date<=d) and c.again_on is distinct from d,'can_start',(not c.reviewed and (trial or c.due_date<=d)) or coalesce(c.again_on=d,false),
    'completed_today',c.reviewed,'latest_record_id',c.latest_id,
    'uploaded_by',coalesce((select jsonb_agg(u.role_id order by u.role_id) from public.question_uploads u where u.question_id=c.id),'[]'::jsonb),
    'tags',coalesce((select jsonb_agg(t.name order by t.name) from public.question_tags qt join public.tags t on t.id=qt.tag_id where qt.question_id=c.id),'[]'::jsonb),
    'reason',case when c.again_on=d then 'again' when trial then 'unlearned' when c.reviewed then 'completed'
      when coalesce((c.day_base->>'first_learned_on')::date,c.first_learned_on)=d then 'new'
      when coalesce((c.day_base->>'due_date')::date,c.due_date)<d then 'overdue' when c.due_date<=d then 'due' else 'completed' end
    ) order by c.due_date nulls last,c.title,c.id),'[]'::jsonb) into result from candidates c;
  return jsonb_build_object('business_date',d,'role_id',p_role,'source_id',p_source,'scope',p_scope,'items',result,'last_review',last_row);
end $$;
revoke all on function public.space_today(uuid,uuid,uuid,text,text) from public,anon;
grant execute on function public.space_today(uuid,uuid,uuid,text,text) to authenticated;

drop function public.space_submit(uuid,uuid,uuid,text,date,integer,integer,uuid);
create function public.space_submit(p_space uuid,p_role uuid,p_question uuid,p_rating text,p_seen_date date,
 p_expected_version integer,p_question_version integer,p_request_id uuid,p_trial boolean default false,p_again boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=app.business_today(); lp public.learning_progress; ts public.trial_states; q public.questions; payload jsonb; receipt jsonb; rec_id uuid; calculation record; v integer; snap jsonb; already boolean; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null or p_question is null or p_rating is null or p_rating not in ('mastered','unmastered') or p_trial is null or p_again is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','review','role',p_role,'question',p_question,'rating',p_rating,'date',p_seen_date,'version',p_expected_version,'question_version',p_question_version);
  if p_trial then payload:=payload||jsonb_build_object('trial',true); end if;
  if p_again then payload:=payload||jsonb_build_object('waiting',true); end if;
  receipt:=app.replay(p_space,p_request_id,payload); if receipt is not null then return receipt; end if;
  if p_seen_date is null or p_seen_date<>d then raise exception 'DATE_CHANGED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  select * into q from public.questions where id=p_question and space_id=p_space for share;
  if not found then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if q.version is distinct from p_question_version then raise exception 'CONFLICT: 题目已修改'; end if;
  select * into lp from public.learning_progress where learner_id=p_role and question_id=p_question for update;
  if p_trial then
    if found then raise exception 'CONFLICT: 已加入学习，请刷新正式题单'; end if;
    insert into public.trial_states(space_id,role_id,question_id) values(p_space,p_role,p_question) on conflict do nothing;
    select * into ts from public.trial_states where role_id=p_role and question_id=p_question for update;
    snap:=jsonb_build_object('version',ts.version,'practice_again_on',ts.practice_again_on);
  else
    if not found then raise exception 'NOT_LEARNED: 请先加入学习清单或使用试答'; end if;
    snap:=app.progress_snapshot(lp.stage,lp.reinforcement,lp.due_date,lp.first_learned_on,null,lp.version)||jsonb_build_object('practice_again_on',lp.practice_again_on);
  end if;
  select exists(select 1 from public.review_records where learner_id=p_role and question_id=p_question and business_date=d and is_trial=p_trial and undone_at is null) into already;
  if already and (case when p_trial then ts.practice_again_on else lp.practice_again_on end) is distinct from d then raise exception 'ALREADY_COMPLETED'; end if;
  if (case when p_trial then ts.version else lp.version end) is distinct from p_expected_version then raise exception 'CONFLICT: 作答状态已变化'; end if;
  if not p_trial and not already and lp.due_date>d and lp.practice_again_on is distinct from d then raise exception 'NOT_IN_QUEUE'; end if;
  insert into public.review_records(space_id,request_id,actor_id,actor_session_id,learner_id,question_id,question_version,mode,rating,business_date,seen_date,expected_version,before_snapshot,is_trial)
    values(p_space,p_request_id,p_role,auth.uid(),p_role,p_question,q.version,'personal',p_rating,d,d,p_expected_version,snap,p_trial) returning id into rec_id;
  if p_trial then
    update public.trial_states set version=version+1,practice_again_on=case when p_again then d else null end where role_id=p_role and question_id=p_question returning version into v;
    update public.review_records set after_version=v where id=rec_id;
    return app.receipt(p_space,p_request_id,payload,jsonb_build_object('record_id',rec_id,'due_date',null,'version',v,'is_trial',true));
  end if;
  select * into calculation from app.recompute_schedule(p_role,p_question,d);
  update public.learning_progress set stage=calculation.p_stage,reinforcement=calculation.p_reinforcement,due_date=calculation.p_due_date,practice_again_on=case when p_again then d else null end,version=version+1,updated_at=now() where learner_id=p_role and question_id=p_question returning version into v;
  update public.review_records set after_due_date=calculation.p_due_date,after_version=v where id=rec_id;
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('record_id',rec_id,'due_date',calculation.p_due_date,'version',v,'is_trial',false));
end $$;
revoke all on function public.space_submit(uuid,uuid,uuid,text,date,integer,integer,uuid,boolean,boolean) from public,anon;
grant execute on function public.space_submit(uuid,uuid,uuid,text,date,integer,integer,uuid,boolean,boolean) to authenticated;

drop function public.space_again(uuid,uuid,uuid,boolean,date,integer,uuid);
create function public.space_again(p_space uuid,p_role uuid,p_question uuid,p_waiting boolean,p_seen_date date,
 p_expected_version integer,p_request_id uuid,p_trial boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=app.business_today(); lp public.learning_progress; ts public.trial_states; payload jsonb; receipt jsonb; target date; v integer; old_on date; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null or p_question is null or p_waiting is null or p_trial is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','again','role',p_role,'question',p_question,'waiting',p_waiting,'date',p_seen_date,'version',p_expected_version);
  if p_trial then payload:=payload||jsonb_build_object('trial',true); end if;
  receipt:=app.replay(p_space,p_request_id,payload); if receipt is not null then return receipt; end if;
  if p_seen_date is null or p_seen_date<>d then raise exception 'DATE_CHANGED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  if p_trial then
    if exists(select 1 from public.learning_progress where learner_id=p_role and question_id=p_question) then raise exception 'CONFLICT: 已加入学习'; end if;
    select * into ts from public.trial_states where space_id=p_space and role_id=p_role and question_id=p_question for update;
    if not found then raise exception 'NOT_COMPLETED'; end if;
    v:=ts.version; old_on:=ts.practice_again_on;
  else
    select * into lp from public.learning_progress where space_id=p_space and learner_id=p_role and question_id=p_question for update;
    if not found then raise exception 'NOT_LEARNED'; end if;
    v:=lp.version; old_on:=lp.practice_again_on;
  end if;
  if v is distinct from p_expected_version then raise exception 'CONFLICT'; end if;
  if p_waiting and not exists(select 1 from public.review_records where learner_id=p_role and question_id=p_question and business_date=d and is_trial=p_trial and undone_at is null) then raise exception 'NOT_COMPLETED'; end if;
  target:=case when p_waiting then d else null end;
  if target is distinct from old_on then
    v:=v+1;
    if p_trial then update public.trial_states set practice_again_on=target,again_changed_version=v,version=v where role_id=p_role and question_id=p_question;
    else update public.learning_progress set practice_again_on=target,again_changed_version=v,version=v,updated_at=now() where learner_id=p_role and question_id=p_question; end if;
  end if;
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('version',v));
end $$;
revoke all on function public.space_again(uuid,uuid,uuid,boolean,date,integer,uuid,boolean) from public,anon;
grant execute on function public.space_again(uuid,uuid,uuid,boolean,date,integer,uuid,boolean) to authenticated;

create or replace function public.space_undo(p_space uuid,p_role uuid,p_record_id uuid,p_expected_version integer,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=app.business_today(); rec public.review_records; lp public.learning_progress; ts public.trial_states; payload jsonb; receipt jsonb; calculation record; again_on date; v integer; changed integer; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED'; end if;
  payload:=jsonb_build_object('op','undo','role',p_role,'record',p_record_id,'version',p_expected_version);
  receipt:=app.replay(p_space,p_request_id,payload); if receipt is not null then return receipt; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  select * into rec from public.review_records where id=p_record_id and space_id=p_space and learner_id=p_role for update;
  if not found then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if rec.business_date<>d then raise exception 'DATE_CHANGED'; end if;
  if rec.undone_at is not null then raise exception 'ALREADY_UNDONE'; end if;
  if rec.is_trial then
    select * into ts from public.trial_states where role_id=p_role and question_id=rec.question_id for update;
    v:=ts.version; changed:=ts.again_changed_version; again_on:=ts.practice_again_on;
  else
    select * into lp from public.learning_progress where learner_id=p_role and question_id=rec.question_id for update;
    v:=lp.version; changed:=lp.again_changed_version; again_on:=lp.practice_again_on;
  end if;
  if v is distinct from p_expected_version then raise exception 'CONFLICT'; end if;
  if exists(select 1 from public.review_records where learner_id=p_role and question_id=rec.question_id and is_trial=rec.is_trial and undone_at is null and seq>rec.seq) then raise exception 'NOT_LATEST'; end if;
  update public.review_records set undone_at=now() where id=rec.id;
  if changed<=rec.after_version then again_on:=(rec.before_snapshot->>'practice_again_on')::date; end if;
  v:=v+1;
  if rec.is_trial then
    update public.trial_states set version=v,practice_again_on=again_on where role_id=p_role and question_id=rec.question_id;
    return app.receipt(p_space,p_request_id,payload,jsonb_build_object('due_date',null,'version',v));
  end if;
  select * into calculation from app.recompute_schedule(p_role,rec.question_id,d);
  update public.learning_progress set stage=calculation.p_stage,reinforcement=calculation.p_reinforcement,due_date=calculation.p_due_date,practice_again_on=again_on,version=v,updated_at=now() where learner_id=p_role and question_id=rec.question_id;
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('due_date',calculation.p_due_date,'version',v));
end $$;
commit;
