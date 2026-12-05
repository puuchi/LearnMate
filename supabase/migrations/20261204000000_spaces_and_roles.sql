-- 追加升级：Auth 技术会话与两个学习角色分离。保留旧业务行和原迁移。
create table public.spaces (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 100),
  invite_hash text unique,
  created_at timestamptz not null default now()
);
create table public.space_sessions (
  space_id uuid not null references public.spaces(id) on delete cascade,
  session_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(space_id,session_id)
);

-- 旧项目有数据时才建立迁移空间；新空库不种业务数据，便于隔离恢复。
do $$ begin
  if exists(select 1 from public.members) or exists(select 1 from public.questions) then
    insert into public.spaces(id,title) values ('00000000-0000-4000-8000-000000000001','双人学习');
  end if;
end $$;
drop trigger schedules_validate on public.schedules;
alter table public.members drop constraint members_user_id_fkey;
alter table public.members rename column user_id to id;
alter table public.members add column space_id uuid;
alter table public.questions add column space_id uuid;
alter table public.learning_progress add column space_id uuid;
alter table public.review_records add column space_id uuid;
alter table public.schedules add column space_id uuid;
update public.members set space_id='00000000-0000-4000-8000-000000000001';
update public.questions set space_id='00000000-0000-4000-8000-000000000001';
update public.learning_progress set space_id='00000000-0000-4000-8000-000000000001';
update public.review_records set space_id='00000000-0000-4000-8000-000000000001';
update public.schedules set space_id='00000000-0000-4000-8000-000000000001';
with numbered as (select id,row_number() over(order by id) n from public.members)
update public.members m set nickname=case n.n when 1 then '小玲' else '小陈' end from numbered n where m.id=n.id;

do $$ declare t text; begin
  foreach t in array array['members','questions','learning_progress','review_records','schedules'] loop
    execute format('alter table public.%I alter column space_id set not null',t);
    execute format('alter table public.%I add foreign key(space_id) references public.spaces(id)',t);
  end loop;
end $$;
alter table public.members add unique(space_id,id);
alter table public.questions add unique(space_id,id);
alter table public.learning_progress add foreign key(space_id,learner_id) references public.members(space_id,id);
alter table public.learning_progress add foreign key(space_id,question_id) references public.questions(space_id,id);
alter table public.learning_progress add column practice_again_on date;
alter table public.learning_progress add column again_changed_version integer not null default 0;
alter table public.review_records add column actor_session_id uuid;
alter table public.review_records add foreign key(space_id,learner_id) references public.members(space_id,id);
alter table public.review_records add foreign key(space_id,actor_id) references public.members(space_id,id);
alter table public.review_records add foreign key(space_id,question_id) references public.questions(space_id,id);
alter table public.review_records drop constraint review_records_request_id_key;
create unique index review_records_space_request_idx on public.review_records(space_id,request_id);
drop index public.review_records_one_valid_per_mode_idx;
alter table public.schedules add foreign key(space_id,created_by) references public.members(space_id,id);

create table public.question_uploads (
  space_id uuid not null references public.spaces(id),
  role_id uuid not null,
  question_id uuid not null,
  created_at timestamptz not null default now(),
  primary key(role_id,question_id),
  foreign key(space_id,role_id) references public.members(space_id,id),
  foreign key(space_id,question_id) references public.questions(space_id,id) on delete cascade
);
create table public.import_batches (
  space_id uuid not null references public.spaces(id),
  request_id uuid not null,
  payload jsonb not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key(space_id,request_id)
);

create or replace function app.members_fixed_limit() returns trigger
language plpgsql set search_path='' as $$ begin
  perform 1 from public.spaces where id=new.space_id for update;
  if (select count(*) from public.members where space_id=new.space_id)>=2 then
    raise exception 'MEMBERS_FULL: 每个空间只能有两个角色';
  end if;
  return new;
end $$;
create or replace function app.schedules_validate() returns trigger
language plpgsql set search_path='' as $$ begin
  if exists(select 1 from unnest(new.participant_ids) p where not exists(
    select 1 from public.members m where m.space_id=new.space_id and m.id=p))
    or cardinality(new.participant_ids)<>(select count(distinct x) from unnest(new.participant_ids) x) then
    raise exception 'INVALID_PARTICIPANTS: 参与角色无效';
  end if;
  return new;
end $$;

create trigger schedules_validate before insert or update on public.schedules
  for each row execute function app.schedules_validate();

-- 生产日期不包含测试后门。测试套件可在隔离库替换该内部函数。
create or replace function app.business_today() returns date
language sql stable set search_path='' as $$ select (now() at time zone 'Asia/Shanghai')::date $$;

create or replace function app.can_access(p_space uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and exists(select 1 from public.space_sessions s
    where s.space_id=p_space and s.session_id=auth.uid());
$$;
create or replace function app.assert_space(p_space uuid,p_role uuid default null) returns void
language plpgsql stable security definer set search_path='' as $$ begin
  if not app.can_access(p_space) then raise exception 'FORBIDDEN: 无权访问该空间' using errcode='42501'; end if;
  if p_role is not null and not exists(select 1 from public.members where id=p_role and space_id=p_space) then
    raise exception 'FORBIDDEN: 角色不属于该空间' using errcode='42501';
  end if;
end $$;

-- 以请求 ID 串行化所有写入，并核对完整请求，不能把重试变成新内容。
create or replace function app.replay(p_space uuid,p_id uuid,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$ declare r public.import_batches; begin
  if p_id is null then raise exception 'REQUEST_REQUIRED: 缺少请求 ID'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_space::text||':'||p_id::text,0));
  select * into r from public.import_batches where space_id=p_space and request_id=p_id;
  if found then
    if r.payload is distinct from p_payload then raise exception 'REQUEST_MISMATCH: 原请求内容不一致'; end if;
    return r.response;
  end if;
  return null;
