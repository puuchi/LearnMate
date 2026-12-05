-- 统一角色题单、评价、当天稍后再练和撤销。
create function public.space_today(p_space uuid,p_role uuid,p_source uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare d date:=app.business_today(); result jsonb; last_row jsonb;
begin
  perform app.assert_space(p_space,p_role); perform app.assert_space(p_space,p_source);
  if p_role is null or p_source is null then raise exception 'ROLE_REQUIRED'; end if;
  select jsonb_build_object('record_id',r.id,'question_id',r.question_id,'version',lp.version) into last_row
  from public.review_records r join public.learning_progress lp on lp.learner_id=r.learner_id and lp.question_id=r.question_id
  where r.space_id=p_space and r.learner_id=p_role and r.business_date=d and r.undone_at is null
  order by r.seq desc limit 1;
  with candidates as (
    select q.*,lp.learner_id,lp.first_learned_on,lp.due_date,lp.stage,lp.reinforcement,
      lp.practice_again_on,lp.version as progress_version,
      exists(select 1 from public.review_records r where r.learner_id=p_role and r.question_id=q.id and r.business_date=d and r.undone_at is null) as reviewed,
      (select r.id from public.review_records r where r.learner_id=p_role and r.question_id=q.id and r.business_date=d and r.undone_at is null order by r.seq desc limit 1) as latest_id,
      (select r.before_snapshot from public.review_records r where r.learner_id=p_role and r.question_id=q.id and r.business_date=d order by r.seq limit 1) as day_base
    from public.questions q join public.question_uploads u on u.question_id=q.id and u.role_id=p_source
    left join public.learning_progress lp on lp.question_id=q.id and lp.learner_id=p_role
    where q.space_id=p_space and u.space_id=p_space
  ), calculated as (
    select c.*, (c.learner_id is not null and ((not c.reviewed and c.due_date<=d) or c.practice_again_on=d)) as is_pending
    from candidates c
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'question_id',c.id,'title',c.title,'answer_markdown',c.answer_markdown,'source',c.source,
    'question_version',c.version,'version',coalesce(c.progress_version,0),
    'first_learned_on',c.first_learned_on,'due_date',c.due_date,'stage',coalesce(c.stage,1),
    'reinforcement',coalesce(c.reinforcement,false),'practice_again_on',c.practice_again_on,
    'learned',c.learner_id is not null,'pending',coalesce(c.is_pending,false),
    'can_start',btrim(c.answer_markdown)<>'' and (c.learner_id is null or coalesce(c.is_pending,false)),
    'completed_today',c.reviewed,'latest_record_id',c.latest_id,
    'uploaded_by',coalesce((select jsonb_agg(u.role_id order by u.role_id) from public.question_uploads u where u.question_id=c.id),'[]'::jsonb),
    'reason',case when c.learner_id is null then 'unlearned' when c.practice_again_on=d then 'again'
      when coalesce((c.day_base->>'first_learned_on')::date,c.first_learned_on)=d then 'new'
      when coalesce((c.day_base->>'due_date')::date,c.due_date)<d then 'overdue'
      when coalesce((c.day_base->>'due_date')::date,c.due_date)=d then 'due' else 'completed' end
  ) order by c.due_date nulls last,c.title,c.id),'[]'::jsonb) into result from calculated c;
  return jsonb_build_object('business_date',d,'role_id',p_role,'source_id',p_source,'items',result,'last_review',last_row);
end $$;

