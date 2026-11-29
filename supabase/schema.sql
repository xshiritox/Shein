create table if not exists public.customer_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  tracking text not null unique,
  links text[] not null check (cardinality(links) between 1 and 8),
  prices numeric[],
  quantities integer[] not null default '{}',
  product_details text[] not null default '{}',
  locality text not null check (locality in ('Chaparra', 'Puerto Padre', 'Delicia', 'Lora')),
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

alter table public.customer_orders
  drop constraint if exists customer_orders_locality_check;
alter table public.customer_orders
  add constraint customer_orders_locality_check
  check (locality in ('Chaparra', 'Puerto Padre', 'Delicia', 'Lora'));

alter table public.customer_orders
  add column if not exists prices numeric[];
alter table public.customer_orders
  add column if not exists quantities integer[] not null default '{}';
alter table public.customer_orders
  add column if not exists product_details text[] not null default '{}';

update public.customer_orders
set quantities = array_fill(1, array[cardinality(links)])
where cardinality(quantities) is distinct from cardinality(links);

update public.customer_orders
set product_details = array_fill(''::text, array[cardinality(links)])
where cardinality(product_details) is distinct from cardinality(links);

alter table public.customer_orders
  drop constraint if exists customer_orders_quantities_match_links;
alter table public.customer_orders
  add constraint customer_orders_quantities_match_links
  check (
    cardinality(quantities) = cardinality(links)
    and array_position(quantities, null) is null
    and 0 < all(quantities)
  );

alter table public.customer_orders
  drop constraint if exists customer_orders_product_details_match_links;
alter table public.customer_orders
  add constraint customer_orders_product_details_match_links
  check (
    cardinality(product_details) = cardinality(links)
    and array_position(product_details, null) is null
  );

alter table public.customer_orders
  drop constraint if exists customer_orders_price_details_match_links;
alter table public.customer_orders
  add constraint customer_orders_price_details_match_links
  check (
    prices is null
    or (
      prices is not null
      and cardinality(prices) = cardinality(links)
      and array_position(prices, null) is null
      and 0 < all(prices)
    )
  );

create or replace function public.require_customer_order_prices()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.prices is null then
    raise exception 'Each product requires a price' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.require_customer_order_prices() from public, anon, authenticated;

drop trigger if exists customer_orders_require_prices on public.customer_orders;
create trigger customer_orders_require_prices
  before insert on public.customer_orders
  for each row
  execute function public.require_customer_order_prices();

create index if not exists customer_orders_user_created_at_idx
  on public.customer_orders (user_id, created_at desc);

alter table public.customer_orders enable row level security;

