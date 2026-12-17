alter table public.profiles drop constraint profiles_doc_dv_chk;
alter table public.profiles add constraint profiles_doc_dv_chk check (doc_dv is null or (doc_dv ~ '^[0-9]$' and doc_type = 'NIT'));
