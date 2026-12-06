-- 成员时间记录：每条记录只归一位成员，ends_at 为空表示「进行中」。
-- 基线 schedules 存 participant_ids 数组（1~2 人）且 ends_at 非空；本迁移就地演进同一张表：
--   * 旧个人记录保留原 id / 时间 / 标题 / 创建者 / 版本 / 时间戳；
--   * 旧共同记录按成员拆成多条，原 id 归数组第一位，其余行用新 uuid；
--   * 所有拆分行 legacy_schedule_id 指回原记录 id，历史归属可追溯、零丢失。
-- 归属由 member_id + 同空间复合外键保证，created_by 只是审计人；空间内任意角色都可代记/编辑/删除。
-- 「每位成员最多一条进行中」既有服务端串行锁，也有唯一部分索引兜底。

-- 1. 归属列先加为可空，回填后再收紧 -------------------------------------------------
alter table public.schedules add column member_id uuid;
alter table public.schedules add column legacy_schedule_id uuid;

-- 2. 旧的参与人触发器与人数约束下线，改为单成员归属 -------------------------------
drop trigger if exists schedules_validate on public.schedules;
drop function if exists app.schedules_validate();
alter table public.schedules drop constraint if exists schedules_participants_size;
alter table public.schedules alter column participant_ids drop not null;

-- 3. 回填归属：数组第一位保留原行；共同记录标记历史来源 ---------------------------
update public.schedules s set
  member_id = coalesce(
    case
      when exists (select 1 from public.members m where m.space_id = s.space_id and m.id = s.participant_ids[1])
        then s.participant_ids[1]
    end,
    s.created_by),
  legacy_schedule_id = case when cardinality(s.participant_ids) > 1 then s.id end;

-- 4. 共同记录其余参与人各拆一行：新 uuid，其余字段原样保留 -----------------------
insert into public.schedules
  (id, space_id, title, starts_at, ends_at, created_by, version, created_at, updated_at, member_id, legacy_schedule_id)
select gen_random_uuid(), s.space_id, s.title, s.starts_at, s.ends_at, s.created_by, s.version,
       s.created_at, s.updated_at, s.participant_ids[i], s.id
  from public.schedules s
  cross join lateral generate_series(2, cardinality(s.participant_ids)) as i
 where cardinality(s.participant_ids) > 1
   and exists (select 1 from public.members m where m.space_id = s.space_id and m.id = s.participant_ids[i]);

-- 5. 收口：去掉旧数组列，归属必须存在且属于同一空间 -------------------------------
alter table public.schedules drop column participant_ids;
alter table public.schedules alter column member_id set not null;
alter table public.schedules add constraint schedules_space_member_fkey
  foreign key (space_id, member_id) references public.members (space_id, id);

-- 6. 结束时间可空（进行中）；完整记录仍要求 end > start ---------------------------
alter table public.schedules drop constraint if exists schedules_time_order;
alter table public.schedules alter column ends_at drop not null;
alter table public.schedules add constraint schedules_time_order
  check (ends_at is null or ends_at > starts_at);

-- 7. 标题可空：空串即「未命名记录」，长度上限保持不变 -----------------------------
alter table public.schedules drop constraint if exists schedules_title_length;
alter table public.schedules alter column title set default '';
alter table public.schedules add constraint schedules_title_length
  check (char_length(btrim(title)) <= 200);

-- 8. 约束级保证：每位成员在同一空间最多一条进行中的记录 ---------------------------
create unique index schedules_one_running_per_member_idx
  on public.schedules (space_id, member_id) where ends_at is null;
create index schedules_space_start_idx on public.schedules (space_id, starts_at);
create index schedules_space_legacy_idx on public.schedules (space_id, legacy_schedule_id)
  where legacy_schedule_id is not null;

comment on table public.schedules is
  '成员时间记录：每条只归一位成员；ends_at 为空表示进行中，同一成员同一空间最多一条进行中。日程不影响学习进度。';
comment on column public.schedules.member_id is '归属成员（(space_id,member_id) 复合外键，不能跨空间）；created_by 仅作审计。';
comment on column public.schedules.legacy_schedule_id is '历史来源：由旧共同日程拆出的每一行都指回原日程 id。';

-- 9. 记录 JSON：字段固定，不把空间内部列漏给前端 ---------------------------------
create function app.schedule_json(p_row public.schedules) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'id', p_row.id,
    'title', p_row.title,
    'starts_at', p_row.starts_at,
    'ends_at', p_row.ends_at,
    'member_id', p_row.member_id,
    'created_by', p_row.created_by,
    'version', p_row.version,
    'legacy_schedule_id', p_row.legacy_schedule_id);
$$;

-- 10. 查询：与窗口相交的记录都返回，进行中的记录（ends_at 为空）同样可见 ----------
create or replace function public.space_schedules(p_space uuid, p_start timestamptz, p_end timestamptz) returns jsonb
language plpgsql stable security definer set search_path='' as $$ declare result jsonb; begin
  perform app.assert_space(p_space);
  if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>interval '400 days' then
    raise exception 'INVALID_ARGUMENT: 时间窗无效';
  end if;
  select coalesce(jsonb_agg(app.schedule_json(s) order by s.starts_at, s.id), '[]'::jsonb) into result
    from public.schedules s
   where s.space_id=p_space and s.starts_at<p_end and (s.ends_at is null or s.ends_at>p_start);
  return result;
