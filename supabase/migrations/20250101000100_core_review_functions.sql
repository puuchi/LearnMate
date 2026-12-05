-- 双人学习 · 首个里程碑：今日题单、标记已学、题目保存、评价与撤销
--
-- 与 docs/core-contract.md 的 RPC 合约一一对应：
--   get_today / mark_learned / save_question / submit_review / set_partner_request / undo_review
--
-- 排期统一由「当天第一条有效评价前的状态」重算，因此同日多次评价、撤销都与顺序无关：
--   * 当天任一失败：从当天起始档退一档（最低第 1 档），进入巩固，次日再做。
--   * 全部成功且当天是首次评价：定到第 1 档，次日再做。
--   * 全部成功且当天是巩固日：清除巩固，沿用退回后的档位排期。
--   * 全部成功且正常到期：进一档（末档封顶），按新档间隔排期。
--   * 仅因旧保留被提前补问且当天只有互测：成功不改变到期日与档位；失败仍排明天。

-- ---------------------------------------------------------------------------
-- 排期重算：给定学习者、题目和业务日期，返回当天应有的档位/巩固/到期日
-- ---------------------------------------------------------------------------
create or replace function app.recompute_schedule(
  p_learner uuid,
  p_question uuid,
  p_today date
) returns table (p_stage integer, p_reinforcement boolean, p_due_date date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_day_first public.review_records;
  v_modes text[];
  v_has_fail boolean;
  v_first_eval boolean;
  v_only_partner boolean;
  v_base_stage integer;
  v_base_reinforcement boolean;
  v_base_due date;
  v_stage integer;
  v_reinforcement boolean;
  v_due date;
begin
  -- 当日起点：当天第一条记录（哪怕后来被撤销）的 before_snapshot 就是当天评价前的状态。
  select r.* into v_day_first
    from public.review_records r
   where r.learner_id = p_learner
     and r.question_id = p_question
     and r.business_date = p_today
   order by r.seq
   limit 1;

  if not found then
    -- 今天还没有任何评价：保持现状（新提交前的调用走这条路径）
    select lp.stage, lp.reinforcement, lp.due_date
      into v_stage, v_reinforcement, v_due
      from public.learning_progress lp
     where lp.learner_id = p_learner and lp.question_id = p_question;
    if not found then
      raise exception 'NO_PROGRESS: 该成员尚未学过这道题' using errcode = 'P0002';
    end if;
    return query select v_stage, v_reinforcement, v_due;
    return;
  end if;

  v_base_stage := coalesce((v_day_first.before_snapshot ->> 'stage')::integer, 1);
  v_base_reinforcement := coalesce((v_day_first.before_snapshot ->> 'reinforcement')::boolean, false);
  v_base_due := (v_day_first.before_snapshot ->> 'due_date')::date;

  select array_agg(r.mode order by r.seq), bool_or(r.rating = 'unmastered')
    into v_modes, v_has_fail
    from public.review_records r
   where r.learner_id = p_learner
     and r.question_id = p_question
     and r.business_date = p_today
     and r.undone_at is null;

  if v_modes is null then
    -- 当天的评价全被撤销：还原到当日起点
    return query select v_base_stage, v_base_reinforcement, v_base_due;
    return;
  end if;
  v_only_partner := not ('personal' = any (v_modes));


  select not exists (
    select 1 from public.review_records r
     where r.learner_id = p_learner
       and r.question_id = p_question
       and r.business_date < p_today
       and r.undone_at is null
  ) into v_first_eval;

  v_stage := v_base_stage;
  v_reinforcement := v_base_reinforcement;
  v_due := v_base_due;

  if coalesce(v_has_fail, false) then
    v_stage := greatest(1, v_base_stage - 1);
    v_reinforcement := true;
    v_due := p_today + 1;
  elsif v_only_partner and v_base_due > p_today then
    -- 跨日提前补问成功：只完成互测，不动到期日与档位
    null;
  elsif v_base_reinforcement then
    v_reinforcement := false;
    v_due := p_today + app.interval_days(v_base_stage);
  elsif v_first_eval then
    v_stage := 1;
    v_reinforcement := false;
    v_due := p_today + 1;
  else
    v_stage := least(6, v_base_stage + 1);
    v_reinforcement := false;
    v_due := p_today + app.interval_days(v_stage);
  end if;

  return query select v_stage, v_reinforcement, v_due;
end;
$$;

revoke all on function app.recompute_schedule(uuid, uuid, date) from public;

-- ---------------------------------------------------------------------------
-- get_today
-- ---------------------------------------------------------------------------
create or replace function public.get_today(p_learner uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_today date := app.business_today();
  v_items jsonb;
begin
  perform app.assert_member(v_actor);
  if not app.is_member(p_learner) then
    raise exception 'FORBIDDEN: 学习者不在成员白名单' using errcode = '42501';
  end if;

  with prog as (
    select lp.learner_id, lp.question_id, lp.first_learned_on, lp.stage, lp.reinforcement,
           lp.due_date, lp.partner_requested_on, lp.version
      from public.learning_progress lp
     where lp.learner_id = p_learner
  ), recs as (
    select r.question_id, r.mode, r.seq, r.before_snapshot
      from public.review_records r
     where r.learner_id = p_learner
       and r.business_date = v_today
       and r.undone_at is null
  ), based as (
    select prog.*,
           coalesce(
             f.snapshot,
             app.progress_snapshot(prog.stage, prog.reinforcement, prog.due_date,
                                   prog.first_learned_on, prog.partner_requested_on, prog.version)
           ) as snapshot,
           exists (select 1 from recs c where c.question_id = prog.question_id and c.mode = 'personal') as personal_done,
           exists (select 1 from recs c where c.question_id = prog.question_id and c.mode = 'partner') as partner_done
      from prog
      left join lateral (
        select c.before_snapshot as snapshot
          from recs c
         where c.question_id = prog.question_id
         order by c.seq
         limit 1
      ) f on true
  ), calc as (
    select based.*,
           (based.snapshot ->> 'first_learned_on')::date as snapshot_first_learned,
           (based.snapshot ->> 'due_date')::date as snapshot_due,
           (
             not based.personal_done
             and not based.partner_done
             and (
               (based.snapshot ->> 'due_date')::date <= v_today
               or (based.snapshot ->> 'first_learned_on')::date = v_today
             )
           ) as is_personal_pending
      from based
  ), items as (
    select calc.*,
           (
             not calc.partner_done
             and (calc.is_personal_pending or calc.partner_requested_on is not null)
           ) as is_partner_pending,
           case
             when calc.snapshot_first_learned = v_today then 'new'
             when calc.snapshot_due < v_today then 'overdue'
             when calc.snapshot_due = v_today then 'due'
             when calc.partner_requested_on is not null then 'retained'
             else 'completed'
           end as reason
      from calc
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'question_id', i.question_id,
               'title', q.title,
               'answer_markdown', q.answer_markdown,
               'source', q.source,
               'question_version', q.version,
               'version', i.version,
               'first_learned_on', i.first_learned_on,
               'due_date', i.due_date,
               'stage', i.stage,
               'reinforcement', i.reinforcement,
               'partner_requested_on', i.partner_requested_on,
               'personal_pending', i.is_personal_pending,
               'partner_pending', i.is_partner_pending,
               'completed_today', (not i.is_personal_pending and not i.is_partner_pending),
               'reason', i.reason
             )
             order by i.due_date, i.first_learned_on, q.title, i.question_id
           ),
           '[]'::jsonb
         )
    into v_items
    from items i
    join public.questions q on q.id = i.question_id
   where i.personal_done
      or i.partner_done
      or i.is_personal_pending
      or i.partner_requested_on is not null;

  return jsonb_build_object(
    'business_date', v_today,
    'learner_id', p_learner,
    'items', v_items
  );
