-- 仅测试使用：仿真 Supabase 的 auth schema、角色与默认权限。
-- 这个文件不进线上迁移，也不进 Supabase 项目；由 scripts/test-database.mjs 在
-- 临时 postgres 容器里先于 migrations 执行。

-- ---- Supabase 默认角色 -------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Minimal private Storage metadata fixture. No filesystem/network or production bucket is used.
create schema if not exists storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select on storage.objects to authenticated;

-- ---- 最小 auth 仿真 ----------------------------------------------------------
create schema if not exists auth;

create table if not exists auth.users (
  id                 uuid primary key,
  email              text unique,
  encrypted_password text,
  raw_app_meta_data  jsonb not null default '{}'::jsonb,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  email_confirmed_at timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create or replace function auth.uid() returns uuid
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid;
$$;

create or replace function auth.role() returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
$$;

create or replace function auth.jwt() returns jsonb
language sql
stable
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;

-- ---- 与 Supabase 一致的默认权限（迁移必须自己收紧，测试用来验证这点） ----------
grant usage on schema public to anon, authenticated, service_role;

alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

-- ---- 两位固定测试账号 --------------------------------------------------------
insert into auth.users (id, email, encrypted_password, email_confirmed_at)
values
  ('11111111-1111-4111-8111-111111111111', 'xiaolin@example.test', 'test-only', now()),
  ('22222222-2222-4222-8222-222222222222', 'xiaozhou@example.test', 'test-only', now())
on conflict (id) do nothing;

-- ---- 测试断言夹具 ------------------------------------------------------------
create schema if not exists tests;
grant usage on schema tests to anon, authenticated, service_role;

create or replace function tests.ok(p_condition boolean, p_label text) returns void
language plpgsql
as $$
begin
  if p_condition is distinct from true then
    raise exception 'ASSERT FAILED: %', p_label;
  end if;
  raise notice 'ok: %', p_label;
end;
$$;

create or replace function tests.eq(p_actual text, p_expected text, p_label text) returns void
language plpgsql
as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'ASSERT FAILED: % (期望 %, 实际 %)',
      p_label, coalesce(p_expected, '<null>'), coalesce(p_actual, '<null>');
  end if;
  raise notice 'ok: %', p_label;
end;
$$;

-- 断言某条 SQL 在「当前角色」下报错；p_expected 为错误信息子串（可为 null）
create or replace function tests.throws(p_sql text, p_expected text, p_label text) returns void
language plpgsql
as $$
declare
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    v_msg := sqlerrm || ' [' || sqlstate || ']';
  end;
  if v_msg is null then
    raise exception 'ASSERT FAILED: % (预期报错但成功了)', p_label;
  end if;
  if p_expected is not null and position(p_expected in v_msg) = 0 then
    raise exception 'ASSERT FAILED: % (错误信息不符: %)', p_label, v_msg;
  end if;
  raise notice 'ok: % -> %', p_label, v_msg;
end;
$$;

-- 只为测试夹具：在会话内把业务日期固定为指定值（仅超级用户会话生效）
create or replace function tests.use_today(p_date date) returns void
language plpgsql
as $$
begin
  perform set_config('app.test_today', coalesce(p_date::text, ''), false);
end;
$$;

-- get_today 读数助手（SECURITY INVOKER：始终以调用者身份跑 RLS 与 RPC 权限）
create or replace function tests.today_total(p_learner uuid) returns text
language plpgsql
stable
as $$
begin
  return jsonb_array_length(public.get_today(p_learner) -> 'items')::text;
end;
$$;

create or replace function tests.today_field(p_learner uuid, p_question uuid, p_field text) returns text
language plpgsql
stable
as $$
declare
  v_value text;
begin
  select e.value ->> p_field
    into v_value
    from jsonb_array_elements(public.get_today(p_learner) -> 'items') as e(value)
   where e.value ->> 'question_id' = p_question::text;
  return coalesce(v_value, '<missing>');
end;
$$;

create or replace function tests.today_count(p_learner uuid, p_mode text) returns text
language plpgsql
stable
as $$
declare
  v_count bigint;
begin
  select count(*)
    into v_count
    from jsonb_array_elements(public.get_today(p_learner) -> 'items') as e(value)
   where case p_mode
           when 'personal' then (e.value ->> 'personal_pending')::boolean
           else (e.value ->> 'partner_pending')::boolean
         end;
  return v_count::text;
end;
$$;

-- 提交评价：自动带上当前进度版本，方便测试只关心规则
create or replace function tests.submit(
  p_learner uuid,
  p_question uuid,
  p_mode text,
  p_rating text,
  p_partner_request boolean,
  p_seen_date date
) returns jsonb
language plpgsql
as $$
declare
  v_version integer;
begin
  select lp.version into v_version
    from public.learning_progress lp
   where lp.learner_id = p_learner and lp.question_id = p_question;
  return public.submit_review(
    p_learner, p_question, p_mode, p_rating, p_partner_request, p_seen_date, v_version,
    gen_random_uuid());
end;
$$;

-- 当天某题某模式的有效评价 ID
create or replace function tests.record_id(
  p_learner uuid, p_question uuid, p_mode text, p_business_date date
) returns uuid
language plpgsql
stable
as $$
declare
  v_id uuid;
begin
  select r.id into v_id
    from public.review_records r
   where r.learner_id = p_learner
     and r.question_id = p_question
     and r.mode = p_mode
     and r.business_date = p_business_date
     and r.undone_at is null;
  return v_id;
end;
$$;

create or replace function tests.progress_version(p_learner uuid, p_question uuid) returns integer
language plpgsql
stable
as $$
declare
  v_version integer;
begin
  select lp.version into v_version
    from public.learning_progress lp
   where lp.learner_id = p_learner and lp.question_id = p_question;
  return v_version;
end;
$$;

grant execute on function tests.today_total(uuid), tests.today_field(uuid, uuid, text),
  tests.today_count(uuid, text), tests.submit(uuid, uuid, text, text, boolean, date),
  tests.record_id(uuid, uuid, text, date), tests.progress_version(uuid, uuid)
  to anon, authenticated, service_role;

grant execute on function tests.ok(boolean, text), tests.eq(text, text, text),
  tests.throws(text, text, text), tests.use_today(date)
  to anon, authenticated, service_role;
