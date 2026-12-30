-- Reverie & Ember ticketing engine.
-- Additive only: existing tables (including public.ticket_orders) are not altered.
-- Every row belongs to one lane, 'sandbox' or 'production'. Each lane has its own
-- settings row, and every inventory change locks that row first, so purchases in a
-- lane are serialized and lanes never share inventory.
-- The server calls these functions with the secret key. anon and authenticated have no access.

create table public.ticketing_settings (
  environment text primary key check (environment in ('sandbox', 'production')),
  launch_at timestamptz not null,
  sales_close_at timestamptz not null,
  hold_minutes integer not null default 10 check (hold_minutes = 10),
  max_per_order integer not null default 8 check (max_per_order between 1 and 20),
  venue_capacity integer check (venue_capacity between 200 and 100000),
  checkout_terms text not null default '',
  refund_policy text not null default '',
  tax_treatment text not null default '',
  arrival_instructions text not null default '',
  email_verified_at timestamptz,
  approved_at timestamptz,
  approved_by text not null default '',
  paused boolean not null default false,
  updated_at timestamptz not null default now(),
  check (approved_at is null or (venue_capacity is not null and checkout_terms <> ''
    and refund_policy <> '' and tax_treatment <> ''))
);

create table public.ticketing_releases (
  environment text not null references public.ticketing_settings (environment),
  category text not null check (category in ('ga', 'vip')),
  release text not null check (release in ('early', 'regular', 'final')),
  position integer not null check (position between 1 and 3),
  price_cents integer not null check (price_cents > 0),
  base_inventory integer not null check (base_inventory > 0),
  -- Seats freed by refunds after an earlier release closed are resold here.
  carried_in integer not null default 0 check (carried_in >= 0),
  closed_at timestamptz,
  primary key (environment, category, release),
  unique (environment, category, position)
);

create table public.ticketing_orders (
  id uuid primary key default gen_random_uuid(),
  environment text not null references public.ticketing_settings (environment),
  reference text not null unique,
  access_token text not null unique,
  request_key text,
  kind text not null default 'paid' check (kind in ('paid', 'complimentary', 'sponsor')),
  status text not null check (status in ('held', 'processing', 'paid', 'failed', 'expired', 'cancelled', 'refunded')),
  category text not null check (category in ('ga', 'vip')),
  release text,
  quantity integer not null check (quantity between 1 and 50),
  unit_cents integer not null check (unit_cents >= 0),
  total_cents integer not null check (total_cents = unit_cents * quantity),
  currency text not null default 'USD' check (currency = 'USD'),
  first_name text not null,
  last_name text not null default '',
  email text not null,
  phone text not null default '',
  organization text not null default '',
  notes text not null default '',
  accepted_terms text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  processing_at timestamptz,
  payment_source text,
  square_payment_id text unique,
  square_order_id text not null default '',
  receipt_url text not null default '',
  paid_at timestamptz,
  failure text not null default '',
  refunded_cents integer not null default 0 check (refunded_cents >= 0 and refunded_cents <= total_cents),
  refunded_quantity integer not null default 0 check (refunded_quantity >= 0 and refunded_quantity <= quantity),
  refund_pending boolean not null default false,
  needs_review text not null default '',
  foreign key (environment, category, release) references public.ticketing_releases (environment, category, release),
  unique (environment, request_key),
  check ((kind = 'paid' and release is not null and unit_cents > 0 and expires_at is not null)
    or (kind <> 'paid' and release is null and unit_cents = 0))
);
create index ticketing_orders_inventory_idx on public.ticketing_orders (environment, category, release, status);
create index ticketing_orders_created_idx on public.ticketing_orders (environment, created_at desc);
create index ticketing_orders_email_idx on public.ticketing_orders (environment, email) where status = 'held';

create table public.ticketing_passes (
  id uuid primary key default gen_random_uuid(),
  environment text not null,
  order_id uuid not null references public.ticketing_orders (id),
  position integer not null,
  code text not null unique,
  status text not null default 'valid' check (status in ('valid', 'checked_in', 'void')),
  checked_in_at timestamptz,
  checked_in_by text not null default '',
  voided_at timestamptz,
  unique (order_id, position)
);
create index ticketing_passes_env_idx on public.ticketing_passes (environment, status);

