alter table public.product add column search_text text generated always as (name || ' ' || coalesce(code, '')) stored;
