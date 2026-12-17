-- Cattleya: esquema inicial. Montos en COP enteros (sin decimales).
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  shop_name text,
  created_at timestamptz not null default now()
);

create table public.product (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  code text,
  price bigint not null check (price >= 0),
  stock integer,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index product_uid_idx on public.product(uid);

create table public.shift (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  status text not null default 'open' check (status in ('open','closed')),
  opening_cash bigint not null check (opening_cash >= 0),
  counted_cash bigint check (counted_cash >= 0),
  opened_at timestamptz not null default now(),
  closed_at timestamptz
);
create index shift_uid_idx on public.shift(uid);
-- Un solo turno abierto por usuario.
create unique index shift_one_open_per_user on public.shift(uid) where status = 'open';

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
  unique (uid, idempotency_key),
  check (cash + nequi = total)
);
create index sale_uid_idx on public.sale(uid);
create index sale_shift_idx on public.sale(shift_id);

create table public.expense (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null default auth.uid() references auth.users(id) on delete cascade,
  shift_id uuid references public.shift(id),
  concept text not null check (length(trim(concept)) > 0),
  amount bigint not null check (amount >= 0),
  payment text not null default 'efectivo' check (payment in ('efectivo','nequi')),
  spent_at timestamptz not null default now()
);
create index expense_uid_idx on public.expense(uid);

-- Turnos: solo se cierra; el fondo inicial y el dueño no cambian; cerrado no se reabre.
create or replace function public.shift_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'closed' then raise exception 'Turno cerrado: no se modifica'; end if;
  if new.opening_cash <> old.opening_cash then raise exception 'El fondo inicial no cambia'; end if;
  if new.uid <> old.uid then raise exception 'El dueño no cambia'; end if;
  if new.status = 'closed' and new.closed_at is null then new.closed_at := now(); end if;
  return new;
end $$;
create trigger shift_guard before update on public.shift for each row execute function public.shift_guard();

create or replace function public.product_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.uid <> old.uid then raise exception 'El dueño no cambia'; end if;
  new.updated_at := now();
  return new;
end $$;
create trigger product_touch before update on public.product for each row execute function public.product_touch();

-- Perfil automático al registrarse.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- RLS: cada usuario solo ve y escribe lo suyo.
alter table public.profiles enable row level security;
alter table public.product enable row level security;
alter table public.shift enable row level security;
alter table public.sale enable row level security;
alter table public.expense enable row level security;

create policy profiles_select on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy product_select on public.product for select to authenticated using (uid = (select auth.uid()));
create policy product_insert on public.product for insert to authenticated with check (uid = (select auth.uid()));
create policy product_update on public.product for update to authenticated using (uid = (select auth.uid())) with check (uid = (select auth.uid()));
create policy product_delete on public.product for delete to authenticated using (uid = (select auth.uid()));

create policy shift_select on public.shift for select to authenticated using (uid = (select auth.uid()));
create policy shift_insert on public.shift for insert to authenticated with check (uid = (select auth.uid()) and status = 'open');
create policy shift_update on public.shift for update to authenticated using (uid = (select auth.uid()) and status = 'open') with check (uid = (select auth.uid()));

-- Ventas y gastos: no se editan ni se borran (auditoría).
create policy sale_select on public.sale for select to authenticated using (uid = (select auth.uid()));
create policy sale_insert on public.sale for insert to authenticated with check (uid = (select auth.uid()));

create policy expense_select on public.expense for select to authenticated using (uid = (select auth.uid()));
create policy expense_insert on public.expense for insert to authenticated with check (uid = (select auth.uid()));
