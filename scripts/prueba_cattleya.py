# -*- coding: utf-8 -*-
"""Cattleya | Comparación local de consultas. Python 3.9+, Docker local, imagen postgres:16 ya instalada.
Uso en KNDOR: python -X utf8 prueba_cattleya.py
Reconstruye la réplica con datos simulados. No usa servidores, puertos, credenciales ni carpetas montadas.
Los resultados se guardan en una carpeta nueva dentro del directorio de ejecución.
"""
import datetime, json, math, os, pathlib, re, secrets, statistics, subprocess, time

# 00_replica_esquema_actual.sql
SCHEMA = r"""-- Esquema de réplica local de la app de ventas Cattleya.
-- leído el 2026-12-19). Solo sirve para medir en un Postgres local. NO se aplica en Supabase.

-- Imitación mínima de lo que Supabase trae: roles, auth.users y auth.uid().
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  raw_user_meta_data jsonb default '{}'::jsonb
);
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- Tablas
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  shop_name text,
  created_at timestamptz not null default now(),
  doc_type text,
  doc_number text,
  doc_dv text,
  constraint profiles_doc_type_chk check (doc_type = any (array['NIT','CC'])),
  constraint profiles_doc_number_chk check (doc_number ~ '^[0-9]{5,15}$'),
  constraint profiles_doc_pair_chk check ((doc_type is null) = (doc_number is null)),
  constraint profiles_doc_dv_chk check (doc_dv is null or (doc_dv ~ '^[0-9]$' and doc_type = 'NIT'))
);

create table public.product (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  code text,
  price bigint not null check (price >= 0),
  stock integer check (stock >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  cost bigint check (cost >= 0),
  favorite boolean not null default false,
  search_text text generated always as ((name || ' ') || coalesce(code, '')) stored
);

create table public.shift (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  status text not null default 'open' check (status = any (array['open','closed'])),
  opening_cash bigint not null check (opening_cash >= 0),
  counted_cash bigint check (counted_cash >= 0),
  opened_at timestamptz not null default now(),
  closed_at timestamptz
);

create table public.sale (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  shift_id uuid references public.shift(id),
  idempotency_key text not null,
  total bigint not null check (total >= 0),
  cash bigint not null default 0 check (cash >= 0),
  nequi bigint not null default 0 check (nequi >= 0),
  received bigint not null default 0 check (received >= 0),
  change_given bigint not null default 0 check (change_given >= 0),
  nequi_verified_by_cashier boolean not null default false,
  items jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  constraint sale_check check ((cash + nequi) = total),
  constraint sale_uid_idempotency_key_key unique (uid, idempotency_key)
);

create table public.expense (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  shift_id uuid references public.shift(id),
  concept text not null check (length(trim(concept)) > 0),
  amount bigint not null check (amount >= 0),
  payment text not null default 'efectivo' check (payment = any (array['efectivo','nequi'])),
  spent_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  idempotency_key text
);

-- Índices actuales
create index expense_shift_idx on public.expense (shift_id);
create index expense_uid_idx on public.expense (uid);
create unique index expense_uid_key_idx on public.expense (uid, idempotency_key) where idempotency_key is not null;
create unique index product_uid_code_key on public.product (uid, trim(code)) where nullif(trim(code), '') is not null;
create index product_uid_idx on public.product (uid);
create index sale_shift_idx on public.sale (shift_id);
create index sale_uid_idx on public.sale (uid);
create unique index shift_one_open_per_user on public.shift (uid) where status = 'open';
create index shift_uid_idx on public.shift (uid);

-- RLS
alter table public.profiles enable row level security;
alter table public.product enable row level security;
alter table public.shift enable row level security;
alter table public.sale enable row level security;
alter table public.expense enable row level security;

create policy expense_insert on public.expense for insert to authenticated with check (uid = (select auth.uid()));
create policy expense_select on public.expense for select to authenticated using (uid = (select auth.uid()));
create policy product_delete on public.product for delete to authenticated using (uid = (select auth.uid()));
create policy product_insert on public.product for insert to authenticated with check (uid = (select auth.uid()));
create policy product_select on public.product for select to authenticated using (uid = (select auth.uid()));
create policy product_update on public.product for update to authenticated using (uid = (select auth.uid())) with check (uid = (select auth.uid()));
create policy profiles_select on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy sale_insert on public.sale for insert to authenticated with check (uid = (select auth.uid()));
create policy sale_select on public.sale for select to authenticated using (uid = (select auth.uid()));
create policy sale_update_verificacion on public.sale for update to authenticated using (uid = (select auth.uid())) with check (uid = (select auth.uid()));
create policy shift_insert on public.shift for insert to authenticated with check (uid = (select auth.uid()) and status = 'open');
create policy shift_select on public.shift for select to authenticated using (uid = (select auth.uid()));
create policy shift_update on public.shift for update to authenticated using (uid = (select auth.uid()) and status = 'open') with check (uid = (select auth.uid()));

grant select, insert, update, delete on public.product, public.shift, public.profiles to authenticated;
grant select, insert, delete on public.sale to authenticated;
grant update (nequi_verified_by_cashier) on public.sale to authenticated;
grant select, insert, update, delete on public.expense to authenticated;

-- Funciones y triggers (copiados de producción)
create or replace function public.expense_guard() returns trigger language plpgsql set search_path to '' as $function$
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
end $function$;

create or replace function public.product_touch() returns trigger language plpgsql set search_path to '' as $function$
begin
  if new.uid <> old.uid then raise exception 'El dueño no cambia'; end if;
  new.updated_at := now();
  return new;
end $function$;

create or replace function public.shift_guard() returns trigger language plpgsql set search_path to '' as $function$
begin
  if old.status = 'closed' then raise exception 'Turno cerrado: no se modifica'; end if;
  if new.opening_cash <> old.opening_cash then raise exception 'El fondo inicial no cambia'; end if;
  if new.uid <> old.uid then raise exception 'El dueño no cambia'; end if;
  if new.status = 'closed' and new.counted_cash is null then raise exception 'Cuenta el efectivo antes de cerrar el turno'; end if;
  if new.status = 'closed' and new.closed_at is null then new.closed_at := now(); end if;
  return new;
end $function$;

create or replace function public.sale_guard() returns trigger language plpgsql set search_path to '' as $function$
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
end $function$;

create or replace function public.registrar_venta_carrito(p_items jsonb, p_payment text, p_received bigint, p_key text)
returns uuid language plpgsql set search_path to '' as $function$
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
    select id into v_id from public.sale where uid = auth.uid() and idempotency_key = p_key;
    if v_id is null then raise; end if;
  end;
  return v_id;
end $function$;
grant execute on function public.registrar_venta_carrito(jsonb, text, bigint, text) to authenticated;

create trigger expense_guard before insert on public.expense for each row execute function public.expense_guard();
create trigger product_touch before update on public.product for each row execute function public.product_touch();
create trigger sale_guard before insert on public.sale for each row execute function public.sale_guard();
create trigger shift_guard before update on public.shift for each row execute function public.shift_guard();

-- Vistas actuales (security_invoker)
create view public.daily_summary with (security_invoker = true) as
 WITH d AS (
         SELECT sale.uid, ((sale.created_at AT TIME ZONE 'America/Bogota'::text))::date AS day,
            sale.total, sale.cash, sale.nequi, (0)::bigint AS expense
           FROM public.sale
        UNION ALL
         SELECT expense.uid, ((expense.spent_at AT TIME ZONE 'America/Bogota'::text))::date AS timezone,
            0, 0, 0, expense.amount
           FROM public.expense
        )
 SELECT uid, day,
    (sum(total))::bigint AS sales_total,
    (sum(cash))::bigint AS cash_total,
    (sum(nequi))::bigint AS nequi_total,
    (sum(expense))::bigint AS expenses_total,
    ((sum(total) - sum(expense)))::bigint AS net_total
   FROM d
  GROUP BY uid, day;

create view public.shift_summary with (security_invoker = true) as
 SELECT id AS shift_id, uid, status, opening_cash, counted_cash, opened_at, closed_at,
    (COALESCE(( SELECT sum(x.cash) FROM public.sale x WHERE (x.shift_id = s.id)), (0)::numeric))::bigint AS cash_sales,
    (COALESCE(( SELECT sum(x.nequi) FROM public.sale x WHERE (x.shift_id = s.id)), (0)::numeric))::bigint AS nequi_sales,
    COALESCE(( SELECT count(*) FROM public.sale x WHERE (x.shift_id = s.id)), (0)::bigint) AS sales_count,
    (COALESCE(( SELECT sum(e.amount) FROM public.expense e WHERE ((e.shift_id = s.id) AND (e.payment = 'efectivo'::text))), (0)::numeric))::bigint AS cash_expenses,
    ((((opening_cash)::numeric + COALESCE(( SELECT sum(x.cash) FROM public.sale x WHERE (x.shift_id = s.id)), (0)::numeric))
      - COALESCE(( SELECT sum(e.amount) FROM public.expense e WHERE ((e.shift_id = s.id) AND (e.payment = 'efectivo'::text))), (0)::numeric)))::bigint AS expected_cash
   FROM public.shift s;

create view public.today_summary with (security_invoker = true) as
 SELECT uid, day, sales_total, cash_total, nequi_total, expenses_total, net_total,
    ( SELECT count(*) FROM public.sale s
      WHERE ((s.uid = ds.uid) AND (((s.created_at AT TIME ZONE 'America/Bogota'::text))::date = ds.day))) AS sales_count
   FROM public.daily_summary ds
  WHERE (day = ((now() AT TIME ZONE 'America/Bogota'::text))::date);

grant select on public.daily_summary, public.shift_summary, public.today_summary to authenticated;
"""