end $$;
create or replace function app.receipt(p_space uuid,p_id uuid,p_payload jsonb,p_response jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$ begin
  insert into public.import_batches(space_id,request_id,payload,response) values(p_space,p_id,p_payload,p_response);
  return p_response;
end $$;
create or replace function app.context(p_space uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',s.id,'title',s.title,'members',coalesce((
    select jsonb_agg(jsonb_build_object('id',m.id,'space_id',m.space_id,'nickname',m.nickname,'color',m.color) order by m.created_at,m.id)
    from public.members m where m.space_id=s.id),'[]'::jsonb)) from public.spaces s where s.id=p_space;
$$;

create function public.admin_create_space(p_id uuid,p_key text,p_title text,p_names text[] default array['小玲','小陈']) returns jsonb
language plpgsql security definer set search_path='' as $$ declare h text; s public.spaces; begin
  if length(p_key)<32 or length(p_key)>200 or cardinality(p_names)<>2 then raise exception 'INVALID_ARGUMENT'; end if;
  h:=encode(sha256(convert_to(p_key,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  select * into s from public.spaces where id=p_id for update;
  if found then
    if s.invite_hash is not null and s.invite_hash<>h then raise exception 'CONFLICT: 空间已有不同密钥'; end if;
    update public.spaces set invite_hash=h,title=p_title where id=p_id;
  else
    insert into public.spaces(id,title,invite_hash) values(p_id,p_title,h);
  end if;
  if not exists(select 1 from public.members where space_id=p_id) then
    insert into public.members(id,space_id,nickname,color) values
      (gen_random_uuid(),p_id,p_names[1],'#28594b'),(gen_random_uuid(),p_id,p_names[2],'#9a7652');
  end if;
  return app.context(p_id);
end $$;
create function public.admin_rotate_space(p_space uuid,p_key text) returns void
language plpgsql security definer set search_path='' as $$ begin
  if length(p_key)<32 or length(p_key)>200 then raise exception 'INVALID_ARGUMENT'; end if;
  update public.spaces set invite_hash=encode(sha256(convert_to(p_key,'UTF8')),'hex') where id=p_space;
  if not found then raise exception 'NOT_FOUND'; end if;
  delete from public.space_sessions where space_id=p_space;
end $$;
create function public.space_context(p_space uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$ begin
  perform app.assert_space(p_space); return app.context(p_space);
end $$;
create function public.space_open(p_key text) returns jsonb
language plpgsql security definer set search_path='' as $$ declare sid uuid; begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED' using errcode='42501'; end if;
  if length(p_key)<32 or length(p_key)>200 then raise exception 'INVALID_LINK: 空间链接无效'; end if;
  select id into sid from public.spaces where invite_hash=encode(sha256(convert_to(p_key,'UTF8')),'hex');
  if sid is null then raise exception 'INVALID_LINK: 空间链接无效'; end if;
  if (select count(*) from public.members where space_id=sid)<>2 then raise exception 'CONFIGURATION: 空间须配置两个角色'; end if;
  insert into public.space_sessions(space_id,session_id) values(sid,auth.uid()) on conflict do nothing;
  return app.context(sid);
end $$;

-- 旧入口不再供客户端调用，防止绕过空间边界。
revoke all on function public.get_today(uuid),public.mark_learned(uuid[],uuid[]),
 public.save_question(uuid,text,text,text,integer),public.submit_review(uuid,uuid,text,text,boolean,date,integer,uuid),
 public.set_partner_request(uuid,boolean,integer),public.undo_review(uuid,integer) from public,anon,authenticated;
revoke all on function app.is_member(uuid) from authenticated;
drop policy members_read_members on public.members;
drop policy questions_read_members on public.questions;
drop policy learning_progress_read_members on public.learning_progress;
drop policy review_records_read_members on public.review_records;
drop policy schedules_read_members on public.schedules;
do $$ declare t text; begin
  foreach t in array array['spaces','space_sessions','members','questions','question_uploads','learning_progress','review_records','schedules','import_batches'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public,anon,authenticated',t);
    if t not in ('spaces','space_sessions','import_batches') then
      execute format('create policy space_read on public.%I for select to authenticated using(app.can_access(space_id))',t);
      execute format('grant select on public.%I to authenticated',t);
    end if;
    execute format('grant all on table public.%I to service_role',t);
  end loop;
end $$;
revoke all on all functions in schema app from public,anon,authenticated;
grant usage on schema app to authenticated;
grant execute on function app.can_access(uuid) to authenticated;
revoke all on function public.admin_create_space(uuid,text,text,text[]),public.admin_rotate_space(uuid,text) from public,anon,authenticated;
grant execute on function public.admin_create_space(uuid,text,text,text[]),public.admin_rotate_space(uuid,text) to service_role;
revoke all on function public.space_context(uuid),public.space_open(text) from public,anon;
grant execute on function public.space_context(uuid),public.space_open(text) to authenticated;
