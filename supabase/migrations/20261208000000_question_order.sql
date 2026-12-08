create table public.question_orders (
  space_id uuid not null references public.spaces(id) on delete cascade,
  role_id uuid not null,
  kind text not null check (kind in ('library','review')),
  question_ids uuid[] not null default '{}',
  version integer not null default 1,
  primary key(space_id, role_id, kind),
  foreign key(space_id,role_id) references public.members(space_id,id) on delete cascade
);
alter table public.question_orders enable row level security;
revoke all on public.question_orders from public, anon, authenticated;
create function public.space_question_order(p_space uuid,p_role uuid,p_kind text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb; begin
  perform app.assert_space(p_space,p_role);
  if p_kind not in ('library','review') then raise exception 'INVALID_ARGUMENT'; end if;
  select jsonb_build_object('ids',coalesce((select jsonb_agg(x.id order by x.ord) from unnest(question_ids) with ordinality x(id,ord) join public.questions q on q.id=x.id and q.space_id=p_space),'[]'::jsonb),'version',version) into result from public.question_orders where space_id=p_space and role_id=p_role and kind=p_kind;
  return coalesce(result,jsonb_build_object('ids','[]'::jsonb,'version',0));
end $$;
create function public.space_save_question_order(p_space uuid,p_role uuid,p_kind text,p_ids uuid[],p_version integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare current_version integer; begin
  perform app.assert_space(p_space,p_role);
  if p_kind not in ('library','review') or p_ids is null or cardinality(p_ids) > 10000 or array_position(p_ids,null) is not null or cardinality(p_ids) <> (select count(distinct id) from unnest(p_ids) id) or exists(select 1 from unnest(p_ids) id where not exists(select 1 from public.questions q where q.space_id=p_space and q.id=id)) then raise exception 'INVALID_ARGUMENT'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_space::text || ':' || p_role::text || ':' || p_kind,0));
  select version into current_version from public.question_orders where space_id=p_space and role_id=p_role and kind=p_kind;
  if coalesce(current_version,0) <> p_version then raise exception 'CONFLICT: 排序已在其他设备修改'; end if;
  insert into public.question_orders(space_id,role_id,kind,question_ids,version) values(p_space,p_role,p_kind,p_ids,p_version+1)
  on conflict(space_id,role_id,kind) do update set question_ids=excluded.question_ids,version=excluded.version;
  return jsonb_build_object('ids',to_jsonb(p_ids),'version',p_version+1);
end $$;
revoke all on function public.space_question_order(uuid,uuid,text),public.space_save_question_order(uuid,uuid,text,uuid[],integer) from public,anon;
grant execute on function public.space_question_order(uuid,uuid,text),public.space_save_question_order(uuid,uuid,text,uuid[],integer) to authenticated;
