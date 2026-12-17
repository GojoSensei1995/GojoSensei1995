-- F1: confirmar pago Nequi (solo esa columna se puede modificar en una venta)
revoke update on public.sale from authenticated, anon;
grant update (nequi_verified_by_cashier) on public.sale to authenticated;
create policy sale_update_verificacion on public.sale for update to authenticated
  using (uid = (select auth.uid())) with check (uid = (select auth.uid()));

-- F2-F5: venta ligada al turno abierto propio, vueltas correctas y descuento de inventario.
-- items: [{"product_id": "<uuid>", "qty": 2, "price": 3000}]
create or replace function public.sale_guard() returns trigger language plpgsql set search_path to '' as $$
declare v_open uuid; it record; v_name text; v_stock int;
begin
  select id into v_open from public.shift where uid = new.uid and status = 'open';
  if v_open is null then raise exception 'Abre un turno antes de vender'; end if;
  if new.shift_id is null then new.shift_id := v_open; end if;
  if new.shift_id <> v_open then raise exception 'El turno no está abierto o no es tuyo'; end if;

  if new.received = 0 then new.received := new.cash; end if;
  if new.received < new.cash then raise exception 'El efectivo recibido es menor que el valor a pagar'; end if;
  new.change_given := new.received - new.cash;

  if jsonb_typeof(new.items) <> 'array' then raise exception 'Los productos de la venta no son válidos'; end if;
  for it in
    select (e->>'product_id')::uuid as pid, min((e->>'qty')::int) as minq, sum((e->>'qty')::int)::int as qty
    from jsonb_array_elements(new.items) e
    where nullif(e->>'product_id','') is not null
    group by 1 order by 1
  loop
    if it.minq is null or it.minq <= 0 then raise exception 'La cantidad debe ser mayor que cero'; end if;
    select name, stock into v_name, v_stock from public.product where id = it.pid and uid = new.uid for update;
    if not found then raise exception 'Producto no encontrado'; end if;
    if v_stock is not null then
      if v_stock < it.qty then raise exception 'No hay existencias suficientes de %: quedan %', v_name, v_stock; end if;
      update public.product set stock = stock - it.qty where id = it.pid;
    end if;
  end loop;
  return new;
end $$;
revoke execute on function public.sale_guard() from public, anon, authenticated;
create trigger sale_guard before insert on public.sale for each row execute function public.sale_guard();

-- F6: gasto solo en el turno abierto propio
create or replace function public.expense_guard() returns trigger language plpgsql set search_path to '' as $$
declare v_open uuid;
begin
  select id into v_open from public.shift where uid = new.uid and status = 'open';
  if v_open is null then raise exception 'Abre un turno antes de anotar un gasto'; end if;
  if new.shift_id is null then new.shift_id := v_open; end if;
  if new.shift_id <> v_open then raise exception 'El turno no está abierto o no es tuyo'; end if;
  return new;
end $$;
revoke execute on function public.expense_guard() from public, anon, authenticated;
create trigger expense_guard before insert on public.expense for each row execute function public.expense_guard();
create index expense_shift_idx on public.expense(shift_id);

-- F7: no cerrar sin contar el efectivo
create or replace function public.shift_guard() returns trigger language plpgsql set search_path to '' as $$
begin
  if old.status = 'closed' then raise exception 'Turno cerrado: no se modifica'; end if;
  if new.opening_cash <> old.opening_cash then raise exception 'El fondo inicial no cambia'; end if;
  if new.uid <> old.uid then raise exception 'El dueño no cambia'; end if;
  if new.status = 'closed' and new.counted_cash is null then raise exception 'Cuenta el efectivo antes de cerrar el turno'; end if;
  if new.status = 'closed' and new.closed_at is null then new.closed_at := now(); end if;
  return new;
end $$;

-- F8 y F9: código de barras único por tienda y existencias nunca negativas
create unique index product_uid_code_key on public.product (uid, (trim(code))) where nullif(trim(code),'') is not null;
alter table public.product add constraint product_stock_check check (stock >= 0);

-- F10: un documento incompleto no bloquea la creación de la cuenta
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path to '' as $$
declare t text; n text; d text;
begin
  t := nullif(upper(trim(coalesce(new.raw_user_meta_data->>'doc_type',''))),'');
  n := regexp_replace(coalesce(new.raw_user_meta_data->>'doc_number',''),'[^0-9]','','g');
  d := regexp_replace(coalesce(new.raw_user_meta_data->>'doc_dv',''),'[^0-9]','','g');
  if t is null or t not in ('NIT','CC') or n !~ '^[0-9]{5,15}$' then t := null; n := null; d := null; end if;
  if d !~ '^[0-9]$' then d := null; end if;
  insert into public.profiles (id, display_name, shop_name, doc_type, doc_number, doc_dv)
  values (new.id, nullif(new.raw_user_meta_data->>'display_name',''), nullif(new.raw_user_meta_data->>'shop_name',''), t, n, d)
  on conflict do nothing;
  return new;
end $$;