# 01_datos_simulados.sql
FIXTURE = r"""-- Datos SIMULADOS para la prueba de carga local (no son datos reales y no se cargan en Supabase).
-- Escenario: 60 tiendas, 1 año de operación hasta hoy, ~110 ventas por día por tienda,
-- 300 a 3.000 productos por tienda, 1 turno por día (el de hoy abierto), 3 a 8 gastos por día.
-- uid de cada tienda: md5('tienda' || n)::uuid  (n = 1..60)

set session_replication_role = replica;  -- carga masiva sin triggers (los datos ya vienen coherentes)
select setseed(0.42);

insert into auth.users (id) select md5('tienda' || n)::uuid from generate_series(1, 60) n;
insert into public.profiles (id, display_name, shop_name)
select md5('tienda' || n)::uuid, 'Dueño ' || n, 'Tienda ' || n from generate_series(1, 60) n;

-- Productos
insert into public.product (uid, name, code, price, stock, active, cost, favorite, created_at, updated_at)
select md5('tienda' || n)::uuid,
       (array['Arroz','Aceite','Panela','Huevos','Leche','Café','Azúcar','Gaseosa','Galletas','Jabón','Atún','Pasta','Frijol','Lenteja','Pan','Chocolate','Sal','Harina','Cerveza','Agua'])[1 + (p % 20)]
         || ' ' || (array['Diana','Roa','Alpina','Colanta','Sello Rojo','Postobón','Ramo','Zenú','Doria','Corona'])[1 + ((p / 20) % 10)]
         || ' ' || (100 + p)::text || 'g',
       case when p % 4 = 0 then null else lpad((7700000000000 + n * 100000 + p)::text, 13, '0') end,
       (500 + (random() * 40)::int * 500)::bigint,
       case when p % 5 = 0 then null else (random() * 200)::int end,
       p % 25 <> 0,
       (300 + (random() * 30)::int * 400)::bigint,
       p % 40 = 0,
       now() - interval '365 days', now() - interval '365 days'
from generate_series(1, 60) n
cross join lateral generate_series(1, 300 + ((n * 37) % 2700)) p;

-- Turnos: uno por día por tienda. Bogotá = UTC-5; abre 7:00 (12:00 UTC) y cierra 21:00 (02:00 UTC del día siguiente).
create temp table t_shift as
select md5('tienda' || n)::uuid as uid, n, d::date as day, gen_random_uuid() as id
from generate_series(1, 60) n
cross join generate_series((now() at time zone 'America/Bogota')::date - 364, (now() at time zone 'America/Bogota')::date, interval '1 day') d;

insert into public.shift (id, uid, status, opening_cash, counted_cash, opened_at, closed_at)
select id, uid,
       case when day = (now() at time zone 'America/Bogota')::date then 'open' else 'closed' end,
       100000,
       case when day = (now() at time zone 'America/Bogota')::date then null else 100000 + (random() * 2000000)::bigint end,
       (day + time '07:00') at time zone 'America/Bogota',
       case when day = (now() at time zone 'America/Bogota')::date then null else (day + time '21:00') at time zone 'America/Bogota' end
from t_shift;

-- Ventas: entre 40 y 200 por día según la tienda (promedio ~110).
insert into public.sale (uid, shift_id, idempotency_key, total, cash, nequi, received, change_given, nequi_verified_by_cashier, items, created_at)
select s.uid, s.id, 'k-' || s.n || '-' || s.day || '-' || v,
       x.total,
       case when x.nequi then 0 else x.total end,
       case when x.nequi then x.total else 0 end,
       case when x.nequi then 0 else x.total + 2000 end,
       case when x.nequi then 0 else 2000 end,
       x.nequi,
       x.items,
       (s.day + time '07:00' + (v * interval '14 hours' / (40 + (s.n * 53) % 161))) at time zone 'America/Bogota'
from t_shift s
cross join lateral generate_series(1, 40 + (s.n * 53) % 161) v
cross join lateral (
  select sum(l.price * l.qty)::bigint as total,
         jsonb_agg(jsonb_build_object('product_id', l.pid, 'name', l.name, 'qty', l.qty, 'price', l.price)) as items,
         (v % 3 = 0) as nequi
  from (
    select gen_random_uuid() as pid,
           'Producto ' || (1 + (random() * 900)::int) as name,
           1 + (random() * 3)::int as qty,
           (500 + (random() * 40)::int * 500)::bigint as price
    from generate_series(1, 1 + (v % 5)) li
  ) l
) x;

-- Gastos: entre 3 y 8 por día.
insert into public.expense (uid, shift_id, concept, amount, payment, spent_at, created_at)
select s.uid, s.id,
       (array['Proveedor','Domicilio','Hielo','Bolsas','Servicios','Arriendo','Transporte','Aseo'])[1 + (g % 8)],
       (5000 + (random() * 100)::int * 1000)::bigint,
       case when g % 4 = 0 then 'nequi' else 'efectivo' end,
       (s.day + time '08:00' + g * interval '90 minutes') at time zone 'America/Bogota',
       (s.day + time '08:00' + g * interval '90 minutes') at time zone 'America/Bogota'
from t_shift s
cross join lateral generate_series(1, 3 + (s.n % 6)) g;

set session_replication_role = origin;
vacuum analyze;
"""