revoke all on table public.customer_orders from anon, authenticated;
grant select (
  id,
  tracking,
  links,
  prices,
  quantities,
  product_details,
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
  prices,
  quantities,
  product_details,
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

create table if not exists public.payment_settings (
  id boolean primary key default true check (id),
  card_number text not null,
  phone_number text not null,
  exchange_rate numeric not null check (exchange_rate > 0 and exchange_rate <= 1000000),
  updated_at timestamptz not null default now()
);

alter table public.payment_settings enable row level security;
revoke all on table public.payment_settings from public, anon, authenticated;

create or replace function public.get_customer_payment_settings()
returns table (
  card_number text,
  phone_number text,
  exchange_rate numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign-in required' using errcode = '42501';
  end if;

  return query
  select settings.card_number, settings.phone_number, settings.exchange_rate
  from public.payment_settings as settings
  where settings.id = true;
end;
$$;

revoke all on function public.get_customer_payment_settings() from public, anon, authenticated;
grant execute on function public.get_customer_payment_settings() to authenticated;

create or replace function public.admin_update_payment_settings(
  p_card_number text,
  p_phone_number text,
  p_exchange_rate numeric
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_card text;
  normalized_phone text;
begin
  if not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = auth.uid()
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  normalized_card := regexp_replace(coalesce(p_card_number, ''), '[^0-9]', '', 'g');
  if length(normalized_card) <> 16 then
    raise exception 'Card number must contain 16 digits' using errcode = '22023';
  end if;

  normalized_phone := regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g');
  if length(normalized_phone) = 8 then
    normalized_phone := '+53' || normalized_phone;
  elsif length(normalized_phone) = 10 and left(normalized_phone, 2) = '53' then
    normalized_phone := '+' || normalized_phone;
  else
    raise exception 'Phone number must be a Cuban number' using errcode = '22023';
  end if;

  if p_exchange_rate is null or p_exchange_rate <= 0 or p_exchange_rate > 1000000 then
    raise exception 'Exchange rate must be between zero and one million' using errcode = '22023';
  end if;

  insert into public.payment_settings (id, card_number, phone_number, exchange_rate, updated_at)
  values (true, normalized_card, normalized_phone, p_exchange_rate, now())
  on conflict (id) do update
  set
    card_number = excluded.card_number,
    phone_number = excluded.phone_number,
    exchange_rate = excluded.exchange_rate,
    updated_at = excluded.updated_at;
end;
$$;

revoke all on function public.admin_update_payment_settings(text, text, numeric) from public, anon, authenticated;
grant execute on function public.admin_update_payment_settings(text, text, numeric) to authenticated;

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

drop function if exists public.get_admin_customer_orders();
create function public.get_admin_customer_orders()
returns table (
  id uuid,
  tracking text,
  links text[],
  prices numeric[],
  quantities integer[],
  product_details text[],
  customer_name text,
  customer_phone text,
  pickup_point text,
  status text,
  pickup_code text,
  created_at timestamptz,
  delivery_date timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = auth.uid()
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  return query
  select
    orders.id,
    orders.tracking,
    orders.links,
    orders.prices,
    orders.quantities,
    orders.product_details,
    coalesce(users.raw_user_meta_data ->> 'full_name', users.email, 'Cliente'),
    coalesce(users.raw_user_meta_data ->> 'contact_phone', users.phone, ''),
    orders.pickup_point,
    orders.status,
    orders.pickup_code,
    orders.created_at,
    orders.delivery_date
  from public.customer_orders as orders
  join auth.users as users on users.id = orders.user_id
  order by orders.created_at desc;
end;
$$;

revoke all on function public.get_admin_customer_orders() from public, anon, authenticated;
grant execute on function public.get_admin_customer_orders() to authenticated;

create or replace function public.get_admin_customers()
returns table (
  id uuid,
  full_name text,
  phone text,
  created_at timestamptz,
  order_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = auth.uid()
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  return query
  select
    users.id,
    coalesce(nullif(btrim(users.raw_user_meta_data ->> 'full_name'), ''), 'Sin nombre'),
    coalesce(
      nullif(btrim(users.raw_user_meta_data ->> 'contact_phone'), ''),
      nullif(btrim(users.phone), ''),
      'Sin teléfono'
    ),
    users.created_at,
    count(orders.id)::bigint
  from auth.users as users
  left join public.customer_orders as orders on orders.user_id = users.id
  where not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = users.id
  )
  group by users.id
  order by users.created_at desc;
end;
$$;

revoke all on function public.get_admin_customers() from public, anon, authenticated;
grant execute on function public.get_admin_customers() to authenticated;

create or replace function public.admin_update_customer_order_status(
  order_id uuid,
  new_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = auth.uid()
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  if new_status is null or new_status not in (
    'Pendiente de compra',
    'Comprado',
    'En tránsito',
    'Recibido en Cuba',
    'En traslado',
    'Disponible para recoger',
    'Entregado'
  ) then
    raise exception 'Invalid order status' using errcode = '22023';
  end if;

  update public.customer_orders as orders
  set
    status = new_status,
    delivery_date = case when new_status = 'Entregado' then now() else null end
  where orders.id = order_id;

  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.admin_update_customer_order_status(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_update_customer_order_status(uuid, text) to authenticated;

create or replace function public.admin_delete_customer_order(order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = auth.uid()
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  delete from public.customer_orders as orders
  where orders.id = order_id;

  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.admin_delete_customer_order(uuid) from public, anon, authenticated;
grant execute on function public.admin_delete_customer_order(uuid) to authenticated;