create table public.ticketing_refunds (
  id text primary key,
  environment text not null,
  order_id uuid not null references public.ticketing_orders (id),
  amount_cents integer not null check (amount_cents > 0),
  quantity integer not null default 0,
  status text not null,
  reason text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ticketing_refunds_order_idx on public.ticketing_refunds (order_id);

create table public.ticketing_waitlist (
  id uuid primary key default gen_random_uuid(),
  environment text not null references public.ticketing_settings (environment),
  category text not null check (category in ('ga', 'vip')),
  name text not null,
  email text not null,
  quantity integer not null check (quantity between 1 and 20),
  created_at timestamptz not null default now(),
  unique (environment, category, email)
);

create table public.ticketing_emails (
  id uuid primary key default gen_random_uuid(),
  environment text not null,
  dedupe_key text not null unique,
  kind text not null check (kind in ('confirmation', 'refund', 'waitlist', 'reminder')),
  order_id uuid references public.ticketing_orders (id),
  waitlist_id uuid references public.ticketing_waitlist (id),
  recipient text not null,
  payload jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  claimed_at timestamptz,
  sent_at timestamptz,
  provider_id text not null default '',
  error text not null default '',
  created_at timestamptz not null default now()
);
create index ticketing_emails_order_idx on public.ticketing_emails (order_id);
create index ticketing_emails_waitlist_idx on public.ticketing_emails (waitlist_id);
create index ticketing_emails_due_idx on public.ticketing_emails (environment, status, created_at);

create table public.ticketing_limits (
  environment text not null,
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null,
  primary key (environment, bucket, window_start)
);

create table public.ticketing_audit (
  id bigint generated always as identity primary key,
  environment text not null,
  actor text not null,
  action text not null,
  target text not null default '',
  created_at timestamptz not null default now()
);

insert into public.ticketing_settings (environment, launch_at, sales_close_at)
values ('production', '2027-01-01 00:00:00 America/Chicago', '2027-03-20 21:00:00 America/Chicago');

-- Test-only values so the sandbox can be exercised before organizer approval.
insert into public.ticketing_settings (environment, launch_at, sales_close_at, venue_capacity,
  checkout_terms, refund_policy, tax_treatment, arrival_instructions, approved_at, approved_by)
values ('sandbox', '2026-01-01 00:00:00 America/Chicago', '2027-12-31 00:00:00 America/Chicago', 250,
  'Sandbox test purchase. No real payment is taken and these tickets are not valid for admission.',
  'Sandbox test refund policy. The approved refund policy will appear here.',
  'Sandbox test only.',
  'Sandbox test arrival instructions. The approved arrival details will appear here.',
  now(), 'sandbox-seed');

insert into public.ticketing_releases (environment, category, release, position, price_cents, base_inventory)
select s.environment, r.category, r.release, r.position, r.price_cents, r.inventory
from public.ticketing_settings s
cross join (values
  ('ga', 'early', 1, 4000, 25), ('ga', 'regular', 2, 5000, 100), ('ga', 'final', 3, 6500, 25),
  ('vip', 'early', 1, 8500, 10), ('vip', 'regular', 2, 10000, 30), ('vip', 'final', 3, 12500, 10)
) as r (category, release, position, price_cents, inventory);

-- Helpers -------------------------------------------------------------------

create function public.ticketing_token() returns text
language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
$$;

create function public.ticketing_reference(p_env text) returns text
language sql volatile set search_path = '' as $$
  select case when p_env = 'sandbox' then 'TEST-' else 'RE-' end
    || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
$$;

create function public.ticketing_error(p_code text, p_extra jsonb default '{}') returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('ok', false, 'code', p_code) || p_extra;
$$;

-- Occupancy: confirmed seats, seats in checkout, and legacy manual orders (production only).
create function public.ticketing_occupancy(p_env text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'paid', coalesce(sum(quantity - refunded_quantity) filter (where kind = 'paid' and status = 'paid'), 0),
    'complimentary', coalesce(sum(quantity - refunded_quantity) filter (where kind = 'complimentary' and status = 'paid'), 0),
    'sponsor', coalesce(sum(quantity - refunded_quantity) filter (where kind = 'sponsor' and status = 'paid'), 0),
    'held', coalesce(sum(quantity) filter (where status = 'processing' or (status = 'held' and expires_at > now())), 0),
    'legacy', case when p_env = 'production'
      then coalesce((select sum(t.quantity) from public.ticket_orders t where t.payment_status = 'paid'), 0) else 0 end)
  from public.ticketing_orders where environment = p_env;
$$;

create function public.ticketing_release_counts(p_env text)
returns table (category text, release text, "position" integer, price_cents integer, inventory integer,
  sold integer, held integer, available integer, closed boolean, revenue_cents bigint)
language sql stable set search_path = '' as $$
  select r.category, r.release, r.position, r.price_cents, r.base_inventory + r.carried_in,
    c.sold, c.held,
    case when r.closed_at is null then greatest(0, r.base_inventory + r.carried_in - c.sold - c.held) else 0 end,
    r.closed_at is not null, c.revenue
  from public.ticketing_releases r
  cross join lateral (
    select coalesce(sum(o.quantity - o.refunded_quantity) filter (where o.status = 'paid'), 0)::integer as sold,
      coalesce(sum(o.quantity) filter (where o.status = 'processing' or (o.status = 'held' and o.expires_at > now())), 0)::integer as held,
      coalesce(sum(o.total_cents) filter (where o.paid_at is not null), 0)::bigint as revenue
    from public.ticketing_orders o
    where o.environment = r.environment and o.category = r.category and o.release = r.release
  ) c
  where r.environment = p_env;
$$;

create function public.ticketing_venue_left(p_env text) returns integer
language sql stable set search_path = '' as $$
  select coalesce(s.venue_capacity, 0) - ((o.v->>'paid')::integer + (o.v->>'complimentary')::integer
    + (o.v->>'sponsor')::integer + (o.v->>'held')::integer + (o.v->>'legacy')::integer)
  from public.ticketing_settings s, lateral (select public.ticketing_occupancy(p_env) as v) o
  where s.environment = p_env;
$$;

-- The active release is the first one not closed by confirmed payments.
create function public.ticketing_offers(p_env text) returns jsonb
language sql stable set search_path = '' as $$
  with occ as (select public.ticketing_occupancy(p_env) as v),
  venue as (
    select public.ticketing_venue_left(p_env) as left_seats,
      coalesce((select venue_capacity from public.ticketing_settings where environment = p_env), 0)
        - ((v->>'paid')::integer + (v->>'complimentary')::integer + (v->>'sponsor')::integer + (v->>'legacy')::integer) as confirmed_left
    from occ
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'category', c.category,
    'release', a.release,
    'price_cents', a.price_cents,
    'available', greatest(0, least(coalesce(a.available, 0), venue.left_seats)),
    'status', case
      when a.release is null or venue.confirmed_left <= 0 then 'sold_out'
      when least(a.available, venue.left_seats) <= 0 then 'reserved'
      else 'available' end
  ) order by c.category), '[]'::jsonb)
  from (values ('ga'), ('vip')) c (category)
  cross join venue
  left join lateral (
    select * from public.ticketing_release_counts(p_env) rc
    where rc.category = c.category and not rc.closed order by rc."position" limit 1
  ) a on true;