# 20261219_cattleya_rendimiento.sql
MIGRATION = r"""-- Migración: cattleya_rendimiento (2026-12-19)
-- Objetivo: que las pantallas que leen resúmenes e historial no recorran todas las ventas de la tienda.
-- Qué cambia:
--   * sale y expense ganan la columna calculada local_day (día en hora de Bogotá). Postgres la llena sola;
--     la app no la envía. Con RLS activo, solo así el filtro por día puede usar un índice.
--   * Índices nuevos pensados para las consultas reales de la app (con RLS por uid). Sin columnas INCLUDE:
--     probado, dan la misma velocidad y ocupan ~10 veces menos (importa con el tope de 500 MB del plan gratis).
--   * Se quitan 5 índices que quedan cubiertos por los nuevos (menos trabajo en cada venta).
--   * shift_summary: mismas columnas, pero suma ventas y gastos una sola vez por turno (antes 6 subconsultas).
--   * daily_summary: agrega la columna sales_count al final (las columnas que ya existían no cambian).
--   * today_summary: mismas columnas; ya no vuelve a recorrer las ventas para contar.
-- Qué NO cambia: columnas existentes, funciones, triggers, políticas RLS ni permisos.
-- Se puede volver atrás con 20261219_cattleya_rendimiento_reversa.sql.

-- 1) Ventas ------------------------------------------------------------------
alter table public.sale
  add column if not exists local_day date
  generated always as ((created_at at time zone 'America/Bogota')::date) stored;
-- Resumen por día (pantalla de inicio y resumen de 30 días): busca directo el día en hora de Bogotá.
create index if not exists sale_uid_dia_idx
  on public.sale (uid, local_day);
-- Historial de ventas más recientes primero.
create index if not exists sale_uid_created_idx
  on public.sale (uid, created_at desc);
-- Ventas de un turno (resumen de caja y lista del turno), con uid en la llave para que RLS no fuerce otro índice.
create index if not exists sale_shift_uid_idx
  on public.sale (shift_id, uid);
drop index if exists public.sale_uid_idx;    -- cubierto por sale_uid_created_idx (y por la llave única uid+idempotency_key)
drop index if exists public.sale_shift_idx;  -- cubierto por sale_shift_uid_idx

-- 2) Gastos ------------------------------------------------------------------
alter table public.expense
  add column if not exists local_day date
  generated always as ((spent_at at time zone 'America/Bogota')::date) stored;
create index if not exists expense_uid_dia_idx
  on public.expense (uid, local_day);
create index if not exists expense_uid_spent_idx
  on public.expense (uid, spent_at desc);
create index if not exists expense_shift_uid_idx
  on public.expense (shift_id, uid);
drop index if exists public.expense_uid_idx;    -- cubierto por expense_uid_spent_idx
drop index if exists public.expense_shift_idx;  -- cubierto por expense_shift_uid_idx

-- 3) Turnos ------------------------------------------------------------------
create index if not exists shift_uid_opened_idx
  on public.shift (uid, opened_at desc);
drop index if exists public.shift_uid_idx;      -- cubierto por shift_uid_opened_idx

-- 4) Vistas ------------------------------------------------------------------
create or replace view public.daily_summary with (security_invoker = true) as
 with d as (
   select sale.uid,
          sale.local_day as day,
          sale.total, sale.cash, sale.nequi, (0)::bigint as expense, 1 as is_sale
     from public.sale
   union all
   select expense.uid,
          expense.local_day as day,
          0, 0, 0, expense.amount, 0
     from public.expense
 )
 select uid,
        day,
        (sum(total))::bigint as sales_total,
        (sum(cash))::bigint as cash_total,
        (sum(nequi))::bigint as nequi_total,
        (sum(expense))::bigint as expenses_total,
        ((sum(total) - sum(expense)))::bigint as net_total,
        (sum(is_sale))::bigint as sales_count
   from d
  group by uid, day;

create or replace view public.today_summary with (security_invoker = true) as
 select uid, day, sales_total, cash_total, nequi_total, expenses_total, net_total, sales_count
   from public.daily_summary
  where day = ((now() at time zone 'America/Bogota'))::date;

create or replace view public.shift_summary with (security_invoker = true) as
 select s.id as shift_id,
        s.uid,
        s.status,
        s.opening_cash,
        s.counted_cash,
        s.opened_at,
        s.closed_at,
        v.cash_sales,
        v.nequi_sales,
        v.sales_count,
        g.cash_expenses,
        (s.opening_cash + v.cash_sales - g.cash_expenses)::bigint as expected_cash
   from public.shift s
   cross join lateral (
     select coalesce(sum(x.cash), 0)::bigint as cash_sales,
            coalesce(sum(x.nequi), 0)::bigint as nequi_sales,
            count(*)::bigint as sales_count
       from public.sale x
      where x.shift_id = s.id and x.uid = s.uid
   ) v
   cross join lateral (
     select coalesce(sum(e.amount), 0)::bigint as cash_expenses
       from public.expense e
      where e.shift_id = s.id and e.uid = s.uid and e.payment = 'efectivo'
   ) g;

-- Los permisos de las vistas se conservan con CREATE OR REPLACE; se reafirma solo lectura para la app.
grant select on public.daily_summary, public.today_summary, public.shift_summary to authenticated;
"""
QUERIES = {
    "historico": """SELECT * FROM public.daily_summary WHERE day >= (now() AT TIME ZONE 'America/Bogota')::date - 30 ORDER BY day DESC""",
    "join30": """WITH dias AS MATERIALIZED (
  SELECT uid, day AS dia, sales_count AS ventas
  FROM public.daily_summary
  WHERE day BETWEEN (now() AT TIME ZONE 'America/Bogota')::date - 30
                AND (now() AT TIME ZONE 'America/Bogota')::date
)
SELECT a.uid, a.dia, a.ventas, a.ventas - b.ventas AS variacion
FROM dias a LEFT JOIN dias b ON b.uid = a.uid AND b.dia = a.dia - 1
WHERE a.dia >= (now() AT TIME ZONE 'America/Bogota')::date - 29
ORDER BY a.uid, a.dia DESC""",
    "lag30": """WITH limites AS (
  SELECT (now() AT TIME ZONE 'America/Bogota')::date AS hoy
), serie AS (
  SELECT uid, day AS dia, sales_count AS ventas, hoy,
         lag(day) OVER w AS dia_previo,
         lag(sales_count) OVER w AS ventas_previas
  FROM public.daily_summary CROSS JOIN limites
  WHERE day BETWEEN hoy - 30 AND hoy
  WINDOW w AS (PARTITION BY uid ORDER BY day)
)
SELECT uid, dia, ventas,
       CASE WHEN dia_previo = dia - 1
            THEN ventas - ventas_previas END AS variacion
FROM serie
WHERE dia BETWEEN hoy - 29 AND hoy
ORDER BY uid, dia DESC""",
    "control": """WITH movimientos AS (
  SELECT uid, (created_at AT TIME ZONE 'America/Bogota')::date AS dia,
         1 AS venta FROM public.sale
  UNION ALL
  SELECT uid, (spent_at AT TIME ZONE 'America/Bogota')::date, 0
  FROM public.expense
), esperado AS (
  SELECT uid, dia, sum(venta) AS n FROM movimientos GROUP BY uid, dia
), observado AS (
  SELECT uid, day AS dia, sales_count AS n FROM public.daily_summary
), faltan AS (
  SELECT * FROM esperado EXCEPT ALL SELECT * FROM observado
), sobran AS (
  SELECT * FROM observado EXCEPT ALL SELECT * FROM esperado
)
SELECT 'falta' AS diferencia, * FROM faltan
UNION ALL
SELECT 'sobra', * FROM sobran
ORDER BY uid, dia, diferencia""",
}

