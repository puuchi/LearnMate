-- Capture a deleted row in the existing idempotent receipt so an undo can restore its identity and audit fields.
create or replace function public.space_delete_schedule(p_space uuid, p_role uuid, p_id uuid,
  p_expected_version integer, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.schedules; payload jsonb; result jsonb; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED'; end if;
  if p_id is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','delete_schedule','role',p_role,'id',p_id,'version',p_expected_version);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('time:'||p_space::text,0));
  select * into s from public.schedules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND: 时间记录已删除'; end if;
  if s.space_id<>p_space then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if s.version is distinct from p_expected_version then raise exception 'CONFLICT: 时间记录已修改'; end if;
  delete from public.schedules where id=p_id;
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('deleted',true,'before',to_jsonb(s)));
end $$;

create table public.schedule_delete_undos (
  space_id uuid not null references public.spaces(id) on delete cascade,
  deletion_request_id uuid not null,
  primary key(space_id,deletion_request_id)
);
alter table public.schedule_delete_undos enable row level security;
revoke all on public.schedule_delete_undos from public, anon, authenticated;

create function public.space_restore_deleted_schedule(p_space uuid,p_role uuid,p_delete_request_id uuid,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare deletion public.import_batches; snapshot public.schedules; restored public.schedules; payload jsonb; result jsonb; begin
  perform app.assert_space(p_space,p_role);
  if p_role is null or p_delete_request_id is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','restore_schedule','role',p_role,'delete_request',p_delete_request_id);
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('time:'||p_space::text,0));
  select * into deletion from public.import_batches where space_id=p_space and request_id=p_delete_request_id;
  if not found or deletion.payload->>'op'<>'delete_schedule' or deletion.response->'before' is null then raise exception 'NOT_FOUND: 找不到删除记录'; end if;
  if exists(select 1 from public.schedule_delete_undos where space_id=p_space and deletion_request_id=p_delete_request_id) then raise exception 'CONFLICT: 删除已撤销'; end if;
  snapshot:=jsonb_populate_record(null::public.schedules,deletion.response->'before');
  if snapshot.space_id<>p_space or exists(select 1 from public.schedules where id=snapshot.id) then raise exception 'CONFLICT: 时间记录已改变'; end if;
  if snapshot.ends_at is null and exists(select 1 from public.schedules where space_id=p_space and member_id=snapshot.member_id and ends_at is null) then raise exception 'ALREADY_RUNNING: 该成员已有进行中的记录'; end if;
  insert into public.schedules(id,space_id,title,starts_at,ends_at,member_id,created_by,version,legacy_schedule_id,created_at,updated_at)
    values(snapshot.id,snapshot.space_id,snapshot.title,snapshot.starts_at,snapshot.ends_at,snapshot.member_id,snapshot.created_by,snapshot.version+1,snapshot.legacy_schedule_id,snapshot.created_at,now()) returning * into restored;
  insert into public.schedule_delete_undos(space_id,deletion_request_id) values(p_space,p_delete_request_id);
  return app.receipt(p_space,p_request_id,payload,app.schedule_json(restored));
end $$;
revoke all on function public.space_restore_deleted_schedule(uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.space_restore_deleted_schedule(uuid,uuid,uuid,uuid) to authenticated;