$$;

create function public.ticketing_order_json(p_id uuid, p_private boolean default false) returns jsonb
language sql stable set search_path = '' as $$
  select (to_jsonb(o) - 'payment_source' - 'request_key')
    || jsonb_build_object(
      'status', case when o.status = 'held' and o.expires_at <= now() then 'expired' else o.status end,
      'server_now', now(),
      'passes', coalesce((select jsonb_agg(to_jsonb(p) order by p.position) from public.ticketing_passes p where p.order_id = o.id), '[]'),
      'refunds', coalesce((select jsonb_agg(to_jsonb(f) order by f.created_at) from public.ticketing_refunds f where f.order_id = o.id), '[]'),
      'mail', (select jsonb_build_object('status', e.status, 'sent_at', e.sent_at, 'error', e.error, 'attempts', e.attempts)
        from public.ticketing_emails e where e.order_id = o.id and e.kind = 'confirmation' order by e.created_at desc limit 1))
    || case when p_private then jsonb_build_object('payment_source', o.payment_source) else '{}'::jsonb end
  from public.ticketing_orders o where o.id = p_id;
$$;

create function public.ticketing_issue(p_order uuid) returns void
language plpgsql set search_path = '' as $$
declare o public.ticketing_orders;
begin
  select * into strict o from public.ticketing_orders where id = p_order;
  if o.status <> 'paid' then raise exception 'Passes require a confirmed order'; end if;
  insert into public.ticketing_passes (environment, order_id, position, code)
  select o.environment, o.id, n,
    case when o.environment = 'sandbox' then 'TEST' else 'RE' end
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
  from generate_series(1, o.quantity) n
  on conflict (order_id, position) do nothing;
  insert into public.ticketing_emails (environment, dedupe_key, kind, order_id, recipient)
  values (o.environment, 'confirmation:' || o.id, 'confirmation', o.id, o.email)
  on conflict (dedupe_key) do nothing;
end;
$$;

-- Public API ------------------------------------------------------------------