create function public.space_submit(p_space uuid,p_role uuid,p_question uuid,p_rating text,
 p_seen_date date,p_expected_version integer,p_question_version integer,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  d date:=app.business_today(); lp public.learning_progress; q public.questions; payload jsonb; receipt jsonb;
  was_new boolean:=false; already boolean; rec_id uuid; calculation record; new_version integer; snapshot jsonb;
begin
  perform app.assert_space(p_space,p_role);
  if p_role is null or p_question is null or p_rating is null or p_rating not in ('mastered','unmastered') then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','review','role',p_role,'question',p_question,'rating',p_rating,
    'date',p_seen_date,'version',p_expected_version,'question_version',p_question_version);
  receipt:=app.replay(p_space,p_request_id,payload); if receipt is not null then return receipt; end if;
  if p_seen_date is null or p_seen_date<>d then raise exception 'DATE_CHANGED: 请刷新题单'; end if;
  perform pg_advisory_xact_lock(hashtextextended('progress:'||p_role::text||':'||p_question::text,0));
  select * into q from public.questions where id=p_question and space_id=p_space for share;
  if not found then raise exception 'FORBIDDEN: 题目不属于该空间' using errcode='42501'; end if;
  if q.version is distinct from p_question_version then raise exception 'CONFLICT: 题目已修改，请刷新'; end if;
  if btrim(q.answer_markdown)='' then raise exception 'ANSWER_MISSING: 请先补充答案'; end if;
  if not exists(select 1 from public.question_uploads where question_id=p_question and space_id=p_space) then raise exception 'UPLOAD_REQUIRED: 请先确认上传归属'; end if;
  select * into lp from public.learning_progress where learner_id=p_role and question_id=p_question for update;
  if not found then
    if p_expected_version is distinct from 0 then raise exception 'CONFLICT: 进度已变化'; end if;
    insert into public.learning_progress(space_id,learner_id,question_id,first_learned_on,due_date)
      values(p_space,p_role,p_question,d,d) returning * into lp;
    was_new:=true;
  end if;
  select exists(select 1 from public.review_records where learner_id=p_role and question_id=p_question and business_date=d and undone_at is null) into already;
  if already and lp.practice_again_on is distinct from d then raise exception 'ALREADY_COMPLETED: 这题已完成'; end if;
  if not already and lp.due_date>d and lp.practice_again_on is distinct from d then raise exception 'NOT_IN_QUEUE: 尚未到期'; end if;
  if not was_new and lp.version is distinct from p_expected_version then raise exception 'CONFLICT: 进度已变化'; end if;
  snapshot:=app.progress_snapshot(lp.stage,lp.reinforcement,lp.due_date,lp.first_learned_on,null,lp.version)
    ||jsonb_build_object('practice_again_on',lp.practice_again_on);
  insert into public.review_records(space_id,request_id,actor_id,actor_session_id,learner_id,question_id,
    question_version,mode,rating,business_date,seen_date,expected_version,before_snapshot)
  values(p_space,p_request_id,p_role,auth.uid(),p_role,p_question,q.version,'personal',p_rating,d,d,p_expected_version,snapshot)
  returning id into rec_id;
  select * into calculation from app.recompute_schedule(p_role,p_question,d);
  update public.learning_progress set stage=calculation.p_stage,reinforcement=calculation.p_reinforcement,
    due_date=calculation.p_due_date,practice_again_on=null,version=version+1,updated_at=now()
    where learner_id=p_role and question_id=p_question returning version into new_version;
  update public.review_records set after_due_date=calculation.p_due_date,after_version=new_version where id=rec_id;
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('record_id',rec_id,'due_date',calculation.p_due_date,'version',new_version));
end $$;

