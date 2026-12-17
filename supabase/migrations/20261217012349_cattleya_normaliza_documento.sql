create or replace function public.normalize_profile_doc() returns trigger language plpgsql set search_path to '' as $$
begin
  new.doc_type := nullif(upper(trim(coalesce(new.doc_type,''))),'');
  new.doc_number := nullif(regexp_replace(coalesce(new.doc_number,''),'[^0-9]','','g'),'');
  new.doc_dv := nullif(regexp_replace(coalesce(new.doc_dv,''),'[^0-9]','','g'),'');
  if new.doc_type is distinct from 'NIT' then new.doc_dv := null; end if;
  new.display_name := nullif(trim(coalesce(new.display_name,'')),'');
  new.shop_name := nullif(trim(coalesce(new.shop_name,'')),'');
  return new;
end $$;
revoke execute on function public.normalize_profile_doc() from public, anon, authenticated;
drop trigger if exists profiles_normalize_doc on public.profiles;
create trigger profiles_normalize_doc before insert or update on public.profiles
  for each row execute function public.normalize_profile_doc();
