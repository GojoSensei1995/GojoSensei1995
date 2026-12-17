-- Resúmenes con RLS del usuario (security_invoker).
create view public.shift_summary with (security_invoker = true) as
select s.id as shift_id, s.uid, s.status, s.opening_cash, s.counted_cash, s.opened_at, s.closed_at,
  coalesce((select sum(x.cash) from public.sale x where x.shift_id = s.id), 0)::bigint as cash_sales,
  coalesce((select sum(x.nequi) from public.sale x where x.shift_id = s.id), 0)::bigint as nequi_sales,
  coalesce((select count(*) from public.sale x where x.shift_id = s.id), 0)::bigint as sales_count,
  coalesce((select sum(e.amount) from public.expense e where e.shift_id = s.id and e.payment = 'efectivo'), 0)::bigint as cash_expenses,
  (s.opening_cash
   + coalesce((select sum(x.cash) from public.sale x where x.shift_id = s.id), 0)
   - coalesce((select sum(e.amount) from public.expense e where e.shift_id = s.id and e.payment = 'efectivo'), 0))::bigint as expected_cash
from public.shift s;

create view public.daily_summary with (security_invoker = true) as
with d as (
  select uid, (created_at at time zone 'America/Bogota')::date as day, total, cash, nequi, 0::bigint as expense
  from public.sale
  union all
  select uid, (spent_at at time zone 'America/Bogota')::date, 0, 0, 0, amount
  from public.expense
)
select uid, day,
  sum(total)::bigint as sales_total,
  sum(cash)::bigint as cash_total,
  sum(nequi)::bigint as nequi_total,
  sum(expense)::bigint as expenses_total,
  (sum(total) - sum(expense))::bigint as net_total
from d group by uid, day;

grant select on public.shift_summary, public.daily_summary to authenticated;
revoke all on public.shift_summary, public.daily_summary from anon;