end $$;

-- 11. 保存：先开始（p_end 为空）立即落库；结束用同一条记录补 p_end ----------------
-- 旧带 p_participants 的签名整体下线，避免旧路径绕过单成员归属与两人限制。
drop function if exists public.space_save_schedule(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid[],integer,uuid);
create function public.space_save_schedule(p_space uuid, p_role uuid, p_id uuid, p_title text, p_start timestamptz,
  p_end timestamptz, p_member uuid, p_expected_version integer, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.schedules; payload jsonb; result jsonb; v_title text:=coalesce(btrim(p_title),''); v_found boolean:=false;
begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED: 需要当前角色'; end if;
  if p_id is null or p_member is null or p_start is null then
    raise exception 'INVALID_ARGUMENT: 请选择归属成员和开始时间';
  end if;
  if char_length(v_title)>200 then raise exception 'INVALID_ARGUMENT: 标题最多 200 字'; end if;
  if p_end is not null and p_end<=p_start then raise exception 'INVALID_ARGUMENT: 结束时间必须晚于开始时间'; end if;
  if not exists(select 1 from public.members m where m.space_id=p_space and m.id=p_member) then
    raise exception 'FORBIDDEN: 归属成员不属于该空间' using errcode='42501';
  end if;
  payload:=jsonb_build_object('op','time_record','role',p_role,'id',p_id,'title',v_title,'start',p_start,'end',p_end,
    'member',p_member,'version',p_expected_version);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  -- 同一空间的时间记录写入串行，避免两台设备同时开始、或同时更换归属时死锁。
  perform pg_advisory_xact_lock(hashtextextended('time:'||p_space::text,0));
  select * into s from public.schedules where id=p_id for update;
  v_found:=found;
  if v_found then
    if s.space_id<>p_space then raise exception 'FORBIDDEN: 时间记录不属于该空间' using errcode='42501'; end if;
    if s.version is distinct from p_expected_version then raise exception 'CONFLICT: 时间记录已修改'; end if;
  elsif p_expected_version is not null then
    raise exception 'CONFLICT: 时间记录已删除';
  end if;
  -- 每位成员最多一条进行中：第二次开始必须被拒，既不覆盖原记录也不会自动结束原记录。
  if p_end is null and exists(select 1 from public.schedules x
      where x.space_id=p_space and x.member_id=p_member and x.ends_at is null and x.id<>p_id) then
    raise exception 'ALREADY_RUNNING: 该成员已有进行中的记录，请先结束';
  end if;
  begin
    if v_found then
      update public.schedules
         set title=v_title, starts_at=p_start, ends_at=p_end, member_id=p_member,
             version=version+1, updated_at=now()
       where id=p_id returning * into s;
    else
      insert into public.schedules(id, space_id, title, starts_at, ends_at, member_id, created_by)
        values(p_id, p_space, v_title, p_start, p_end, p_member, p_role) returning * into s;
    end if;
  exception when unique_violation then
    raise exception 'ALREADY_RUNNING: 该成员已有进行中的记录，请先结束';
  end;
  return app.receipt(p_space,p_request_id,payload,app.schedule_json(s));
end $$;

-- 12. 删除：参数不变，空间内任意角色都可删除任一成员的记录 -----------------------
create or replace function public.space_delete_schedule(p_space uuid, p_role uuid, p_id uuid,
  p_expected_version integer, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$ declare s public.schedules; payload jsonb; result jsonb; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED: 需要当前角色'; end if;
  if p_id is null then raise exception 'INVALID_ARGUMENT: 缺少记录 id'; end if;
  payload:=jsonb_build_object('op','delete_schedule','role',p_role,'id',p_id,'version',p_expected_version);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('time:'||p_space::text,0));
  select * into s from public.schedules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND: 时间记录已删除'; end if;
  if s.space_id<>p_space then raise exception 'FORBIDDEN: 时间记录不属于该空间' using errcode='42501'; end if;
  if s.version is distinct from p_expected_version then raise exception 'CONFLICT: 时间记录已修改'; end if;
  delete from public.schedules where id=p_id;
  return app.receipt(p_space,p_request_id,payload,'{"deleted":true}'::jsonb);
end $$;

-- 13. 权限：内部 helper 与公开函数都先收回默认授权，只有 authenticated 能调 ------
revoke all on function app.schedule_json(public.schedules) from public, anon, authenticated;
revoke all on function public.space_schedules(uuid,timestamptz,timestamptz),
  public.space_save_schedule(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer,uuid),
  public.space_delete_schedule(uuid,uuid,uuid,integer,uuid) from public, anon;
grant execute on function public.space_schedules(uuid,timestamptz,timestamptz),
  public.space_save_schedule(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer,uuid),
  public.space_delete_schedule(uuid,uuid,uuid,integer,uuid) to authenticated;