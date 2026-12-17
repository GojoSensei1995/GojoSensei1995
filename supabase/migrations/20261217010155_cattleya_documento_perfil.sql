alter table public.profiles
  add column doc_type text,
  add column doc_number text,
  add column doc_dv text,
  add constraint profiles_doc_type_chk check (doc_type in ('NIT','CC')),
  add constraint profiles_doc_number_chk check (doc_number ~ '^[0-9]{5,15}$'),
  add constraint profiles_doc_dv_chk check (doc_dv ~ '^[0-9]$' and doc_type = 'NIT'),
  add constraint profiles_doc_pair_chk check ((doc_type is null) = (doc_number is null));

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  insert into public.profiles (id, display_name, shop_name, doc_type, doc_number, doc_dv)
  values (
    new.id,
    nullif(new.raw_user_meta_data->>'display_name',''),
    nullif(new.raw_user_meta_data->>'shop_name',''),
    nullif(new.raw_user_meta_data->>'doc_type',''),
    nullif(regexp_replace(coalesce(new.raw_user_meta_data->>'doc_number',''),'[^0-9]','','g'),''),
    nullif(new.raw_user_meta_data->>'doc_dv','')
  ) on conflict do nothing;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