LOCAL = "npipe:////./pipe/docker_engine" if os.name == "nt" else "unix:///var/run/docker.sock"
D = ["docker", "--host", LOCAL]
image = "postgres:16"
tag = "cattleya-prueba-" + secrets.token_hex(6)
folder = pathlib.Path.cwd() / tag
folder.mkdir(exist_ok=False)
db = ""  # Solo se asigna al ID devuelto por docker run.

def save(name, content):
    (folder / name).write_text(content, encoding="utf-8")

def call(cmd, data="", seconds=900):
    env = {k:v for k,v in os.environ.items() if not k.startswith(("DOCKER_", "PG"))}
    env["LC_ALL"] = "C"
    res = subprocess.run(D + cmd, input=data.encode("utf-8"), stdout=subprocess.PIPE, env=env,
                         stderr=subprocess.PIPE, timeout=seconds)
    if res.returncode:
        raise RuntimeError(res.stderr.decode("utf-8","replace")[-1500:])
    return res.stdout.decode("utf-8","replace").strip()

def inside(args, data="", seconds=900):
    if not re.fullmatch("[a-f0-9]{64}", db):
        raise RuntimeError("Se requiere la instancia temporal creada en esta ejecución.")
    return call(["exec","-i","-u","postgres","-w","/tmp","-e","LC_ALL=C","-e","PGCLIENTENCODING=UTF8",db] + args, data, seconds)

