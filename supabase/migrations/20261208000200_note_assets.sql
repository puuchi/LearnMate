-- Storage is provided by Supabase, absent in the isolated PostgreSQL fixture.
create or replace function app.can_read_note_asset(p_name text) returns boolean
language sql stable security definer set search_path='' as $$
  select case when p_name ~ '^[a-f0-9-]{36}/[a-f0-9]{64}$' then app.can_access(split_part(p_name,'/',1)::uuid) else false end
$$;
revoke all on function app.can_read_note_asset(text) from public,anon;
grant execute on function app.can_read_note_asset(text) to authenticated;
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
      values('note-assets','note-assets',false,8388608,array['image/png','image/jpeg','image/gif','image/webp']) on conflict(id) do nothing;
    if not exists(select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='learnmate_note_assets_read') then
      execute $policy$create policy learnmate_note_assets_read on storage.objects for select to authenticated
        using(bucket_id='note-assets' and app.can_read_note_asset(name))$policy$;
    end if;
  end if;
end $$;