end;
$$;

revoke all on function public.get_today(uuid) from public, anon;
grant execute on function public.get_today(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- mark_learned：首学创建进度；重复标记不重置已有阶段；无答案不可学习
-- ---------------------------------------------------------------------------
create or replace function public.mark_learned(p_question_ids uuid[], p_learner_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_today date := app.business_today();
  v_learner uuid;
  v_count integer;
begin
  perform app.assert_member(v_actor);

  if p_question_ids is null or cardinality(p_question_ids) = 0 then
    return;
  end if;
  if p_learner_ids is null or cardinality(p_learner_ids) = 0 then
    raise exception 'LEARNER_REQUIRED: 需要至少一位学习者' using errcode = '22023';
  end if;

  foreach v_learner in array p_learner_ids loop
    if not app.is_member(v_learner) then
      raise exception 'FORBIDDEN: 学习者不在成员白名单' using errcode = '42501';
    end if;
  end loop;

  select count(*) into v_count
    from unnest(p_question_ids) as x(id)
   where not exists (select 1 from public.questions q where q.id = x.id);
  if v_count > 0 then
    raise exception 'QUESTION_NOT_FOUND: 有题目不存在' using errcode = 'P0002';
  end if;

  select count(*) into v_count
    from public.questions q
   where q.id = any (p_question_ids)
     and btrim(coalesce(q.answer_markdown, '')) = '';
  if v_count > 0 then
    raise exception 'ANSWER_MISSING: % 道题还没有答案，补全后才能标记已学', v_count using errcode = 'P0001';
  end if;

  insert into public.learning_progress
    (learner_id, question_id, first_learned_on, stage, reinforcement, due_date, version)
  select d.learner_id, d.question_id, v_today, 1, false, v_today, 1
    from (
      select distinct l.id as learner_id, q.id as question_id
        from unnest(p_learner_ids) as l(id)
        cross join unnest(p_question_ids) as q(id)
    ) d
  on conflict (learner_id, question_id) do nothing;
end;
$$;

revoke all on function public.mark_learned(uuid[], uuid[]) from public, anon;
grant execute on function public.mark_learned(uuid[], uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- save_question：基础编辑，新建时版本参数为 null，已有时校验版本
-- ---------------------------------------------------------------------------
create or replace function public.save_question(
  p_id uuid,
  p_title text,
  p_answer text,
  p_source text,
  p_expected_version integer
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_id uuid := p_id;
  v_row public.questions;
begin
  perform app.assert_member(v_actor);

  if p_title is null or btrim(p_title) = '' then
    raise exception 'TITLE_REQUIRED: 题干不能为空' using errcode = '22023';
  end if;
  if v_id is null then
    v_id := gen_random_uuid();
  end if;

  select q.* into v_row from public.questions q where q.id = v_id for update;

  if found then
    if p_expected_version is null then
      raise exception 'VERSION_REQUIRED: 编辑已有题必须带版本' using errcode = 'P0001';
    end if;
    if p_expected_version <> v_row.version then
      raise exception 'CONFLICT: 题目已被修改，请刷新后重试' using errcode = 'P0001';
    end if;
    update public.questions q
       set title = btrim(p_title),
           answer_markdown = coalesce(p_answer, ''),
           source = p_source,
           version = q.version + 1,
           updated_at = now()
     where q.id = v_id
     returning q.* into v_row;
  else
    if p_expected_version is not null then
      raise exception 'NOT_FOUND: 题目不存在' using errcode = 'P0002';
    end if;
    insert into public.questions (id, title, answer_markdown, source, version)
    values (v_id, btrim(p_title), coalesce(p_answer, ''), p_source, 1)
    returning * into v_row;
  end if;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.save_question(uuid, text, text, text, integer) from public, anon;
grant execute on function public.save_question(uuid, text, text, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- set_partner_request：本人设置/取消等待搭档提问
-- ---------------------------------------------------------------------------
create or replace function public.set_partner_request(
  p_question uuid,
  p_waiting boolean,
  p_expected_version integer
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_today date := app.business_today();
  v_progress public.learning_progress;
  v_target date;
  v_version integer;
begin
  perform app.assert_member(v_actor);

  if p_waiting is null then
    raise exception 'INVALID_ARGUMENT: p_waiting 不能为空' using errcode = '22023';
  end if;

  select lp.* into v_progress
    from public.learning_progress lp
   where lp.learner_id = v_actor and lp.question_id = p_question
   for update;
  if not found then
    raise exception 'NOT_LEARNED: 只能设置自己学过的题' using errcode = 'P0002';
  end if;

  if p_expected_version is null or p_expected_version <> v_progress.version then
    raise exception 'CONFLICT: 进度已被修改，请刷新后重试' using errcode = 'P0001';
  end if;

  if p_waiting and exists (
    select 1 from public.review_records r
     where r.learner_id = v_actor
       and r.question_id = p_question
       and r.business_date = v_today
       and r.mode = 'partner'
       and r.undone_at is null
  ) then
    raise exception 'ALREADY_COMPLETED: 今天已完成互测，不能再加入今日互测' using errcode = 'P0001';
  end if;

  if p_waiting then
    v_target := coalesce(v_progress.partner_requested_on, v_today);
  else
    v_target := null;
  end if;

  if v_target is distinct from v_progress.partner_requested_on then
    update public.learning_progress lp
       set partner_requested_on = v_target,
           partner_request_changed_at_version = lp.version + 1,
           version = lp.version + 1,
           updated_at = now()
     where lp.learner_id = v_actor and lp.question_id = p_question
     returning lp.version into v_version;
  else
    -- 已是目标状态：保持原值（保留原起始日期），版本不变
    v_version := v_progress.version;
  end if;

  return jsonb_build_object('version', v_version);
end;
$$;

revoke all on function public.set_partner_request(uuid, boolean, integer) from public, anon;
grant execute on function public.set_partner_request(uuid, boolean, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- submit_review：一次事务完成校验、幂等、记录、排期与保留状态
-- ---------------------------------------------------------------------------
create or replace function public.submit_review(
  p_learner uuid,
  p_question uuid,
  p_mode text,
  p_rating text,
  p_partner_request boolean,
  p_seen_date date,
  p_expected_version integer,
  p_request_id uuid
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_today date := app.business_today();
  v_progress public.learning_progress;
  v_existing public.review_records;
  v_first public.review_records;
  v_snapshot jsonb;
  v_question_version integer;
  v_mode_done boolean;
  v_personal_done boolean;
  v_partner_done boolean;
  v_personal_pending boolean;
  v_partner_pending boolean;
  v_base_due date;
  v_first_learned date;
  v_retention_before date;
  v_retention_after date;
  v_record_id uuid;
  v_schedule record;
  v_new_version integer;
begin
  perform app.assert_member(v_actor);

  if not app.is_member(p_learner) then
    raise exception 'FORBIDDEN: 学习者不在成员白名单' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('personal', 'partner') then
    raise exception 'INVALID_MODE: 模式只能是 personal 或 partner' using errcode = '22023';
  end if;
  if p_rating is null or p_rating not in ('mastered', 'unmastered') then
    raise exception 'INVALID_RATING: 评价只能是 mastered 或 unmastered' using errcode = '22023';
  end if;
  if p_mode = 'personal' and v_actor <> p_learner then
    raise exception 'FORBIDDEN: 个人评价只能写本人' using errcode = '42501';
  end if;
  if p_mode = 'partner' and v_actor = p_learner then
    raise exception 'FORBIDDEN: 互测评价要写给搭档' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'REQUEST_REQUIRED: 缺少请求 ID' using errcode = '22023';
  end if;

  -- 锁定该学习者该题进度：并发提交在此串行化
  select lp.* into v_progress
    from public.learning_progress lp
   where lp.learner_id = p_learner and lp.question_id = p_question
   for update;
  if not found then
    raise exception 'NOT_LEARNED: 只有学过的题才能评价' using errcode = 'P0002';
  end if;

  -- 同一请求 ID 重试：先返回原回执（较早日期的原请求也一样）
  select r.* into v_existing
    from public.review_records r
   where r.request_id = p_request_id;
  if found then
    if v_existing.actor_id <> v_actor
       or v_existing.learner_id <> p_learner
       or v_existing.question_id <> p_question
       or v_existing.mode <> p_mode
       or v_existing.rating <> p_rating
       or v_existing.partner_request is distinct from p_partner_request
       or v_existing.seen_date is distinct from p_seen_date
       or v_existing.expected_version is distinct from p_expected_version then
      raise exception 'REQUEST_MISMATCH: 同一请求 ID 的内容不一致' using errcode = '22000';
    end if;
    if v_existing.undone_at is not null then
      raise exception 'REQUEST_UNDONE: 该请求已撤销，请使用新的请求 ID' using errcode = 'P0001';
    end if;
    return jsonb_build_object(
      'record_id', v_existing.id,
      'due_date', v_existing.after_due_date,
      'version', v_existing.after_version
    );
  end if;

  if p_seen_date is null or p_seen_date <> v_today then
    raise exception 'DATE_CHANGED: 题卡日期已过期（今天 %），请刷新后重试', v_today using errcode = 'P0001';
  end if;

  select exists (
    select 1 from public.review_records r
     where r.learner_id = p_learner
       and r.question_id = p_question
       and r.business_date = v_today
       and r.mode = p_mode
       and r.undone_at is null
  ) into v_mode_done;
  if v_mode_done then
    raise exception 'ALREADY_COMPLETED: 今天已完成这条评价' using errcode = 'P0001';
  end if;

  -- 当日起点：第一条有效评价前的进度与保留状态
  select r.* into v_first
    from public.review_records r
   where r.learner_id = p_learner
     and r.question_id = p_question
     and r.business_date = v_today
     and r.undone_at is null
   order by r.seq
   limit 1;

  if found then
    v_snapshot := v_first.before_snapshot;
  else
    v_snapshot := app.progress_snapshot(
      v_progress.stage, v_progress.reinforcement, v_progress.due_date,
      v_progress.first_learned_on, v_progress.partner_requested_on, v_progress.version
    );
  end if;

  v_base_due := (v_snapshot ->> 'due_date')::date;
  v_first_learned := (v_snapshot ->> 'first_learned_on')::date;

  select exists (
    select 1 from public.review_records r
     where r.learner_id = p_learner and r.question_id = p_question
       and r.business_date = v_today and r.mode = 'personal' and r.undone_at is null
  ) into v_personal_done;
  select exists (
    select 1 from public.review_records r
     where r.learner_id = p_learner and r.question_id = p_question
       and r.business_date = v_today and r.mode = 'partner' and r.undone_at is null
  ) into v_partner_done;

  v_personal_pending := not v_personal_done and not v_partner_done
    and (v_base_due <= v_today or v_first_learned = v_today);
  v_partner_pending := not v_partner_done
    and (v_personal_pending or v_progress.partner_requested_on is not null);

  if p_mode = 'personal' and not v_personal_pending then
    raise exception 'NOT_IN_QUEUE: 这道题今天不在个人待做队列' using errcode = 'P0001';
  end if;
  if p_mode = 'partner' and not v_partner_pending then
    raise exception 'NOT_IN_QUEUE: 这道题今天不在互测队列' using errcode = 'P0001';
  end if;

  if p_expected_version is null or p_expected_version <> v_progress.version then
    raise exception 'CONFLICT: 进度已被修改，请刷新后重试' using errcode = 'P0001';
  end if;

  select q.version into v_question_version from public.questions q where q.id = p_question;
  if v_question_version is null then
    raise exception 'QUESTION_NOT_FOUND: 题目不存在' using errcode = 'P0002';
  end if;

  -- 保留状态转移：个人模式按选择设置/取消（null 表示不变），互测完成即解除等待
  v_retention_before := v_progress.partner_requested_on;
  if p_mode = 'partner' then
    v_retention_after := null;
  elsif p_partner_request is true then
    v_retention_after := coalesce(v_progress.partner_requested_on, v_today);
  elsif p_partner_request is false then
    v_retention_after := null;
  else
    v_retention_after := v_progress.partner_requested_on;
  end if;

  insert into public.review_records (
    request_id, actor_id, learner_id, question_id, question_version,
    mode, rating, partner_request, business_date, seen_date,
    before_snapshot, retention_before, expected_version
  ) values (
    p_request_id, v_actor, p_learner, p_question, v_question_version,
    p_mode, p_rating, p_partner_request, v_today, p_seen_date,
    app.progress_snapshot(v_progress.stage, v_progress.reinforcement, v_progress.due_date,
      v_progress.first_learned_on, v_progress.partner_requested_on, v_progress.version),
    v_retention_before, p_expected_version
  )
  returning id into v_record_id;

  select * into v_schedule from app.recompute_schedule(p_learner, p_question, v_today);

  update public.learning_progress lp
     set stage = v_schedule.p_stage,
         reinforcement = v_schedule.p_reinforcement,
         due_date = v_schedule.p_due_date,
         partner_requested_on = v_retention_after,
         version = lp.version + 1,
         updated_at = now()
   where lp.learner_id = p_learner and lp.question_id = p_question
   returning lp.version into v_new_version;

  update public.review_records r
     set after_due_date = v_schedule.p_due_date,
         after_version = v_new_version,
         retention_after = v_retention_after
   where r.id = v_record_id;

  return jsonb_build_object(
    'record_id', v_record_id,
    'due_date', v_schedule.p_due_date,
    'version', v_new_version
  );
end;
$$;

revoke all on function public.submit_review(uuid, uuid, text, text, boolean, date, integer, uuid) from public, anon;
grant execute on function public.submit_review(uuid, uuid, text, text, boolean, date, integer, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- undo_review：撤销本人当天最近一条有效评价，按剩余记录重算
-- ---------------------------------------------------------------------------
create or replace function public.undo_review(p_record_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_today date := app.business_today();
  v_record public.review_records;
  v_progress public.learning_progress;
  v_schedule record;
  v_retention date;
  v_new_version integer;
begin
  perform app.assert_member(v_actor);

  select r.* into v_record
    from public.review_records r
   where r.id = p_record_id
   for update;
  if not found then
    raise exception 'NOT_FOUND: 评价记录不存在' using errcode = 'P0002';
  end if;
  if v_record.undone_at is not null then
    raise exception 'ALREADY_UNDONE: 这条评价已经撤销' using errcode = 'P0001';
  end if;
  if v_record.actor_id <> v_actor then
    raise exception 'FORBIDDEN: 只能撤销自己提交的评价' using errcode = '42501';
  end if;
  if v_record.business_date <> v_today then
    raise exception 'DATE_CHANGED: 只能撤销今天的评价（今天 %）', v_today using errcode = 'P0001';
  end if;

  select lp.* into v_progress
    from public.learning_progress lp
   where lp.learner_id = v_record.learner_id and lp.question_id = v_record.question_id
   for update;
  if not found then
    raise exception 'NO_PROGRESS: 该成员尚未学过这道题' using errcode = 'P0002';
  end if;

  if p_expected_version is null or p_expected_version <> v_progress.version then
    raise exception 'CONFLICT: 进度已被修改，请刷新后重试' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.review_records r
     where r.learner_id = v_record.learner_id
       and r.question_id = v_record.question_id
       and r.undone_at is null
       and r.seq > v_record.seq
  ) then
    raise exception 'NOT_LATEST: 只能撤销最近一条有效评价' using errcode = 'P0001';
  end if;

  update public.review_records r set undone_at = now() where r.id = v_record.id;

  select * into v_schedule
    from app.recompute_schedule(v_record.learner_id, v_record.question_id, v_today);

  -- 撤销只还原本次评价造成的保留变化；之后独立的保留变更优先保留
  if v_progress.partner_request_changed_at_version <= v_record.after_version
     and v_progress.partner_requested_on is not distinct from v_record.retention_after then
    v_retention := v_record.retention_before;
  else
    v_retention := v_progress.partner_requested_on;
  end if;

  update public.learning_progress lp
     set stage = v_schedule.p_stage,
         reinforcement = v_schedule.p_reinforcement,
         due_date = v_schedule.p_due_date,
         partner_requested_on = v_retention,
         version = lp.version + 1,
         updated_at = now()
   where lp.learner_id = v_record.learner_id and lp.question_id = v_record.question_id
   returning lp.version into v_new_version;

  return jsonb_build_object(
    'due_date', v_schedule.p_due_date,
    'version', v_new_version
  );
end;
$$;

revoke all on function public.undo_review(uuid, integer) from public, anon;
grant execute on function public.undo_review(uuid, integer) to authenticated;

-- 内部辅助函数不给客户端执行权限
revoke all on function app.recompute_schedule(uuid, uuid, date) from authenticated, anon;
revoke all on function app.business_today() from authenticated, anon;
revoke all on function app.assert_member(uuid) from authenticated, anon;
revoke all on function app.interval_days(integer) from authenticated, anon;
revoke all on function app.progress_snapshot(integer, boolean, date, date, date, integer) from authenticated, anon;