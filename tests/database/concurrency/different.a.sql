begin;
select tests.use_today('2025-06-02');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$ begin
  perform public.submit_review('11111111-1111-4111-8111-111111111111','00000000-0000-4000-8000-000000000602','personal','mastered',null,'2025-06-02',1,'aaaaaaaa-0000-4000-8000-000000000602');
exception when raise_exception then
  if position('ALREADY_COMPLETED' in sqlerrm) = 0 then raise; end if;
end $$;
select pg_sleep(0.5);
commit;
