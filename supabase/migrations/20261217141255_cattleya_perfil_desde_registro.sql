create or replace function public.sync_profile_from_meta() returns trigger language plpgsql security definer set search_path to '' as $$
declare t text; n text; d text; dn text; sn text;
begin
  dn := nullif(trim(coalesce(new.raw_user_meta_data->>'display_name','')),'');
  sn := nullif(trim(coalesce(new.raw_user_meta_data->>'shop_name','')),'');
  t := nullif(upper(trim(coalesce(new.raw_user_meta_data->>'doc_type',''))),'');
  n := regexp_replace(coalesce(new.raw_user_meta_data->>'doc_number',''),'[\s.\-]','','g');
  d := regexp_replace(coalesce(new.raw_user_meta_data->>'doc_dv',''),'[\s.\-]','','g');
  if t is null or t not in ('NIT','CC') or n !~ '^[0-9]{5,15}$' then t := null; n := null; d := null; end if;
  if d !~ '^[0-9]$' or t is distinct from 'NIT' then d := null; end if;
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  update public.profiles p set
    display_name = coalesce(p.display_name, dn),
    shop_name = coalesce(p.shop_name, sn),
    doc_type = case when p.doc_number is null and n is not null then t else p.doc_type end,
    doc_number = coalesce(p.doc_number, n),
    doc_dv = case when p.doc_number is null and n is not null then d else p.doc_dv end
  where p.id = new.id;
  return new;
end $$;
revoke execute on function public.sync_profile_from_meta() from public, anon, authenticated;
drop trigger if exists on_auth_user_meta_updated on auth.users;
create trigger on_auth_user_meta_updated after update of raw_user_meta_data on auth.users
  for each row when (new.raw_user_meta_data is distinct from old.raw_user_meta_data)
  execute function public.sync_profile_from_meta();
