-- cattleya_estres_correcciones: fallas de la prueba de estrés del 17/12/2026.

create or replace function public.sale_guard() returns trigger language plpgsql set search_path to '' as $$
declare v_open uuid; it record; v_name text; v_stock int; v_price bigint; v_active boolean;
  v_total bigint := 0; v_items jsonb := '[]'::jsonb; v_lines int := 0;
begin
  select id into v_open from public.shift where uid = new.uid and status = 'open' for share;
  if v_open is null then raise exception 'Abre un turno antes de vender'; end if;
  if new.shift_id is null then new.shift_id := v_open; end if;
  if new.shift_id <> v_open then raise exception 'El turno no está abierto o no es tuyo'; end if;

  new.created_at := now();
  new.nequi_verified_by_cashier := false;

  if jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) = 0 then
    raise exception 'La venta debe tener al menos un producto';
  end if;
  if exists (select 1 from jsonb_array_elements(new.items) e where nullif(e->>'product_id','') is null) then
    raise exception 'Hay un producto sin identificar en la venta';
  end if;
  for it in
    select (e->>'product_id')::uuid as pid, min((e->>'qty')::int) as minq, sum((e->>'qty')::int)::int as qty
    from jsonb_array_elements(new.items) e
    group by 1 order by 1
  loop
    if it.minq is null or it.minq <= 0 then raise exception 'La cantidad debe ser mayor que cero'; end if;
    if it.qty > 1000 then raise exception 'La cantidad máxima por producto es 1.000'; end if;
    select name, stock, price, active into v_name, v_stock, v_price, v_active
      from public.product where id = it.pid and uid = new.uid for update;
    if not found or not v_active then raise exception 'Producto no encontrado o inactivo'; end if;
    if v_stock is not null then
      if v_stock < it.qty then raise exception 'No hay existencias suficientes de %: quedan %', v_name, v_stock; end if;
      update public.product set stock = stock - it.qty where id = it.pid;
    end if;
    v_total := v_total + v_price * it.qty;
    v_items := v_items || jsonb_build_object('product_id', it.pid, 'name', v_name, 'qty', it.qty, 'price', v_price);
    v_lines := v_lines + 1;
  end loop;

  if new.total <> v_total then raise exception 'El total no coincide con los precios guardados'; end if;
  new.items := v_items;

  if new.received = 0 then new.received := new.cash; end if;
  if new.received < new.cash then raise exception 'El efectivo recibido es menor que el valor a pagar'; end if;
  new.change_given := new.received - new.cash;
  return new;
end $$;
revoke execute on function public.sale_guard() from public, anon, authenticated;

create or replace function public.registrar_venta(p_product_id uuid, p_qty int, p_payment text, p_received bigint, p_key text)
returns uuid language plpgsql security invoker set search_path to '' as $$
declare v_price bigint; v_name text; v_total bigint; v_id uuid;
begin
  if nullif(trim(coalesce(p_key, '')), '') is null then raise exception 'Falta la llave de la venta; vuelve a intentar'; end if;
  select id into v_id from public.sale where uid = auth.uid() and idempotency_key = p_key;
  if found then return v_id; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'La cantidad debe ser mayor que cero'; end if;
  if p_qty > 1000 then raise exception 'La cantidad máxima por producto es 1.000'; end if;
  if p_payment is null or p_payment not in ('efectivo','nequi') then raise exception 'Elige efectivo o Nequi'; end if;
  if p_received is not null and p_received < 0 then raise exception 'El efectivo recibido no puede ser negativo'; end if;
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

alter table public.expense
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists idempotency_key text;
create unique index if not exists expense_uid_key_idx on public.expense (uid, idempotency_key) where idempotency_key is not null;
alter table public.expense add constraint expense_amount_positive check (amount > 0) not valid;

create or replace function public.expense_guard() returns trigger language plpgsql set search_path to '' as $$
declare v_open uuid;
begin
  select id into v_open from public.shift where uid = new.uid and status = 'open' for share;
  if v_open is null then raise exception 'Abre un turno antes de anotar un gasto'; end if;
  if new.shift_id is null then new.shift_id := v_open; end if;
  if new.shift_id <> v_open then raise exception 'El turno no está abierto o no es tuyo'; end if;
  new.created_at := now();
  if new.idempotency_key is null and exists (
    select 1 from public.expense e
    where e.uid = new.uid and e.shift_id = new.shift_id and e.concept = new.concept
      and e.amount = new.amount and e.payment = new.payment
      and e.created_at > now() - interval '5 seconds'
  ) then
    raise exception 'Este gasto ya se anotó hace un momento';
  end if;
  return new;
end $$;
revoke execute on function public.expense_guard() from public, anon, authenticated;

create or replace function public.normalize_profile_doc() returns trigger language plpgsql set search_path to '' as $$
begin
  new.doc_type := nullif(upper(trim(coalesce(new.doc_type,''))),'');
  new.doc_number := nullif(regexp_replace(coalesce(new.doc_number,''),'[\s.\-]','','g'),'');
  new.doc_dv := nullif(regexp_replace(coalesce(new.doc_dv,''),'[\s.\-]','','g'),'');
  if new.doc_number is not null and new.doc_number !~ '^[0-9]+$' then
    raise exception 'El documento solo puede tener números';
  end if;
  if new.doc_type is distinct from 'NIT' then new.doc_dv := null; end if;
  if new.doc_dv is not null and new.doc_dv !~ '^[0-9]$' then
    raise exception 'El dígito de verificación es un solo número';
  end if;
  new.display_name := nullif(trim(coalesce(new.display_name,'')),'');
  new.shop_name := nullif(trim(coalesce(new.shop_name,'')),'');
  return new;
end $$;
revoke execute on function public.normalize_profile_doc() from public, anon, authenticated;

create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path to '' as $$
declare t text; n text; d text;
begin
  t := nullif(upper(trim(coalesce(new.raw_user_meta_data->>'doc_type',''))),'');
  n := regexp_replace(coalesce(new.raw_user_meta_data->>'doc_number',''),'[\s.\-]','','g');
  d := regexp_replace(coalesce(new.raw_user_meta_data->>'doc_dv',''),'[\s.\-]','','g');
  if t is null or t not in ('NIT','CC') or n !~ '^[0-9]{5,15}$' then t := null; n := null; d := null; end if;
  if d !~ '^[0-9]$' or t is distinct from 'NIT' then d := null; end if;
  insert into public.profiles (id, display_name, shop_name, doc_type, doc_number, doc_dv)
  values (new.id, nullif(new.raw_user_meta_data->>'display_name',''), nullif(new.raw_user_meta_data->>'shop_name',''), t, n, d)
  on conflict do nothing;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
