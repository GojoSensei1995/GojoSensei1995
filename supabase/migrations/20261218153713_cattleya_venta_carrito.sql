-- Carrito: cobra varios productos en una sola venta.
-- p_items: [{"product_id": "<uuid>", "qty": 2}, ...]
-- El precio y el nombre salen de la base, no del teléfono. Si un producto se repite, se suman las cantidades.
-- Máximo 1.000 unidades por producto (sumando líneas repetidas), igual que registrar_venta.
-- Turno abierto, total, vueltas e inventario los sigue validando el trigger sale_guard.
-- registrar_venta (un solo producto) no cambia.
create or replace function public.registrar_venta_carrito(p_items jsonb, p_payment text, p_received bigint, p_key text)
returns uuid language plpgsql security invoker set search_path to '' as $$
declare v_id uuid; v_items jsonb; v_total bigint; v_lines int; v_found int;
begin
  if nullif(trim(coalesce(p_key, '')), '') is null then raise exception 'Falta la llave de la venta; vuelve a intentar'; end if;
  select id into v_id from public.sale where uid = auth.uid() and idempotency_key = p_key;
  if found then return v_id; end if;

  if p_payment is null or p_payment not in ('efectivo','nequi') then raise exception 'Elige efectivo o Nequi'; end if;
  if p_received is not null and p_received < 0 then raise exception 'El efectivo recibido no puede ser negativo'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El carrito está vacío';
  end if;
  if jsonb_array_length(p_items) > 100 then raise exception 'El carrito tiene más de 100 líneas'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object'
       or coalesce(e->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(e->'qty') <> 'number'
       or (e->>'qty') !~ '^[0-9]{1,6}$'
  ) then
    raise exception 'Hay un producto del carrito sin datos válidos';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) e where (e->>'qty')::int <= 0) then
    raise exception 'La cantidad debe ser mayor que cero';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    group by (e->>'product_id')::uuid having sum((e->>'qty')::int) > 1000
  ) then
    raise exception 'La cantidad máxima por producto es 1.000';
  end if;

  with c as (
    select (e->>'product_id')::uuid as pid, sum((e->>'qty')::int)::int as qty, min(t.ord) as ord
    from jsonb_array_elements(p_items) with ordinality as t(e, ord)
    group by 1
  )
  select count(*)::int, count(p.id)::int,
         jsonb_agg(jsonb_build_object('product_id', c.pid, 'name', p.name, 'qty', c.qty, 'price', p.price) order by c.ord),
         coalesce(sum(p.price * c.qty), 0)::bigint
    into v_lines, v_found, v_items, v_total
  from c left join public.product p on p.id = c.pid and p.uid = auth.uid() and p.active;
  if v_found < v_lines then raise exception 'Producto no encontrado o inactivo'; end if;

  begin
    insert into public.sale (idempotency_key, total, cash, nequi, received, items)
    values (p_key, v_total,
      case when p_payment = 'efectivo' then v_total else 0 end,
      case when p_payment = 'nequi' then v_total else 0 end,
      case when p_payment = 'efectivo' then coalesce(p_received, 0) else 0 end,
      v_items)
    returning id into v_id;
  exception when unique_violation then
    -- Doble toque simultáneo con la misma llave: devuelve la venta que ya quedó.
    select id into v_id from public.sale where uid = auth.uid() and idempotency_key = p_key;
    if v_id is null then raise; end if;
  end;
  return v_id;
end $$;
revoke execute on function public.registrar_venta_carrito(jsonb,text,bigint,text) from public, anon;
grant execute on function public.registrar_venta_carrito(jsonb,text,bigint,text) to authenticated;
