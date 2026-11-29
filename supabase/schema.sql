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
      'Pendiente de aprobación',
      'Pendiente de compra',
      'Comprado',
      'En tránsito',
      'Recibido en Cuba',
      'En traslado',
      'Disponible para recoger',
      'Entregado',
      'Devuelto'
    )),
  pickup_code text not null default upper(replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now(),
  delivery_date timestamptz
);

alter table public.customer_orders
  drop constraint if exists customer_orders_status_check;
alter table public.customer_orders
  add constraint customer_orders_status_check
  check (status in (
    'Pendiente de aprobación',
    'Pendiente de compra',
    'Comprado',
    'En tránsito',
    'Recibido en Cuba',
    'En traslado',
    'Disponible para recoger',
    'Entregado',
    'Devuelto'
  ));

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
  user_id,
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

revoke insert on table public.customer_orders from authenticated;

drop policy if exists customer_orders_select_own on public.customer_orders;
create policy customer_orders_select_own
  on public.customer_orders
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists customer_orders_insert_own on public.customer_orders;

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

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'transfer-receipts',
  'transfer-receipts',
  false,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.transfer_receipts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.customer_orders (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  storage_path text not null unique,
  status text not null default 'pendiente'
    check (status in ('pendiente', 'aprobado', 'rechazado')),
  rejection_reason text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id)
);

create table if not exists public.transfer_refund_requests (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null unique references public.transfer_receipts (id) on delete cascade,
  order_id uuid not null unique references public.customer_orders (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  destination_card text not null,
  destination_phone text not null,
  amount_cup numeric not null check (amount_cup > 0),
  status text not null default 'pendiente'
    check (status in ('pendiente', 'devuelto')),
  created_at timestamptz not null default now(),
  refunded_at timestamptz,
  refunded_by uuid references auth.users (id),
  customer_seen_at timestamptz
);

alter table public.transfer_refund_requests
  add column if not exists customer_seen_at timestamptz;

alter table public.transfer_receipts
  add column if not exists exchange_rate numeric;

update public.transfer_receipts as receipts
set exchange_rate = settings.exchange_rate
from public.payment_settings as settings
where receipts.exchange_rate is null
  and settings.id = true;

create index if not exists transfer_receipts_order_created_at_idx
  on public.transfer_receipts (order_id, created_at desc);
create index if not exists transfer_receipts_pending_idx
  on public.transfer_receipts (created_at desc)
  where status = 'pendiente';

alter table public.transfer_receipts enable row level security;
revoke all on table public.transfer_receipts from public, anon, authenticated;
grant select (
  id,
  order_id,
  user_id,
  status,
  rejection_reason,
  created_at,
  exchange_rate
) on table public.transfer_receipts to authenticated;

alter table public.transfer_refund_requests enable row level security;
revoke all on table public.transfer_refund_requests from public, anon, authenticated;
grant select (
  id,
  order_id,
  user_id,
  amount_cup,
  status,
  created_at,
  refunded_at,
  customer_seen_at
) on table public.transfer_refund_requests to authenticated;

drop policy if exists transfer_refund_requests_select_own on public.transfer_refund_requests;
create policy transfer_refund_requests_select_own
  on public.transfer_refund_requests
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists transfer_receipts_select_own on public.transfer_receipts;
create policy transfer_receipts_select_own
  on public.transfer_receipts
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists transfer_receipts_storage_select on storage.objects;
create policy transfer_receipts_storage_select
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'transfer-receipts'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or exists (
        select 1
        from public.admin_users as admins
        where admins.user_id = (select auth.uid())
      )
    )
  );

drop policy if exists transfer_receipts_storage_insert on storage.objects;
create policy transfer_receipts_storage_insert
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'transfer-receipts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (storage.foldername(name))[2] is not null
  );

drop policy if exists transfer_receipts_storage_delete_unlinked on storage.objects;
create policy transfer_receipts_storage_delete_unlinked
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'transfer-receipts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not exists (
      select 1
      from public.transfer_receipts as receipts
      where receipts.storage_path = name
    )
  );