def sql(query):
    return inside(["psql","-X","-qAt","-v","ON_ERROR_STOP=1","-h","/var/run/postgresql",
                   "-U","postgres","-d","cattleya"],query+"\n")

def check(value, message):
    if not value:
        raise RuntimeError(message)

def identify(n):
    return ("SELECT set_config('request.jwt.claim.sub',md5('tienda' || " + str(n) +
            ")::uuid::text,true);\nSET LOCAL ROLE authenticated;\n")

today = "(now() AT TIME ZONE 'America/Bogota')::date"
def checks(n, count, nday, nraw, expected=""):
    extra = ""
    if expected:
        extra = f"""
        AND NOT EXISTS (SELECT 1 FROM (
          (SELECT dia,ventas,variacion FROM b EXCEPT ALL {expected})
          UNION ALL ({expected} EXCEPT ALL SELECT dia,ventas,variacion FROM b)
        ) x)"""
    return identify(n) + f"""
    WITH a AS ({QUERIES['join30']}), b AS ({QUERIES['lag30']}),
         h AS ({QUERIES['historico']}), c AS ({QUERIES['control']})
    SELECT 'check-{n}=' || ((
        (SELECT count(*) FROM public.sale) = {count}
        AND NOT EXISTS (SELECT 1 FROM public.sale WHERE uid <> auth.uid())
        AND NOT EXISTS (SELECT 1 FROM public.expense WHERE uid <> auth.uid())
        AND NOT EXISTS (SELECT 1 FROM c)
        AND (SELECT count(*) FROM h) = {nraw}
        AND (SELECT count(*) FROM b) = {nday}
        AND NOT EXISTS (SELECT 1 FROM b WHERE uid <> auth.uid())
        AND NOT EXISTS (SELECT * FROM a EXCEPT ALL SELECT * FROM b)
        AND NOT EXISTS (SELECT * FROM b EXCEPT ALL SELECT * FROM a)
        AND NOT EXISTS (SELECT uid, dia, ventas FROM b EXCEPT ALL
                        SELECT uid, day, sales_count FROM h WHERE day >= {today}-29)
        AND NOT EXISTS (SELECT uid, day, sales_count FROM h WHERE day >= {today}-29
                        EXCEPT ALL SELECT uid, dia, ventas FROM b)
        {extra})::text);
    RESET ROLE;
    """

