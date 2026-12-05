begin;
select set_config('app.test_today','2025-06-02',true);
set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
do $$ begin
  perform public.space_submit('cccccccc-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001',
    'dddddddd-0000-4000-8000-000000000002','unmastered','2025-06-02',1,1,'eeeeeeee-0000-4000-8000-000000000003');
exception when raise_exception then
  if position('ALREADY_COMPLETED' in sqlerrm) = 0 then raise; end if;
end $$;
commit;