create or replace function public.customer_create_order_with_transfer(
  p_order_id uuid,
  p_tracking text,
  p_links text[],
  p_prices numeric[],
  p_quantities integer[],
  p_product_details text[],
  p_locality text,
  p_pickup_point text,
  p_storage_path text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  customer_id uuid := auth.uid();
  order_exchange_rate numeric;
begin
  if customer_id is null then
    raise exception 'Sign-in required' using errcode = '42501';
  end if;

  select settings.exchange_rate
  into order_exchange_rate
  from public.payment_settings as settings
  where settings.id = true;

  if order_exchange_rate is null then
    raise exception 'Payment settings are not configured' using errcode = '22023';
  end if;

  if p_order_id is null
    or p_tracking is null
    or p_links is null
    or cardinality(p_links) not between 1 and 8
    or array_position(p_links, null) is not null
    or p_prices is null
    or cardinality(p_prices) <> cardinality(p_links)
    or array_position(p_prices, null) is not null
    or not (0 < all(p_prices))
    or p_quantities is null
    or cardinality(p_quantities) <> cardinality(p_links)
    or array_position(p_quantities, null) is not null
    or not (0 < all(p_quantities))
    or p_product_details is null
    or cardinality(p_product_details) <> cardinality(p_links)
    or array_position(p_product_details, null) is not null
    or p_locality not in ('Chaparra', 'Puerto Padre', 'Delicia', 'Lora')
    or p_pickup_point is null
  then
    raise exception 'Invalid order details' using errcode = '22023';
  end if;

  if p_storage_path is null
    or (storage.foldername(p_storage_path))[1] is distinct from customer_id::text
    or (storage.foldername(p_storage_path))[2] is distinct from p_order_id::text
    or not exists (
      select 1
      from storage.objects as objects
      where objects.bucket_id = 'transfer-receipts'
        and objects.name = p_storage_path
    )
  then
    raise exception 'Transfer image is missing or invalid' using errcode = '22023';
  end if;

  insert into public.customer_orders (
    id,
    user_id,
    tracking,
    links,
    prices,
    quantities,
    product_details,
    locality,
    pickup_point,
    status
  )
  values (
    p_order_id,
    customer_id,
    p_tracking,
    p_links,
    p_prices,
    p_quantities,
    p_product_details,
    p_locality,
    p_pickup_point,
    'Pendiente de aprobación'
  );

  insert into public.transfer_receipts (order_id, user_id, storage_path, exchange_rate)
  values (p_order_id, customer_id, p_storage_path, order_exchange_rate);

  return p_order_id;
end;
$$;

revoke all on function public.customer_create_order_with_transfer(uuid, text, text[], numeric[], integer[], text[], text, text, text) from public, anon, authenticated;
grant execute on function public.customer_create_order_with_transfer(uuid, text, text[], numeric[], integer[], text[], text, text, text) to authenticated;

create or replace function public.customer_resubmit_transfer_receipt(
  p_order_id uuid,
  p_storage_path text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  customer_id uuid := auth.uid();
  receipt_id uuid;
  receipt_exchange_rate numeric;
begin
  if customer_id is null then
    raise exception 'Sign-in required' using errcode = '42501';
  end if;

  perform 1
  from public.customer_orders as orders
  where orders.id = p_order_id
    and orders.user_id = customer_id
    and orders.status = 'Pendiente de aprobación'
  for update;

  if not found then
    raise exception 'This order does not allow a transfer resubmission' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.customer_orders as orders
    where orders.id = p_order_id
      and orders.user_id = customer_id
      and orders.status = 'Pendiente de aprobación'
  ) or not exists (
    select 1
    from public.transfer_receipts as receipts
    where receipts.order_id = p_order_id
      and receipts.user_id = customer_id
      and receipts.status = 'rechazado'
      and receipts.created_at = (
        select max(latest.created_at)
        from public.transfer_receipts as latest
        where latest.order_id = p_order_id
          and latest.user_id = customer_id
      )
  ) or exists (
    select 1
    from public.transfer_refund_requests as refunds
    where refunds.order_id = p_order_id
      and refunds.user_id = customer_id
  ) then
    raise exception 'This order does not allow a transfer resubmission' using errcode = '42501';
  end if;

  if p_storage_path is null
    or (storage.foldername(p_storage_path))[1] is distinct from customer_id::text
    or (storage.foldername(p_storage_path))[2] is distinct from p_order_id::text
    or not exists (
      select 1
      from storage.objects as objects
      where objects.bucket_id = 'transfer-receipts'
        and objects.name = p_storage_path
    )
  then
    raise exception 'Transfer image is missing or invalid' using errcode = '22023';
  end if;

  select receipts.exchange_rate
  into receipt_exchange_rate
  from public.transfer_receipts as receipts
  where receipts.order_id = p_order_id
    and receipts.user_id = customer_id
    and receipts.status = 'rechazado'
  order by receipts.created_at desc
  limit 1;

  if receipt_exchange_rate is null then
    select settings.exchange_rate
    into receipt_exchange_rate
    from public.payment_settings as settings
    where settings.id = true;
  end if;

  if receipt_exchange_rate is null then
    raise exception 'Exchange rate is not available for this order' using errcode = '22023';
  end if;

  insert into public.transfer_receipts (order_id, user_id, storage_path, exchange_rate)
  values (p_order_id, customer_id, p_storage_path, receipt_exchange_rate)
  returning id into receipt_id;

  return receipt_id;
end;
$$;

revoke all on function public.customer_resubmit_transfer_receipt(uuid, text) from public, anon, authenticated;
grant execute on function public.customer_resubmit_transfer_receipt(uuid, text) to authenticated;

create or replace function public.customer_request_transfer_refund(
  p_order_id uuid,
  p_card_number text,
  p_phone_number text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  customer_id uuid := auth.uid();
  receipt_id uuid;
  refund_id uuid;
  order_prices numeric[];
  order_quantities integer[];
  receipt_exchange_rate numeric;
  refund_amount_cup numeric;
  normalized_card text;
  normalized_phone text;
begin
  if customer_id is null then
    raise exception 'Sign-in required' using errcode = '42501';
  end if;

  normalized_card := regexp_replace(coalesce(p_card_number, ''), '[^0-9]', '', 'g');
  if length(normalized_card) <> 16 then
    raise exception 'Refund card must contain 16 digits' using errcode = '22023';
  end if;

  normalized_phone := regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g');
  if length(normalized_phone) = 10 and left(normalized_phone, 2) = '53' then
    normalized_phone := right(normalized_phone, 8);
  end if;
  if length(normalized_phone) <> 8 then
    raise exception 'Refund phone must be a Cuban number' using errcode = '22023';
  end if;
  normalized_phone := '+53' || normalized_phone;

  select orders.prices, orders.quantities, receipts.exchange_rate, receipts.id
  into order_prices, order_quantities, receipt_exchange_rate, receipt_id
  from public.customer_orders as orders
  join public.transfer_receipts as receipts on receipts.order_id = orders.id
  where orders.id = p_order_id
    and orders.user_id = customer_id
    and orders.status = 'Pendiente de aprobación'
    and receipts.user_id = customer_id
    and receipts.status = 'rechazado'
    and receipts.created_at = (
      select max(latest.created_at)
      from public.transfer_receipts as latest
      where latest.order_id = p_order_id
        and latest.user_id = customer_id
    )
  order by receipts.created_at desc
  limit 1
  for update of orders, receipts;

  if not found then
    raise exception 'This order does not allow a refund request' using errcode = '42501';
  end if;

  if receipt_exchange_rate is null then
    select settings.exchange_rate
    into receipt_exchange_rate
    from public.payment_settings as settings
    where settings.id = true;
  end if;

  if exists (
    select 1
    from public.transfer_refund_requests as refunds
    where refunds.order_id = p_order_id
      and refunds.user_id = customer_id
  ) then
    raise exception 'A refund has already been requested for this order' using errcode = '23505';
  end if;

  if order_prices is null
    or order_quantities is null
    or cardinality(order_prices) = 0
    or cardinality(order_prices) <> cardinality(order_quantities)
    or receipt_exchange_rate is null
  then
    raise exception 'Refund amount cannot be calculated for this order' using errcode = '22023';
  end if;

  select sum(round(round(order_prices[product_idx] * order_quantities[product_idx] * 100) * receipt_exchange_rate)) / 100
  into refund_amount_cup
  from generate_subscripts(order_prices, 1) as product_rows(product_idx);

  if refund_amount_cup is null or refund_amount_cup <= 0 then
    raise exception 'Refund amount must be greater than zero' using errcode = '22023';
  end if;

  insert into public.transfer_refund_requests (
    receipt_id,
    order_id,
    user_id,
    destination_card,
    destination_phone,
    amount_cup
  )
  values (
    receipt_id,
    p_order_id,
    customer_id,
    normalized_card,
    normalized_phone,
    refund_amount_cup
  )
  returning id into refund_id;

  return refund_id;
end;
$$;

revoke all on function public.customer_request_transfer_refund(uuid, text, text) from public, anon, authenticated;
grant execute on function public.customer_request_transfer_refund(uuid, text, text) to authenticated;

create or replace function public.customer_mark_transfer_refund_seen(
  p_refund_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign-in required' using errcode = '42501';
  end if;

  update public.transfer_refund_requests as refunds
  set customer_seen_at = coalesce(refunds.customer_seen_at, now())
  where refunds.id = p_refund_id
    and refunds.user_id = auth.uid()
    and refunds.status = 'devuelto';

  if not found then
    raise exception 'Completed refund request not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.customer_mark_transfer_refund_seen(uuid) from public, anon, authenticated;
grant execute on function public.customer_mark_transfer_refund_seen(uuid) to authenticated;

drop function if exists public.get_admin_transfer_receipts();
create function public.get_admin_transfer_receipts()
returns table (
  receipt_id uuid,
  order_id uuid,
  tracking text,
  customer_name text,
  customer_phone text,
  locality text,
  pickup_point text,
  links text[],
  prices numeric[],
  quantities integer[],
  storage_path text,
  exchange_rate numeric,
  submitted_at timestamptz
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
    receipts.id,
    orders.id,
    orders.tracking,
    coalesce(users.raw_user_meta_data ->> 'full_name', users.email, 'Cliente'),
    coalesce(users.raw_user_meta_data ->> 'contact_phone', users.phone, ''),
    orders.locality,
    orders.pickup_point,
    orders.links,
    orders.prices,
    orders.quantities,
    receipts.storage_path,
    coalesce(receipts.exchange_rate, settings.exchange_rate),
    receipts.created_at
  from public.transfer_receipts as receipts
  join public.customer_orders as orders on orders.id = receipts.order_id
  join auth.users as users on users.id = receipts.user_id
  left join public.payment_settings as settings on settings.id = true
  where receipts.status = 'pendiente'
  order by receipts.created_at asc;
end;
$$;

revoke all on function public.get_admin_transfer_receipts() from public, anon, authenticated;
grant execute on function public.get_admin_transfer_receipts() to authenticated;

create index if not exists transfer_refund_requests_pending_idx
  on public.transfer_refund_requests (created_at desc)
  where status = 'pendiente';

create or replace function public.get_admin_transfer_refunds()
returns table (
  refund_id uuid,
  receipt_id uuid,
  order_id uuid,
  tracking text,
  customer_name text,
  customer_phone text,
  locality text,
  pickup_point text,
  destination_card text,
  destination_phone text,
  amount_cup numeric,
  storage_path text,
  requested_at timestamptz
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
    refunds.id,
    refunds.receipt_id,
    orders.id,
    orders.tracking,
    coalesce(users.raw_user_meta_data ->> 'full_name', users.email, 'Cliente'),
    coalesce(users.raw_user_meta_data ->> 'contact_phone', users.phone, ''),
    orders.locality,
    orders.pickup_point,
    refunds.destination_card,
    refunds.destination_phone,
    refunds.amount_cup,
    receipts.storage_path,
    refunds.created_at
  from public.transfer_refund_requests as refunds
  join public.customer_orders as orders on orders.id = refunds.order_id
  join public.transfer_receipts as receipts on receipts.id = refunds.receipt_id
  join auth.users as users on users.id = refunds.user_id
  where refunds.status = 'pendiente'
  order by refunds.created_at asc;
end;
$$;

revoke all on function public.get_admin_transfer_refunds() from public, anon, authenticated;
grant execute on function public.get_admin_transfer_refunds() to authenticated;

create or replace function public.admin_mark_transfer_refunded(
  p_refund_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  related_order_id uuid;
begin
  if not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = auth.uid()
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  update public.transfer_refund_requests as refunds
  set
    status = 'devuelto',
    refunded_at = now(),
    refunded_by = auth.uid()
  where refunds.id = p_refund_id
    and refunds.status = 'pendiente'
  returning refunds.order_id into related_order_id;

  if related_order_id is null then
    raise exception 'Pending refund request not found' using errcode = 'P0002';
  end if;

  update public.customer_orders as orders
  set status = 'Devuelto'
  where orders.id = related_order_id
    and orders.status = 'Pendiente de aprobación';

  if not found then
    raise exception 'Order is not awaiting a refund' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.admin_mark_transfer_refunded(uuid) from public, anon, authenticated;
grant execute on function public.admin_mark_transfer_refunded(uuid) to authenticated;

create or replace function public.admin_review_transfer_receipt(
  p_receipt_id uuid,
  p_approve boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  related_order_id uuid;
begin
  if not exists (
    select 1
    from public.admin_users as admins
    where admins.user_id = auth.uid()
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  update public.transfer_receipts as receipts
  set
    status = case when p_approve then 'aprobado' else 'rechazado' end,
    rejection_reason = case when p_approve then null else 'Comprobante rechazado. Sube una captura legible de la transferencia.' end,
    reviewed_at = now(),
    reviewed_by = auth.uid()
  where receipts.id = p_receipt_id
    and receipts.status = 'pendiente'
  returning receipts.order_id into related_order_id;

  if related_order_id is null then
    raise exception 'Pending transfer receipt not found' using errcode = 'P0002';
  end if;

  if p_approve then
    update public.customer_orders as orders
    set status = 'Pendiente de compra'
    where orders.id = related_order_id
      and orders.status = 'Pendiente de aprobación';

    if not found then
      raise exception 'Order is not awaiting transfer approval' using errcode = 'P0002';
    end if;
  end if;
end;
$$;

revoke all on function public.admin_review_transfer_receipt(uuid, boolean) from public, anon, authenticated;
grant execute on function public.admin_review_transfer_receipt(uuid, boolean) to authenticated;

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
  where orders.status not in ('Pendiente de aprobación', 'Devuelto')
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
