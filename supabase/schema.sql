create table if not exists public.customer_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  tracking text not null unique,
  links text[] not null check (cardinality(links) between 1 and 8),
  locality text not null check (locality in ('Chaparra', 'Puerto Padre')),
  pickup_point text not null,
  status text not null default 'Pendiente de compra'
    check (status in (
      'Pendiente de compra',
      'Comprado',
      'En tránsito',
      'Recibido en Cuba',
      'En traslado',
      'Disponible para recoger',
      'Entregado'
    )),
  pickup_code text not null default upper(replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now(),
  delivery_date timestamptz
);

create index if not exists customer_orders_user_created_at_idx
  on public.customer_orders (user_id, created_at desc);

alter table public.customer_orders enable row level security;

revoke all on table public.customer_orders from anon, authenticated;
grant select (
  id,
  tracking,
  links,
  locality,
  pickup_point,
  status,
  created_at,
  delivery_date
) on table public.customer_orders to authenticated;
grant insert (
  user_id,
  tracking,
  links,
  locality,
  pickup_point
) on table public.customer_orders to authenticated;

drop policy if exists customer_orders_select_own on public.customer_orders;
create policy customer_orders_select_own
  on public.customer_orders
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists customer_orders_insert_own on public.customer_orders;
create policy customer_orders_insert_own
  on public.customer_orders
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.admin_users enable row level security;

revoke all on table public.admin_users from anon, authenticated;
grant select (user_id) on table public.admin_users to authenticated;

drop policy if exists admin_users_select_self on public.admin_users;
create policy admin_users_select_self
  on public.admin_users
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.get_customer_pickup_code(order_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select orders.pickup_code
  from public.customer_orders as orders
  where orders.id = order_id
    and orders.user_id = auth.uid()
    and orders.status = 'Disponible para recoger'
  limit 1;
$$;

revoke all on function public.get_customer_pickup_code(uuid) from public, anon, authenticated;
grant execute on function public.get_customer_pickup_code(uuid) to authenticated;
