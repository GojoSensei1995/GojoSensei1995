create or replace view public.today_summary with (security_invoker = true) as
select ds.uid, ds.day, ds.sales_total, ds.cash_total, ds.nequi_total, ds.expenses_total, ds.net_total,
  (select count(*) from public.sale s
    where s.uid = ds.uid and (s.created_at at time zone 'America/Bogota')::date = ds.day)::bigint as sales_count
from public.daily_summary ds
where ds.day = (now() at time zone 'America/Bogota')::date;
revoke all on public.today_summary from anon;
grant select on public.today_summary to authenticated;
