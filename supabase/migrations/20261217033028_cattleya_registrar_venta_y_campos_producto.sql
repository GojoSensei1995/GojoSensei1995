alter table public.product
  add column cost bigint check (cost >= 0),
  add column favorite boolean not null default false;

-- Registra una venta de un producto; el precio sale de la base, no del teléfono.
create or replace function public.registrar_venta(p_product_id uuid, p_qty int, p_payment text, p_received bigint, p_key text)
returns uuid language plpgsql security invoker set search_path to '' as $$
declare v_price bigint; v_name text; v_total bigint; v_id uuid;
begin
  select id into v_id from public.sale where uid = auth.uid() and idempotency_key = p_key;
  if found then return v_id; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'La cantidad debe ser mayor que cero'; end if;
  if p_payment is null or p_payment not in ('efectivo','nequi') then raise exception 'Elige efectivo o Nequi'; end if;
  select price, name into v_price, v_name from public.product where id = p_product_id and uid = auth.uid() and active;
  if not found then raise exception 'Producto no encontrado o inactivo'; end if;
  v_total := v_price * p_qty;
  insert into public.sale (idempotency_key, total, cash, nequi, received, items)
  values (p_key, v_total,
    case when p_payment = 'efectivo' then v_total else 0 end,
    case when p_payment = 'nequi' then v_total else 0 end,
    case when p_payment = 'efectivo' then coalesce(p_received, 0) else 0 end,
    jsonb_build_array(jsonb_build_object('product_id', p_product_id, 'name', v_name, 'qty', p_qty, 'price', v_price)))
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.registrar_venta(uuid,int,text,bigint,text) from public, anon;
grant execute on function public.registrar_venta(uuid,int,text,bigint,text) to authenticated;