def validate():
    statements = ["BEGIN READ ONLY;"]
    for n in range(1,61):
        statements.append(checks(n,365*(40+(53*n)%161),30,31))
    statements.append("ROLLBACK;")
    # Dos tiendas ficticias temporales. Una cruza la medianoche y otra tiene un hueco.
    statements.append(f"""
    BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users(id) SELECT md5('tienda'||n)::uuid FROM generate_series(61,62)n;
    INSERT INTO public.sale (uid,idempotency_key,total,cash,nequi,received,change_given,
                             nequi_verified_by_cashier,items,created_at)
      SELECT md5('tienda'||n)::uuid, 'ensayo-'||k, 10,10,0,10,0,false,'[]'::jsonb,
             (({today}-d)+hora) AT TIME ZONE 'America/Bogota'
      FROM (VALUES (61,2,time '23:59',1),(61,1,time '00:01',2),(61,1,time '00:20',3),
                   (62,2,time '12:00',4),(62,0,time '12:00',5)) t(n,d,hora,k);
    INSERT INTO public.expense (uid,concept,amount,payment,spent_at)
      VALUES (md5('tienda61')::uuid,'Simulado',1,'efectivo',
              ({today}+time '10:00') AT TIME ZONE 'America/Bogota');
    SET LOCAL session_replication_role = origin;
    """)
    statements.append(checks(61,3,3,3,
        f"VALUES ({today}-2,1,NULL::bigint),({today}-1,2,1),({today},0,-2)"))
    statements.append(checks(62,2,2,2,
        f"VALUES ({today}-2,1,NULL::bigint),({today},1,NULL::bigint)"))
    statements.append("ROLLBACK;")
    lines = [x for x in sql("\n".join(statements)).splitlines() if x.startswith("check-")]
    save("controles.txt","\n".join(lines))
    check(lines == [f"check-{i}=true" for i in range(1,63)], "Revisar controles.txt. No se mide con resultados distintos.")

