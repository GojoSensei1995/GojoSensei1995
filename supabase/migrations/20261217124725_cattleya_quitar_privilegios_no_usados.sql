revoke truncate, trigger, references on public.profiles, public.product, public.shift, public.sale, public.expense from anon, authenticated;
revoke truncate, trigger, references on public.shift_summary, public.daily_summary, public.today_summary from anon, authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
