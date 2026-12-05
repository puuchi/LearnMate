-- 双人学习 · 首个里程碑：基础表、行级安全与权限边界
--
-- 约定：
--   * 业务日期一律使用 Asia/Shanghai 自然日（app.business_today）；浏览器无法自定义日期。
--   * 五张业务表全部启用 RLS：读取只给固定成员，写入只经受控函数（见下一个迁移）。
--   * SECURITY DEFINER 函数固定 search_path = '' 并显式限定表名。

create schema if not exists app;
revoke all on schema app from public;

-- ---------------------------------------------------------------------------
-- 内部工具
-- ---------------------------------------------------------------------------

-- 服务端业务日期。测试夹具可用 app.test_today 在事务内覆盖；该覆盖只对
-- 超级用户会话生效（生产会话身份是 authenticator/authenticated），
-- 浏览器端没有任何途径写入该 GUC。
create or replace function app.business_today() returns date
language plpgsql
stable
set search_path = ''
as $$
declare
  v_override text;
  v_is_super boolean;
begin
  v_override := nullif(btrim(coalesce(current_setting('app.test_today', true), '')), '');
  if v_override is not null then
    select r.rolsuper into v_is_super
      from pg_catalog.pg_roles r
     where r.rolname = session_user;
    if coalesce(v_is_super, false) then
      return v_override::date;
    end if;
  end if;
  return (pg_catalog.now() at time zone 'Asia/Shanghai')::date;
end;
$$;

revoke all on function app.business_today() from public;

-- 复习间隔（天），下标就是「档」。首版产品参数，替换此函数即可调整。
create or replace function app.interval_days(p_stage integer) returns integer
language sql
immutable
set search_path = ''
as $$
  select (array[1, 2, 4, 7, 15, 30])[greatest(1, least(6, coalesce(p_stage, 1)))];
$$;

revoke all on function app.interval_days(integer) from public;

-- 进度快照（写进 review_records.before_snapshot，用于撤销后重算）。
create or replace function app.progress_snapshot(
  p_stage integer,
  p_reinforcement boolean,
  p_due_date date,
  p_first_learned_on date,
  p_partner_requested_on date,
  p_version integer
) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'stage', p_stage,
    'reinforcement', p_reinforcement,
    'due_date', p_due_date,
    'first_learned_on', p_first_learned_on,
    'partner_requested_on', p_partner_requested_on,
    'version', p_version
  );
$$;

revoke all on function app.progress_snapshot(integer, boolean, date, date, date, integer) from public;

-- ---------------------------------------------------------------------------
-- 表
-- ---------------------------------------------------------------------------

create table public.members (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  nickname   text not null,
  color      text not null,
  created_at timestamptz not null default now(),
  constraint members_nickname_length check (char_length(btrim(nickname)) between 1 and 40),
  constraint members_color_hex check (color ~ '^#[0-9A-Fa-f]{6}$')
);

comment on table public.members is '固定两位成员的昵称与配色；只由管理员/seed 初始化，客户端无写权限。';

create or replace function app.members_fixed_limit() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select count(*) from public.members) >= 2 then
    raise exception 'MEMBERS_FULL: 首版固定两位成员' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function app.members_fixed_limit() from public;

create trigger members_fixed_limit
  before insert on public.members
  for each row execute function app.members_fixed_limit();

create table public.questions (
  id              uuid primary key default gen_random_uuid(),
  title           text not null,
  answer_markdown text not null default '',
  source          text,
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint questions_title_length check (char_length(btrim(title)) between 1 and 300),
  constraint questions_version_positive check (version >= 1)
);

comment on table public.questions is '共享题库。题名只用于提示重复，允许同名异题；缺答案可入库待补，但补全前不能标记已学。';

create table public.learning_progress (
  learner_id            uuid not null references public.members (user_id) on delete cascade,
  question_id           uuid not null references public.questions (id) on delete cascade,
  first_learned_on      date not null,
  stage                 integer not null default 1,
  reinforcement         boolean not null default false,
  due_date              date not null,
  partner_requested_on  date,
  partner_request_changed_at_version integer not null default 0,
  version               integer not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  primary key (learner_id, question_id),
  constraint learning_progress_stage_range check (stage between 1 and 6),
  constraint learning_progress_version_positive check (version >= 1)
);

comment on table public.learning_progress is
  '每人每题一行：首学日、档位、巩固标记、到期日、等待搭档提问的起始日期、版本。只有真正学过才创建。';

create index learning_progress_learner_due_idx
  on public.learning_progress (learner_id, due_date);