create function public.space_again(p_space uuid,p_role uuid,p_question uuid,p_waiting boolean,
 p_seen_date date,p_expected_version integer,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=app.business_today(); lp public.learning_progress; payload jsonb; receipt jsonb; target date; v integer;
begin
  perform app.assert_space(p_space,p_role);
  if p_role is null or p_waiting is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','again','role',p_role,'question',p_question,'waiting',p_waiting,'date',p_seen_date,'version',p_expected_version);
  receipt:=app.replay(p_space,p_request_id,payload); if receipt is not null then return receipt; end if;
  if p_seen_date is null or p_seen_date<>d then raise exception 'DATE_CHANGED: 请刷新题单'; end if;
  perform pg_advisory_xact_lock(hashtextextended('progress:'||p_role::text||':'||p_question::text,0));
  select * into lp from public.learning_progress where space_id=p_space and learner_id=p_role and question_id=p_question for update;
  if not found then raise exception 'NOT_LEARNED'; end if;
  if lp.version is distinct from p_expected_version then raise exception 'CONFLICT: 进度已变化'; end if;
  if p_waiting and not exists(select 1 from public.review_records where learner_id=p_role and question_id=p_question and business_date=d and undone_at is null) then
    raise exception 'NOT_COMPLETED: 请先完成一次答题';
  end if;
  target:=case when p_waiting then d else null end; v:=lp.version;
  if target is distinct from lp.practice_again_on then
    update public.learning_progress set practice_again_on=target,again_changed_version=version+1,version=version+1,updated_at=now()
      where learner_id=p_role and question_id=p_question returning version into v;
  end if;
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('version',v));
end $$;

create function public.space_undo(p_space uuid,p_role uuid,p_record_id uuid,p_expected_version integer,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=app.business_today(); rec public.review_records; lp public.learning_progress; payload jsonb; receipt jsonb;
 calculation record; again_on date; v integer;
begin
  perform app.assert_space(p_space,p_role);
  if p_role is null then raise exception 'ROLE_REQUIRED'; end if;
  payload:=jsonb_build_object('op','undo','role',p_role,'record',p_record_id,'version',p_expected_version);
  receipt:=app.replay(p_space,p_request_id,payload); if receipt is not null then return receipt; end if;
  -- 一律先锁进度，再锁评价；与 submit/again 相同锁顺序。
  select * into rec from public.review_records where id=p_record_id and space_id=p_space and learner_id=p_role;
  if not found then raise exception 'FORBIDDEN: 评价不属于该角色和空间' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('progress:'||p_role::text||':'||rec.question_id::text,0));
  select * into lp from public.learning_progress where learner_id=p_role and question_id=rec.question_id for update;
  select * into rec from public.review_records where id=p_record_id for update;
  if rec.business_date<>d then raise exception 'DATE_CHANGED: 只能撤销今天的评价'; end if;
  if rec.undone_at is not null then raise exception 'ALREADY_UNDONE'; end if;
  if lp.version is distinct from p_expected_version then raise exception 'CONFLICT: 进度已变化'; end if;
  if exists(select 1 from public.review_records where learner_id=p_role and question_id=rec.question_id and undone_at is null and seq>rec.seq) then raise exception 'NOT_LATEST: 只能撤销最近有效评价'; end if;
  update public.review_records set undone_at=now() where id=p_record_id;
  select * into calculation from app.recompute_schedule(p_role,rec.question_id,d);
  if lp.again_changed_version>rec.after_version then again_on:=lp.practice_again_on;
  else again_on:=(rec.before_snapshot->>'practice_again_on')::date; end if;
  update public.learning_progress set stage=calculation.p_stage,reinforcement=calculation.p_reinforcement,
    due_date=calculation.p_due_date,practice_again_on=again_on,version=version+1,updated_at=now()
    where learner_id=p_role and question_id=rec.question_id returning version into v;
  return app.receipt(p_space,p_request_id,payload,jsonb_build_object('due_date',calculation.p_due_date,'version',v));
end $$;

revoke all on function public.space_today(uuid,uuid,uuid),
 public.space_submit(uuid,uuid,uuid,text,date,integer,integer,uuid),
 public.space_again(uuid,uuid,uuid,boolean,date,integer,uuid),
 public.space_undo(uuid,uuid,uuid,integer,uuid) from public,anon;
grant execute on function public.space_today(uuid,uuid,uuid),
 public.space_submit(uuid,uuid,uuid,text,date,integer,integer,uuid),
 public.space_again(uuid,uuid,uuid,boolean,date,integer,uuid),
 public.space_undo(uuid,uuid,uuid,integer,uuid) to authenticated;