def prepare():
    for name, query in QUERIES.items():
        script = "\\set n random(1,60)\nBEGIN READ ONLY;\n" + identify(":n") + query + ";\nCOMMIT;\n"
        inside(["sh","-c","cat > /tmp/"+name+".sql"],script)
        plan = sql("BEGIN READ ONLY;\n"+identify(7)+
                   "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+query+";\nROLLBACK;")
        plan = plan.split("\n",1)[1]
        json.loads(plan)
        save("plan_"+name+".json",plan)

def measure(name,clients,cycle):
    key = f"{name}_{clients}_{cycle}"
    args = ["pgbench","-n","-h","/var/run/postgresql","-U","postgres","-c",str(clients),
            "-j",str(min(4,clients)),"-f",f"/tmp/{name}.sql","--random-seed="+str(713+cycle)]
    inside(args+["-T","2","cattleya"],seconds=60)
    res = inside(args+["-T","8","-l","--log-prefix=/tmp/"+key,"cattleya"],seconds=90)
    save(key+".txt",res+"\n")
    def metric(label):
        m = re.search(label+r"\s*[:=]\s*([0-9.]+)",res)
        check(m, "Falta la métrica "+label)
        return float(m.group(1))
    check(metric("number of failed transactions")==0,"Transacciones fallidas en "+key)
    tps = metric("tps")
    mean = metric("latency average")
    raw = inside(["sh","-c","cat /tmp/"+key+".*"])
    save(key+".log",raw+"\n")
    samples = sorted(int(line.split()[2])/1000 for line in raw.splitlines() if line.strip())
    check(len(samples)>0 and len(samples)==int(metric("number of transactions actually processed")),
          "Faltan muestras en "+key)
    p95 = samples[math.ceil(len(samples)*0.95)-1]
    row = dict(consulta=name,conexiones=clients,ronda=cycle,transacciones=len(samples),
               media_ms=mean,p95_ms=p95,tps=tps)
    print(json.dumps(row),flush=True)
    return row

def summary(rows):
    output = {}
    for clients in (1,4,8):
        cells = {}
        for name in QUERIES:
            vals = [r for r in rows if r["conexiones"]==clients and r["consulta"]==name]
            check(len(vals)==3, "Rondas incompletas")
            cells[name] = {key:statistics.median(r[key] for r in vals) for key in ("media_ms","p95_ms","tps")}
        for base in ("join30","historico"):
            result = {}
            for k in ("media_ms","p95_ms","tps"):
                x,y = cells[base][k],cells["lag30"][k]
                result[k] = round(100*(y-x)/x*(1 if k=="tps" else -1),2) if x else None
            cells["mejora_porcentual_lag30_frente_a_"+base] = result
        output[clients] = cells
    return output

def main():
    global db
    print("Carpeta:",folder,flush=True)
    call(["image","inspect",image,"--format","{{.Id}}"])
    db = call(["run","--pull=never","--rm","--detach","--network","none",
               "--shm-size=256m","--name",tag,"-e","POSTGRES_HOST_AUTH_METHOD=trust",
               "-e","POSTGRES_DB=cattleya","-e","POSTGRES_INITDB_ARGS=--encoding=UTF8",image,"-c","listen_addresses="])
    try:
        check(re.fullmatch("[a-f0-9]{64}",db),"ID de contenedor no reconocido")
        info = json.loads(call(["inspect",db]))[0]
        check(info["HostConfig"]["NetworkMode"]=="none" and not info["HostConfig"].get("Binds")
              and not info["HostConfig"].get("PortBindings") and info["Name"]=="/"+tag,
              "No se confirmó el aislamiento")
        # Esperar al proceso definitivo, no al servidor provisional de inicialización.
        for _ in range(120):
            if inside(["cat","/proc/1/comm"])=="postgres":
                try:
                    if sql("SELECT current_database(), inet_server_addr() IS NULL, current_setting('listen_addresses') = '';")=="cattleya|t|t":
                        break
                except RuntimeError:
                    pass
            time.sleep(1)
        else:
            raise RuntimeError("No se confirmó el servidor local aislado")
        check(sql("SELECT to_regclass('public.sale') IS NULL;")=="t","La base no está vacía")
        stamp = sql("SELECT "+today+";")
        save("entorno.txt",sql("SELECT version(); SHOW shared_buffers; SHOW work_mem; SHOW jit;")+
             "\n"+info["Image"]+"\n"+stamp+"\n")
        print("Réplica efímera sin red. Generando el año simulado...",flush=True)
        sql(SCHEMA)
        sql(FIXTURE)
        sql(MIGRATION)
        sql("VACUUM ANALYZE;")
        size = sql("SELECT (SELECT count(*) FROM public.sale),(SELECT count(*) FROM public.expense),"
                   "(SELECT count(*) FROM public.product),(SELECT count(*) FROM public.shift),"
                   "(SELECT count(*) FROM public.daily_summary);")
        save("volumen.txt",size+"\n")
        check(size=="2781300|120450|85710|21900|21900","Volumen inesperado: "+size)
        validate()
        prepare()
        rows = []
        order = ["historico","join30","lag30"]
        for clients in (1,4,8):
            for cycle in range(3):
                for name in order[cycle:]+order[:cycle]+["control"]:
                    rows.append(measure(name,clients,cycle+1))
                    save("mediciones.json",json.dumps(rows,indent=2))
        check(stamp==sql("SELECT "+today+";"),"Cambió el día de Bogotá durante la medición")
        out = summary(rows)
        save("resultado.json",json.dumps(out,indent=2))
        print("Comparación equivalente: lag30 frente a join30. Positivo indica mejora.")
        print("El histórico devuelve otras columnas y 31 días. Solo indica el coste del cambio de función.")
        print(json.dumps(out,indent=2))
    finally:
        if re.fullmatch("[a-f0-9]{64}",db):
            call(["rm","-f","-v",db],seconds=90)

if __name__ == "__main__":
    main()