create function public.ticketing_state(p_env text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('settings', to_jsonb(s), 'offers', public.ticketing_offers(p_env),
    'catalog', (select jsonb_agg(jsonb_build_object('category', r.category, 'release', r.release,
      'price_cents', r.price_cents, 'inventory', r.base_inventory) order by r.category, r.position)
      from public.ticketing_releases r where r.environment = p_env),
    'server_now', now())
  from public.ticketing_settings s where s.environment = p_env;
$$;

create function public.ticketing_allow(p_env text, p_bucket text, p_max integer) returns boolean
language plpgsql set search_path = '' as $$
declare w timestamptz := date_bin('10 minutes', now(), '2000-01-01'); n integer;
begin
  delete from public.ticketing_limits where window_start < w - interval '1 hour';
  insert into public.ticketing_limits values (p_env, p_bucket, w, 1)
  on conflict (environment, bucket, window_start) do update set hits = public.ticketing_limits.hits + 1
  returning hits into n;
  return n <= p_max;
end;
$$;

create function public.ticketing_reserve(p_env text, p_input jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  s public.ticketing_settings;
  offer jsonb;
  existing public.ticketing_orders;
  new_id uuid;
  qty integer := (p_input->>'quantity')::integer;
  mail text := lower(trim(p_input->>'email'));
begin
  select * into strict s from public.ticketing_settings where environment = p_env for update;

  select * into existing from public.ticketing_orders
    where environment = p_env and request_key = p_input->>'request_key';
  if found then
    if existing.email <> mail then return public.ticketing_error('invalid'); end if;
    return jsonb_build_object('ok', true, 'order', public.ticketing_order_json(existing.id));
  end if;

  if s.paused or s.approved_at is null then return public.ticketing_error('closed'); end if;
  if now() < s.launch_at or now() >= s.sales_close_at then return public.ticketing_error('closed'); end if;
  if qty is null or qty < 1 or qty > s.max_per_order then
    return public.ticketing_error('quantity', jsonb_build_object('max', s.max_per_order));
  end if;
  if coalesce(p_input->>'terms', '') <> s.checkout_terms then return public.ticketing_error('terms'); end if;

  update public.ticketing_orders set status = 'expired'
    where environment = p_env and status = 'held' and expires_at <= now();
  if (select count(*) from public.ticketing_orders
      where environment = p_env and email = mail and status in ('held', 'processing')) >= 2 then
    return public.ticketing_error('too_many_holds');
  end if;

  select value into offer from jsonb_array_elements(public.ticketing_offers(p_env))
    where value->>'category' = p_input->>'category';
  if offer is null then return public.ticketing_error('invalid'); end if;
  if offer->>'status' = 'sold_out' then return public.ticketing_error('sold_out'); end if;
  if offer->>'release' is distinct from p_input->>'release'
    or (offer->>'price_cents')::integer is distinct from (p_input->>'unit_cents')::integer then
    return public.ticketing_error('price_changed', jsonb_build_object('offer', offer));
  end if;
  if (offer->>'available')::integer < qty then
    return public.ticketing_error('unavailable', jsonb_build_object('available', (offer->>'available')::integer));
  end if;

  insert into public.ticketing_orders (environment, reference, access_token, request_key, kind, status,
    category, release, quantity, unit_cents, total_cents, first_name, last_name, email, phone,
    accepted_terms, expires_at)
  values (p_env, public.ticketing_reference(p_env), public.ticketing_token(), p_input->>'request_key', 'paid', 'held',
    offer->>'category', offer->>'release', qty, (offer->>'price_cents')::integer,
    (offer->>'price_cents')::integer * qty, p_input->>'first_name', p_input->>'last_name', mail,
    coalesce(p_input->>'phone', ''), s.checkout_terms || E'\n\n' || s.refund_policy,
    now() + make_interval(mins => s.hold_minutes))
  returning id into new_id;
  return jsonb_build_object('ok', true, 'order', public.ticketing_order_json(new_id));
end;
$$;

create function public.ticketing_get_order(p_env text, p_token text default null, p_id uuid default null,
  p_payment text default null, p_private boolean default false) returns jsonb
language sql stable set search_path = '' as $$
  select public.ticketing_order_json(o.id, p_private) from public.ticketing_orders o
  where o.environment = p_env and (o.access_token = p_token or o.id = p_id or o.square_payment_id = p_payment)
  limit 1;
$$;

-- Only one caller can move a hold into processing, so one hold yields one charge.
create function public.ticketing_begin_payment(p_env text, p_token text, p_source text) returns jsonb
language plpgsql set search_path = '' as $$
declare s public.ticketing_settings; o public.ticketing_orders;
begin
  select * into strict s from public.ticketing_settings where environment = p_env for update;
  select * into o from public.ticketing_orders where environment = p_env and access_token = p_token for update;
  if not found then return public.ticketing_error('not_found'); end if;
  if o.status = 'held' and o.expires_at <= now() then
    update public.ticketing_orders set status = 'expired' where id = o.id;
    return public.ticketing_error('expired');
  end if;
  if o.status <> 'held' then return public.ticketing_error(o.status, jsonb_build_object('order', public.ticketing_order_json(o.id))); end if;
  if s.paused or s.approved_at is null then return public.ticketing_error('closed'); end if;
  update public.ticketing_orders set status = 'processing', processing_at = now(), payment_source = p_source
    where id = o.id;
  return jsonb_build_object('ok', true, 'order', public.ticketing_order_json(o.id, true));
end;
$$;

create function public.ticketing_note_payment(p_env text, p_id uuid, p_payment text) returns boolean
language sql set search_path = '' as $$
  with u as (update public.ticketing_orders set square_payment_id = p_payment
    where environment = p_env and id = p_id and status = 'processing' and square_payment_id is null
      and coalesce(p_payment, '') <> '' returning 1)
  select exists (select 1 from u);
$$;

create function public.ticketing_confirm(p_env text, p_id uuid, p_payment jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare o public.ticketing_orders; r public.ticketing_releases; sold integer;
begin
  perform 1 from public.ticketing_settings where environment = p_env for update;
  select * into o from public.ticketing_orders where environment = p_env and id = p_id for update;
  if not found then return public.ticketing_error('not_found'); end if;
  if coalesce(p_payment->>'id', '') = '' or p_payment->>'status' is distinct from 'COMPLETED' then
    return public.ticketing_error('not_completed');
  end if;
  if o.paid_at is not null and o.square_payment_id = p_payment->>'id' then
    return jsonb_build_object('ok', true, 'duplicate', true, 'order', public.ticketing_order_json(o.id));
  end if;
  if (p_payment->>'amount_cents')::integer is distinct from o.total_cents
    or p_payment->>'currency' is distinct from o.currency
    or o.status <> 'processing'
    or (o.square_payment_id is not null and o.square_payment_id <> p_payment->>'id') then
    update public.ticketing_orders set needs_review = 'Square payment ' || (p_payment->>'id')
      || ' did not match this order (' || o.status || ').' where id = o.id;
    return public.ticketing_error('mismatch');
  end if;

  update public.ticketing_orders set status = 'paid', paid_at = now(), payment_source = null,
    square_payment_id = p_payment->>'id', square_order_id = coalesce(p_payment->>'order_id', ''),
    receipt_url = coalesce(p_payment->>'receipt_url', '')
    where id = o.id;
  perform public.ticketing_issue(o.id);

  select * into strict r from public.ticketing_releases
    where environment = p_env and category = o.category and release = o.release;
  select coalesce(sum(quantity - refunded_quantity), 0) into sold from public.ticketing_orders
    where environment = p_env and category = o.category and release = o.release and status = 'paid';
  if sold >= r.base_inventory + r.carried_in and r.closed_at is null then
    update public.ticketing_releases set closed_at = now()
      where environment = p_env and category = o.category and release = o.release;
  end if;
  return jsonb_build_object('ok', true, 'duplicate', false, 'order', public.ticketing_order_json(o.id));
end;
$$;

create function public.ticketing_fail(p_env text, p_id uuid, p_reason text, p_payment text default null) returns boolean
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.ticketing_settings where environment = p_env for update;
  update public.ticketing_orders set status = 'failed', failure = left(coalesce(p_reason, ''), 300),
    payment_source = null, square_payment_id = coalesce(nullif(p_payment, ''), square_payment_id)
    where environment = p_env and id = p_id and status = 'processing';
  return found;
end;
$$;

create function public.ticketing_cancel_hold(p_env text, p_token text) returns boolean
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.ticketing_settings where environment = p_env for update;
  update public.ticketing_orders set status = 'cancelled'
    where environment = p_env and access_token = p_token and status = 'held';
  return found;
end;
$$;

-- Voids seats and returns them to sale without reopening a closed release.
create function public.ticketing_void_seats(p_order uuid, p_count integer) returns integer
language plpgsql set search_path = '' as $$
declare o public.ticketing_orders; r public.ticketing_releases; target text; n integer;
begin
  select * into strict o from public.ticketing_orders where id = p_order;
  with picked as (
    select id from public.ticketing_passes where order_id = p_order and status <> 'void'
    order by (status = 'checked_in'), position desc limit p_count for update
  ), done as (
    update public.ticketing_passes set status = 'void', voided_at = now()
    where id in (select id from picked) returning 1
  ) select count(*) into n from done;
  if n = 0 then return 0; end if;
  update public.ticketing_orders set refunded_quantity = refunded_quantity + n where id = p_order;
  if o.kind = 'paid' then
    select * into strict r from public.ticketing_releases
      where environment = o.environment and category = o.category and release = o.release;
    if r.closed_at is not null then
      select release into target from public.ticketing_releases
        where environment = o.environment and category = o.category and closed_at is null
        order by position limit 1;
      -- When everything is sold out, only the final release reopens.
      target := coalesce(target, 'final');
      update public.ticketing_releases set closed_at = null,
        carried_in = carried_in + case when release = o.release then 0 else n end
        where environment = o.environment and category = o.category and release = target;
    end if;
  end if;
  return n;
end;
$$;

create function public.ticketing_record_refund(p_env text, p_refund jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  o public.ticketing_orders; prior public.ticketing_refunds;
  amount integer := (p_refund->>'amount_cents')::integer;
  st text := p_refund->>'status';
  seats integer := 0; total_refunded integer; review text;
begin
  perform 1 from public.ticketing_settings where environment = p_env for update;
  select * into o from public.ticketing_orders
    where environment = p_env and square_payment_id = p_refund->>'payment_id' and paid_at is not null for update;
  if not found then return public.ticketing_error('not_found'); end if;
  if amount is null or amount <= 0 or p_refund->>'currency' is distinct from o.currency then
    return public.ticketing_error('mismatch');
  end if;
  select * into prior from public.ticketing_refunds where id = p_refund->>'id';
  if found and prior.status in ('COMPLETED', 'REJECTED', 'FAILED') then
    return jsonb_build_object('ok', true, 'duplicate', true, 'order', public.ticketing_order_json(o.id));
  end if;

  insert into public.ticketing_refunds (id, environment, order_id, amount_cents, status, reason, created_by)
  values (p_refund->>'id', p_env, o.id, amount, st, left(coalesce(p_refund->>'reason', ''), 190), coalesce(p_refund->>'actor', ''))
  on conflict (id) do update set status = excluded.status, updated_at = now(),
    created_by = case when public.ticketing_refunds.created_by = '' then excluded.created_by else public.ticketing_refunds.created_by end;

  if st = 'COMPLETED' then
    total_refunded := least(o.total_cents, o.refunded_cents + amount);
    review := o.needs_review;
    if total_refunded = o.total_cents then
      seats := public.ticketing_void_seats(o.id, o.quantity);
    elsif amount % o.unit_cents = 0 then
      seats := public.ticketing_void_seats(o.id, amount / o.unit_cents);
    else
      review := 'A partial refund does not match a whole number of tickets. No tickets were voided.';
    end if;
    update public.ticketing_refunds set quantity = seats where id = p_refund->>'id';
    update public.ticketing_orders set refunded_cents = total_refunded, needs_review = review,
      status = case when total_refunded = total_cents then 'refunded' else status end where id = o.id;
    if total_refunded = o.total_cents then
      update public.ticketing_emails set status = 'skipped', error = 'Order refunded'
        where order_id = o.id and kind in ('confirmation', 'reminder') and status in ('pending', 'failed');
    end if;
    insert into public.ticketing_emails (environment, dedupe_key, kind, order_id, recipient, payload)
    values (p_env, 'refund:' || (p_refund->>'id'), 'refund', o.id, o.email,
      jsonb_build_object('amount_cents', amount, 'quantity', seats, 'full', total_refunded = o.total_cents))
    on conflict (dedupe_key) do nothing;
  end if;
  update public.ticketing_orders set refund_pending = exists (
    select 1 from public.ticketing_refunds where order_id = o.id and status = 'PENDING') where id = o.id;
  return jsonb_build_object('ok', true, 'duplicate', false, 'order', public.ticketing_order_json(o.id));
end;
$$;

create function public.ticketing_join_waitlist(p_env text, p_input jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare new_id uuid; mail text := lower(trim(p_input->>'email'));
begin
  perform 1 from public.ticketing_settings where environment = p_env for update;
  if not exists (select 1 from jsonb_array_elements(public.ticketing_offers(p_env)) v
      where v->>'category' = p_input->>'category' and v->>'status' = 'sold_out') then
    return public.ticketing_error('not_sold_out');
  end if;
  insert into public.ticketing_waitlist (environment, category, name, email, quantity)
  values (p_env, p_input->>'category', p_input->>'name', mail, (p_input->>'quantity')::integer)
  on conflict (environment, category, email) do nothing returning id into new_id;
  if new_id is not null then
    insert into public.ticketing_emails (environment, dedupe_key, kind, waitlist_id, recipient)
    values (p_env, 'waitlist:' || new_id, 'waitlist', new_id, mail);
  end if;
  return jsonb_build_object('ok', true, 'id', new_id);
end;
$$;

-- Email outbox ------------------------------------------------------------------

create function public.ticketing_claim_emails(p_env text, p_order uuid default null,
  p_waitlist uuid default null, p_limit integer default 10) returns jsonb
language plpgsql set search_path = '' as $$
declare result jsonb;
begin
  with due as (
    select e.id from public.ticketing_emails e
    where e.environment = p_env
      and (p_order is null or e.order_id = p_order)
      and (p_waitlist is null or e.waitlist_id = p_waitlist)
      and (e.status = 'pending'
        or (e.status = 'sending' and e.claimed_at < now() - interval '2 minutes')
        or (e.status = 'failed' and e.attempts < 6 and e.claimed_at < now() - make_interval(mins => e.attempts * 2)))
    order by e.created_at limit p_limit for update skip locked
  ), claimed as (
    update public.ticketing_emails e set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
    from due where e.id = due.id returning e.*
  )
  select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object(
    'order', case when c.order_id is null then null else public.ticketing_order_json(c.order_id) end,
    'waitlist', (select to_jsonb(w) from public.ticketing_waitlist w where w.id = c.waitlist_id),
    'arrival', (select s.arrival_instructions from public.ticketing_settings s where s.environment = p_env)
  )), '[]') into result from claimed c;
  return result;
end;
$$;

create function public.ticketing_finish_email(p_id uuid, p_status text, p_provider text, p_error text) returns boolean
language sql set search_path = '' as $$
  with u as (update public.ticketing_emails set status = p_status, provider_id = coalesce(p_provider, ''),
    error = left(coalesce(p_error, ''), 300), sent_at = case when p_status = 'sent' then now() end
    where id = p_id and status = 'sending' returning 1)
  select exists (select 1 from u);
$$;

create function public.ticketing_resend(p_env text, p_id uuid, p_actor text) returns jsonb
language plpgsql set search_path = '' as $$
declare o public.ticketing_orders;
begin
  select * into o from public.ticketing_orders where environment = p_env and id = p_id and status = 'paid' for update;
  if not found then return public.ticketing_error('not_found'); end if;
  if exists (select 1 from public.ticketing_emails where order_id = o.id and kind = 'confirmation'
      and (status in ('pending', 'sending') or (status = 'sent' and created_at > now() - interval '30 seconds'))) then
    return public.ticketing_error('in_progress');
  end if;
  update public.ticketing_emails set status = 'skipped' where order_id = o.id and kind = 'confirmation' and status = 'failed';
  insert into public.ticketing_emails (environment, dedupe_key, kind, order_id, recipient)
  values (p_env, 'confirmation:' || o.id || ':' || gen_random_uuid(), 'confirmation', o.id, o.email);
  insert into public.ticketing_audit (environment, actor, action, target) values (p_env, p_actor, 'resend', o.reference);
  return jsonb_build_object('ok', true);
end;
$$;

create function public.ticketing_queue_reminders(p_env text, p_campaign text, p_message text, p_actor text) returns integer
language plpgsql set search_path = '' as $$
declare n integer;
begin
  with q as (
    insert into public.ticketing_emails (environment, dedupe_key, kind, order_id, recipient, payload)
    select p_env, 'reminder:' || p_campaign || ':' || o.id, 'reminder', o.id, o.email,
      jsonb_build_object('message', coalesce(p_message, ''), 'campaign', p_campaign)
    from public.ticketing_orders o where o.environment = p_env and o.status = 'paid'
    on conflict (dedupe_key) do nothing returning 1
  ) select count(*) into n from q;
  if n > 0 then
    insert into public.ticketing_audit (environment, actor, action, target) values (p_env, p_actor, 'reminders', p_campaign);
  end if;
  return n;
end;
$$;

create function public.ticketing_unsettled(p_env text, p_min_age_seconds integer default 20) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'orders', coalesce((select jsonb_agg(public.ticketing_order_json(o.id, true)) from (
      select id from public.ticketing_orders where environment = p_env and status = 'processing'
        and processing_at < now() - make_interval(secs => p_min_age_seconds)
      order by processing_at limit 20) o), '[]'),
    'refunds', coalesce((select jsonb_agg(f.id) from public.ticketing_refunds f
      where f.environment = p_env and f.status = 'PENDING'), '[]'));
$$;

-- Staff -------------------------------------------------------------------------

create function public.ticketing_check_in(p_env text, p_code text, p_actor text) returns jsonb
language plpgsql set search_path = '' as $$
declare p public.ticketing_passes; o public.ticketing_orders; outcome text;
begin
  select o2.* into o from public.ticketing_orders o2 join public.ticketing_passes p2 on p2.order_id = o2.id
    where p2.environment = p_env and p2.code = upper(trim(p_code)) for update of o2;
  if not found then return jsonb_build_object('result', 'invalid'); end if;
  select * into strict p from public.ticketing_passes where environment = p_env and code = upper(trim(p_code)) for update;
  if p.status = 'void' or o.status <> 'paid' then outcome := 'void';
  elsif o.refund_pending then outcome := 'refund_pending';
  elsif p.status = 'checked_in' then outcome := 'duplicate';
  else
    update public.ticketing_passes set status = 'checked_in', checked_in_at = now(), checked_in_by = p_actor
      where id = p.id returning * into p;
    outcome := 'checked_in';
  end if;
  return jsonb_build_object('result', outcome, 'guest', trim(o.first_name || ' ' || o.last_name),
    'category', o.category, 'kind', o.kind, 'reference', o.reference, 'position', p.position,
    'quantity', o.quantity, 'checked_in_at', p.checked_in_at, 'checked_in_by', p.checked_in_by,
    'organization', o.organization);
end;
$$;

create function public.ticketing_allocate(p_env text, p_input jsonb, p_actor text) returns jsonb
language plpgsql set search_path = '' as $$
declare s public.ticketing_settings; occ jsonb; used integer; paid_total integer; new_id uuid;
  qty integer := (p_input->>'quantity')::integer;
begin
  select * into strict s from public.ticketing_settings where environment = p_env for update;
  if p_input->>'kind' not in ('complimentary', 'sponsor') or qty is null or qty not between 1 and 50
    or p_input->>'category' not in ('ga', 'vip') then return public.ticketing_error('invalid'); end if;
  if s.venue_capacity is null then return public.ticketing_error('no_capacity'); end if;
  occ := public.ticketing_occupancy(p_env);
  select sum(base_inventory) into paid_total from public.ticketing_releases where environment = p_env;
  -- The full paid allocation stays reserved for buyers.
  used := (occ->>'complimentary')::integer + (occ->>'sponsor')::integer + (occ->>'legacy')::integer;
  if paid_total + used + qty > s.venue_capacity then
    return public.ticketing_error('capacity', jsonb_build_object('available', greatest(0, s.venue_capacity - paid_total - used)));
  end if;
  insert into public.ticketing_orders (environment, reference, access_token, kind, status, category, quantity,
    unit_cents, total_cents, first_name, last_name, email, phone, organization, notes, created_by, paid_at)
  values (p_env, public.ticketing_reference(p_env), public.ticketing_token(), p_input->>'kind', 'paid',
    p_input->>'category', qty, 0, 0, p_input->>'first_name', coalesce(p_input->>'last_name', ''),
    lower(trim(p_input->>'email')), coalesce(p_input->>'phone', ''), coalesce(p_input->>'organization', ''),
    coalesce(p_input->>'notes', ''), p_actor, now())
  returning id into new_id;
  perform public.ticketing_issue(new_id);
  insert into public.ticketing_audit (environment, actor, action, target)
    values (p_env, p_actor, 'allocate_' || (p_input->>'kind'), new_id::text);
  return jsonb_build_object('ok', true, 'order', public.ticketing_order_json(new_id));
end;
$$;

create function public.ticketing_revoke(p_env text, p_id uuid, p_actor text) returns jsonb
language plpgsql set search_path = '' as $$
declare o public.ticketing_orders;
begin
  perform 1 from public.ticketing_settings where environment = p_env for update;
  select * into o from public.ticketing_orders
    where environment = p_env and id = p_id and kind <> 'paid' and status = 'paid' for update;
  if not found then return public.ticketing_error('not_found'); end if;
  perform public.ticketing_void_seats(o.id, o.quantity);
  update public.ticketing_orders set status = 'cancelled' where id = o.id;
  update public.ticketing_emails set status = 'skipped', error = 'Order cancelled'
    where order_id = o.id and status in ('pending', 'failed');
  insert into public.ticketing_audit (environment, actor, action, target) values (p_env, p_actor, 'revoke', o.reference);
  return jsonb_build_object('ok', true);
end;
$$;

create function public.ticketing_update_settings(p_env text, p_input jsonb, p_actor text) returns jsonb
language plpgsql set search_path = '' as $$
declare s public.ticketing_settings; occ jsonb; cap integer; action text := p_input->>'action';
begin
  select * into strict s from public.ticketing_settings where environment = p_env for update;
  if action = 'save' then
    cap := nullif(p_input->>'venue_capacity', '')::integer;
    occ := public.ticketing_occupancy(p_env);
    if cap is not null and cap < 200 + (occ->>'complimentary')::integer + (occ->>'sponsor')::integer + (occ->>'legacy')::integer then
      return public.ticketing_error('capacity');
    end if;
    update public.ticketing_settings set venue_capacity = cap,
      max_per_order = coalesce(nullif(p_input->>'max_per_order', '')::integer, max_per_order),
      checkout_terms = trim(coalesce(p_input->>'checkout_terms', '')),
      refund_policy = trim(coalesce(p_input->>'refund_policy', '')),
      tax_treatment = trim(coalesce(p_input->>'tax_treatment', '')),
      arrival_instructions = trim(coalesce(p_input->>'arrival_instructions', '')),
      -- Changing production terms withdraws approval until the owner approves again.
      approved_at = case when p_env = 'production' then null else approved_at end,
      approved_by = case when p_env = 'production' then '' else approved_by end,
      updated_at = now()
      where environment = p_env;
  elsif action = 'approve' then
    if s.venue_capacity is null or s.checkout_terms = '' or s.refund_policy = '' or s.tax_treatment = '' then
      return public.ticketing_error('incomplete');
    end if;
    if p_env = 'production' and s.email_verified_at is null then return public.ticketing_error('email_unverified'); end if;
    update public.ticketing_settings set approved_at = now(), approved_by = p_actor, paused = false where environment = p_env;
  elsif action = 'pause' then
    update public.ticketing_settings set paused = true where environment = p_env;
  elsif action = 'resume' then
    update public.ticketing_settings set paused = false where environment = p_env;
  elsif action = 'email_verified' then
    update public.ticketing_settings set email_verified_at = now() where environment = p_env;
  elsif action = 'arrival' then
    update public.ticketing_settings set arrival_instructions = trim(coalesce(p_input->>'arrival_instructions', '')) where environment = p_env;
  else
    return public.ticketing_error('invalid');
  end if;
  insert into public.ticketing_audit (environment, actor, action) values (p_env, p_actor, 'settings_' || action);
  return jsonb_build_object('ok', true);
end;
$$;

create function public.ticketing_report(p_env text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'settings', (select to_jsonb(s) from public.ticketing_settings s where environment = p_env),
    'offers', public.ticketing_offers(p_env),
    'occupancy', public.ticketing_occupancy(p_env),
    'releases', (select jsonb_agg(to_jsonb(r) order by r.category, r."position") from public.ticketing_release_counts(p_env) r),
    'orders', coalesce((select jsonb_agg(public.ticketing_order_json(o.id) - 'access_token' - 'accepted_terms' order by o.created_at desc)
      from public.ticketing_orders o where o.environment = p_env
        and (o.paid_at is not null or o.status in ('processing', 'failed') or o.needs_review <> ''
          or (o.status = 'held' and o.expires_at > now()))), '[]'),
    'abandoned', (select count(*) from public.ticketing_orders o where o.environment = p_env
      and o.kind = 'paid' and (o.status in ('expired', 'cancelled') or (o.status = 'held' and o.expires_at <= now()))),
    'waitlist', coalesce((select jsonb_agg(to_jsonb(w) order by w.created_at) from public.ticketing_waitlist w where w.environment = p_env), '[]'),
    'reminders', (select jsonb_build_object('sent', count(*) filter (where status = 'sent'),
      'waiting', count(*) filter (where status in ('pending', 'sending')), 'failed', count(*) filter (where status = 'failed'))
      from public.ticketing_emails where environment = p_env and kind = 'reminder'));
$$;

-- Sandbox-only tools for rehearsing release transitions.
create function public.ticketing_sandbox_tool(p_action text, p_category text, p_actor text) returns jsonb
language plpgsql set search_path = '' as $$
declare a record; left_over integer; n integer; new_id uuid;
begin
  perform 1 from public.ticketing_settings where environment = 'sandbox' for update;
  if p_action = 'reset' then
    delete from public.ticketing_emails where environment = 'sandbox';
    delete from public.ticketing_refunds where environment = 'sandbox';
    delete from public.ticketing_passes where environment = 'sandbox';
    delete from public.ticketing_orders where environment = 'sandbox';
    delete from public.ticketing_waitlist where environment = 'sandbox';
    update public.ticketing_releases set carried_in = 0, closed_at = null where environment = 'sandbox';
  elsif p_action in ('fill', 'fill_most') then
    select * into a from public.ticketing_release_counts('sandbox') r
      where r.category = p_category and not r.closed order by r."position" limit 1;
    if not found then return public.ticketing_error('sold_out'); end if;
    left_over := a.available - case when p_action = 'fill_most' then 1 else 0 end;
    while left_over > 0 loop
      n := least(left_over, 20);
      insert into public.ticketing_orders (environment, reference, access_token, kind, status, category, release,
        quantity, unit_cents, total_cents, first_name, last_name, email, expires_at, notes, created_by)
      values ('sandbox', public.ticketing_reference('sandbox'), public.ticketing_token(), 'paid', 'processing',
        a.category, a.release, n, a.price_cents, a.price_cents * n, 'Simulated', 'Buyer', 'simulated@example.invalid',
        now(), 'Simulated sandbox sale', p_actor) returning id into new_id;
      perform public.ticketing_confirm('sandbox', new_id, jsonb_build_object('id', 'sim-' || new_id,
        'status', 'COMPLETED', 'amount_cents', a.price_cents * n, 'currency', 'USD'));
      update public.ticketing_emails set status = 'skipped', error = 'Simulated sale' where order_id = new_id;
      left_over := left_over - n;
    end loop;
  else
    return public.ticketing_error('invalid');
  end if;
  insert into public.ticketing_audit (environment, actor, action, target) values ('sandbox', p_actor, 'sandbox_' || p_action, coalesce(p_category, ''));
  return jsonb_build_object('ok', true);
end;
$$;

-- Permissions -------------------------------------------------------------------

do $$
declare item record;
begin
  for item in select tablename from pg_tables where schemaname = 'public' and tablename like 'ticketing\_%' loop
    execute format('alter table public.%I enable row level security', item.tablename);
    execute format('revoke all on table public.%I from public, anon, authenticated', item.tablename);
    execute format('grant select, insert, update, delete on table public.%I to service_role', item.tablename);
  end loop;
  for item in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'ticketing\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', item.sig);
    execute format('grant execute on function %s to service_role', item.sig);
  end loop;
end $$;
grant usage, select on sequence public.ticketing_audit_id_seq to service_role;
