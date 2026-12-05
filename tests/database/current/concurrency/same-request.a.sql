begin;
select set_config('app.test_today','2025-06-02',true);
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$ begin
  perform public.space_submit('cccccccc-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001',
    'dddddddd-0000-4000-8000-000000000001','mastered','2025-06-02',1,1,'eeeeeeee-0000-4000-8000-000000000001');
exception when raise_exception then
  if position('ALREADY_COMPLETED' in sqlerrm) = 0 then raise; end if;
end $$;
select pg_sleep(0.5);
commit;