create table public.review_records (
  id                 uuid primary key default gen_random_uuid(),
  seq                bigint generated always as identity,
  request_id         uuid not null unique,
  actor_id           uuid not null references public.members (user_id),
  learner_id         uuid not null references public.members (user_id),
  question_id        uuid not null references public.questions (id) on delete cascade,
  question_version   integer not null,
  mode               text not null,
  rating             text not null,
  partner_request    boolean,
  business_date      date not null,
  seen_date          date not null,
  expected_version   integer not null,
  before_snapshot    jsonb not null,
  retention_before   date,
  retention_after    date,
  after_due_date     date,
  after_version      integer,
  created_at         timestamptz not null default now(),
  undone_at          timestamptz,
  constraint review_records_mode_check check (mode in ('personal', 'partner')),
  constraint review_records_rating_check check (rating in ('mastered', 'unmastered')),
  constraint review_records_actor_mode_check check (
    (mode = 'personal' and actor_id = learner_id)
    or (mode = 'partner' and actor_id <> learner_id)
  ),
  constraint review_records_question_version_positive check (question_version >= 1)
);

comment on table public.review_records is
  '评价历史（永久区分谁操作、谁被评价，被撤销的记录保留）。before_snapshot 是本次评价前的进度与保留状态，'
  '撤销时据此重算；after_* 与 retention_after 是成功回执，供同一请求重试返回原结果。';

create index review_records_learner_day_question_idx
  on public.review_records (learner_id, business_date, question_id);

-- 同日同人同题同模式只允许一条有效评价；撤销后可重新评价。
create unique index review_records_one_valid_per_mode_idx
  on public.review_records (learner_id, question_id, business_date, mode)
  where undone_at is null;

create table public.schedules (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,
  participant_ids  uuid[] not null,
  created_by       uuid not null references public.members (user_id),
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint schedules_title_length check (char_length(btrim(title)) between 1 and 200),
  constraint schedules_time_order check (ends_at > starts_at),
  constraint schedules_participants_size check (cardinality(participant_ids) between 1 and 2),
  constraint schedules_version_positive check (version >= 1)
);

comment on table public.schedules is
  '日程：时间戳按绝对时间保存，共同安排只占一行。首个里程碑只开放读取，写入随日历里程碑一起提供受控函数。';

create or replace function app.schedules_validate() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_missing integer;
begin
  select count(*) into v_missing
    from unnest(new.participant_ids) as x(id)
   where not exists (select 1 from public.members m where m.user_id = x.id);
  if v_missing > 0 then
    raise exception 'INVALID_PARTICIPANTS: 参与者必须在成员白名单' using errcode = 'P0001';
  end if;
  if cardinality(new.participant_ids) <> (select count(distinct x.id) from unnest(new.participant_ids) as x(id)) then
    raise exception 'INVALID_PARTICIPANTS: 参与者重复' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function app.schedules_validate() from public;

create trigger schedules_validate
  before insert or update on public.schedules
  for each row execute function app.schedules_validate();

-- ---------------------------------------------------------------------------
-- 成员白名单判断（放在表之后：SQL 函数体会在创建时解析）
-- ---------------------------------------------------------------------------

-- 必须 SECURITY DEFINER，否则 members 的 RLS 策略会自我递归。
create or replace function app.is_member(p_user uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user is not null
     and exists (select 1 from public.members m where m.user_id = p_user);
$$;

revoke all on function app.is_member(uuid) from public;
grant execute on function app.is_member(uuid) to authenticated;

create or replace function app.assert_member(p_user uuid) returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_user is null then
    raise exception 'UNAUTHENTICATED: 需要登录成员身份' using errcode = '42501';
  end if;
  if not app.is_member(p_user) then
    raise exception 'FORBIDDEN: 不在成员白名单' using errcode = '42501';
  end if;
end;
$$;

revoke all on function app.assert_member(uuid) from public;

-- ---------------------------------------------------------------------------
-- 行级安全
-- ---------------------------------------------------------------------------

alter table public.members enable row level security;
alter table public.questions enable row level security;
alter table public.learning_progress enable row level security;
alter table public.review_records enable row level security;
alter table public.schedules enable row level security;

create policy members_read_members on public.members
  for select to authenticated
  using (app.is_member(auth.uid()));

create policy questions_read_members on public.questions
  for select to authenticated
  using (app.is_member(auth.uid()));

create policy learning_progress_read_members on public.learning_progress
  for select to authenticated
  using (app.is_member(auth.uid()));

create policy review_records_read_members on public.review_records
  for select to authenticated
  using (app.is_member(auth.uid()));

create policy schedules_read_members on public.schedules
  for select to authenticated
  using (app.is_member(auth.uid()));

-- ---------------------------------------------------------------------------
-- 权限：匿名无访问；登录成员只读；所有写入只经受控函数
-- ---------------------------------------------------------------------------

revoke all on table public.members, public.questions, public.learning_progress,
                     public.review_records, public.schedules
  from public;
revoke all on table public.members, public.questions, public.learning_progress,
                     public.review_records, public.schedules
  from anon, authenticated;

grant select on table public.members, public.questions, public.learning_progress,
                      public.review_records, public.schedules
  to authenticated;

grant usage on schema app to authenticated;