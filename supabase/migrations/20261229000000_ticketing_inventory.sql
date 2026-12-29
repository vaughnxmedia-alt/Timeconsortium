begin;

create table public.box_office_events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  subtitle text not null default '',
  hero_image_path text check (hero_image_path ~ '^/images/[a-zA-Z0-9/_-]+\.(webp|jpg|jpeg|png|avif)$'),
  venue text not null,
  starts_at timestamptz not null,
  sales_start_at timestamptz,
  sales_enabled boolean not null default false,
  capacity integer check (capacity > 0),
  reservation_minutes integer not null default 10 check (reservation_minutes between 1 and 30),
  max_per_order integer not null default 8 check (max_per_order between 1 and 20),
  currency text not null default 'USD' check (currency = 'USD'),
  tax_basis_points integer check (tax_basis_points between 0 and 10000),
  customer_fee_per_ticket_cents integer check (customer_fee_per_ticket_cents between 0 and 10000),
  checkout_terms text,
  refund_policy text,
  accessibility_info text,
  arrival_instructions text,
  approval_at timestamptz,
  check (not sales_enabled or
    (capacity is not null and approval_at is not null and checkout_terms is not null
      and refund_policy is not null and arrival_instructions is not null
      and tax_basis_points is not null and customer_fee_per_ticket_cents is not null))
);

create table public.box_office_categories (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.box_office_events(id),
  slug text not null,
  label text not null,
  benefits text[] not null default '{}',
  unique (event_id, slug)
);

create table public.box_office_releases (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.box_office_categories(id),
  position integer not null check (position > 0),
  label text not null,
  price_cents integer not null check (price_cents >= 100),
  inventory integer not null check (inventory > 0),
  opens_at timestamptz,
  closes_at timestamptz,
  check (opens_at is null or closes_at is null or closes_at > opens_at),
  unique (category_id, position),
  unique (id, category_id)
);

create table public.box_office_promotions (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.box_office_events(id),
  code text not null check (code ~ '^[A-Z0-9-]{3,32}$'),
  discount_cents integer not null check (discount_cents > 0),
  order_limit integer not null check (order_limit between 1 and 1000),
  expires_at timestamptz not null,
  unique (event_id, code)
);

create table public.box_office_orders (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.box_office_categories(id),
  release_id uuid,
  promotion_id uuid references public.box_office_promotions(id),
  kind text not null default 'paid' check (kind in ('paid', 'complimentary', 'sponsor')),
  state text not null default 'held' check (state in ('held', 'processing', 'paid', 'failed', 'expired', 'refunded', 'cancelled')),
  first_name text not null,
  last_name text not null,
  email text not null,
  phone text not null,
  attendees text[] not null,
  quantity integer generated always as (cardinality(attendees)) stored,
  unit_cents integer not null check (unit_cents >= 0),
  tax_cents integer not null default 0 check (tax_cents >= 0),
  customer_fee_cents integer not null default 0 check (customer_fee_cents >= 0),
  provider_fee_cents integer check (provider_fee_cents >= 0),
  currency text not null default 'USD' check (currency = 'USD'),
  marketing_consent boolean not null default false,
  terms_accepted_at timestamptz,
  accepted_terms text,
  city text,
  region text,
  postal_code text,
  referral text,
  campaign jsonb not null default '{}',
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  paid_at timestamptz,
  provider_payment_id text unique,
  provider_refund_id text unique,
  confirmation_sent_at timestamptz,
  confirmation text unique,
  access_token uuid not null unique default gen_random_uuid(),
  foreign key (release_id, category_id) references public.box_office_releases(id, category_id),
  check (cardinality(attendees) between 1 and 20),
  check ((kind = 'paid' and release_id is not null and expires_at is not null
    and terms_accepted_at is not null and accepted_terms is not null)
    or (kind <> 'paid' and release_id is null and unit_cents = 0))
);

create index box_office_orders_release on public.box_office_orders(release_id, state);
create index box_office_orders_category on public.box_office_orders(category_id, state);

create table public.box_office_tickets (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.box_office_orders(id),
  position integer not null,
  attendee text not null,
  qr_token uuid not null unique default gen_random_uuid(),
  checked_in_at timestamptz,
  checked_in_by text,
  unique (order_id, position)
);

create table public.box_office_waitlist (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.box_office_categories(id),
  name text not null,
  email text not null,
  quantity integer not null check (quantity between 1 and 20),
  created_at timestamptz not null default now(),
  invite_token uuid unique,
  invite_expires_at timestamptz,
  invite_sent_at timestamptz,
  unique (category_id, email)
);

alter table public.box_office_orders add column waitlist_id uuid references public.box_office_waitlist(id);

create table public.box_office_audit (
  id bigint generated always as identity primary key,
  event_id uuid not null references public.box_office_events(id),
  actor text not null,
  action text not null,
  target_id uuid,
  created_at timestamptz not null default now()
);

create table public.box_office_request_limits (
  scope text not null,
  fingerprint text not null,
  bucket timestamptz not null,
  attempts integer not null,
  primary key (scope, fingerprint, bucket)
);
alter table public.box_office_request_limits enable row level security;
revoke all on public.box_office_request_limits from anon, authenticated;
grant select, insert, update, delete on public.box_office_request_limits to service_role;

create function public.box_office_rate_limit(p_scope text, p_fingerprint text)
returns boolean
language plpgsql set search_path = '' as $$
declare
  current_bucket timestamptz := date_bin(interval '10 minutes', now(), timestamptz '2000-01-01 00:00:00+00');
  hit_count integer;
begin
  if p_scope not in ('waitlist', 'reserve') or p_fingerprint !~ '^[0-9a-f]{64}$' then return false; end if;
  delete from public.box_office_request_limits where bucket < current_bucket - interval '10 minutes';
  insert into public.box_office_request_limits (scope, fingerprint, bucket, attempts)
    values (p_scope, p_fingerprint, current_bucket, 1)
    on conflict (scope, fingerprint, bucket) do update
      set attempts = least(9, public.box_office_request_limits.attempts + 1)
    returning attempts into hit_count;
  return hit_count <= 8;
end;
$$;
revoke execute on function public.box_office_rate_limit(text, text) from public, anon, authenticated;
grant execute on function public.box_office_rate_limit(text, text) to service_role;

alter table public.box_office_events enable row level security;
alter table public.box_office_categories enable row level security;
alter table public.box_office_releases enable row level security;
alter table public.box_office_promotions enable row level security;
alter table public.box_office_orders enable row level security;
alter table public.box_office_tickets enable row level security;
alter table public.box_office_waitlist enable row level security;
alter table public.box_office_audit enable row level security;

revoke all on public.box_office_events, public.box_office_categories, public.box_office_releases,
  public.box_office_promotions, public.box_office_orders, public.box_office_tickets, public.box_office_waitlist, public.box_office_audit
  from anon, authenticated;

-- Use completed purchases to advance a release. Active holds reduce the number
-- available at the current price, but cannot trigger a price increase.
create function public.box_office_offers(p_event uuid)
returns table (
  category_id uuid, category_slug text, category_label text, benefits text[],
  release_id uuid, release_label text, unit_cents integer, available integer, status text
)
language sql stable set search_path = '' as $$
  with event as (
    select * from public.box_office_events where id = p_event
  ), venue as (
    select coalesce(sum(o.quantity), 0)::integer as used
    from public.box_office_orders o
    join public.box_office_categories c on c.id = o.category_id and c.event_id = p_event
    where o.state in ('paid', 'processing') or (o.state = 'held' and o.expires_at > now())
  )
  select c.id, c.slug, c.label, c.benefits, r.id, r.label, r.price_cents,
    case when r.id is null or e.capacity is null then 0
      else greatest(0, least(r.inventory - r.committed - r.reserved, e.capacity - v.used))::integer end,
    case
      when not e.sales_enabled or e.starts_at <= now() then 'closed'
      when e.sales_start_at > now() then 'scheduled'
      when r.id is null or e.capacity <= v.used and not exists (
        select 1 from public.box_office_orders o
        join public.box_office_categories other on other.id = o.category_id
        where other.event_id = e.id and
          (o.state = 'processing' or (o.state = 'held' and o.expires_at > now()))
      ) then 'sold_out'
      when r.opens_at > now() then 'scheduled'
      when least(r.inventory - r.committed - r.reserved, e.capacity - v.used) <= 0 then 'reserved'
      else 'available'
    end
  from event e
  cross join venue v
  join public.box_office_categories c on c.event_id = e.id
  left join lateral (
    select phase.*, counts.committed, counts.reserved
    from public.box_office_releases phase
    cross join lateral (
      select
        coalesce(sum(o.quantity) filter (where o.state = 'paid' or
          (o.state = 'refunded' and exists (
            select 1 from public.box_office_releases later
            where later.category_id = phase.category_id and later.position > phase.position
          ))), 0)::integer as committed,
        coalesce(sum(o.quantity) filter (where o.state = 'processing' or
          (o.state = 'held' and o.expires_at > now())), 0)::integer as reserved
      from public.box_office_orders o where o.release_id = phase.id
    ) counts
    where phase.category_id = c.id and (phase.closes_at is null or phase.closes_at > now())
      and phase.inventory > counts.committed
    order by phase.position
    limit 1
  ) r on true
  order by c.slug;
$$;

create function public.box_office_reserve(
  p_event uuid, p_category uuid, p_release uuid, p_attendees text[], p_guest jsonb
) returns public.box_office_orders
language plpgsql set search_path = '' as $$
declare
  e public.box_office_events;
  offer record;
  reservation public.box_office_orders;
  promotion public.box_office_promotions;
  unit_price integer;
  invite uuid;
begin
  select * into strict e from public.box_office_events where id = p_event for update;
  select * into offer from public.box_office_offers(e.id) where category_id = p_category;
  if not found or offer.status <> 'available' or offer.release_id is distinct from p_release
    or cardinality(p_attendees) not between 1 and least(e.max_per_order, offer.available) then
    raise exception 'Offer is no longer available' using errcode = 'P0001';
  end if;
  if p_guest->>'accepted_terms' is distinct from e.checkout_terms then
    raise exception 'Ticketing terms changed' using errcode = 'P0001';
  end if;

  if nullif(p_guest->>'invite', '') is not null then
    select id into invite from public.box_office_waitlist
      where category_id = p_category and invite_token::text = p_guest->>'invite'
        and email = lower(p_guest->>'email') and invite_expires_at > now()
        and cardinality(p_attendees) <= quantity - coalesce((
          select sum(o.quantity) from public.box_office_orders o where o.waitlist_id = box_office_waitlist.id
            and (o.state in ('paid', 'processing') or (o.state = 'held' and o.expires_at > now()))
        ), 0);
    if not found then raise exception 'Waitlist opportunity expired' using errcode = 'P0001'; end if;
  end if;

  unit_price := offer.unit_cents;
  if nullif(p_guest->>'promotion', '') is not null then
    select * into promotion from public.box_office_promotions
      where event_id = e.id and code = upper(p_guest->>'promotion') and expires_at > now();
    if not found or unit_price - promotion.discount_cents < 100
      or (select count(*) from public.box_office_orders o
        where o.promotion_id = promotion.id and (o.state in ('paid', 'processing', 'refunded')
          or (o.state = 'held' and o.expires_at > now()))) >= promotion.order_limit then
      raise exception 'Promotion is unavailable' using errcode = 'P0001';
    end if;
    unit_price := unit_price - promotion.discount_cents;
  end if;

  insert into public.box_office_orders (
    category_id, release_id, promotion_id, waitlist_id, attendees, first_name, last_name, email, phone, unit_cents,
    tax_cents, customer_fee_cents, expires_at, marketing_consent, terms_accepted_at, accepted_terms, city, region, postal_code,
    referral, campaign
  ) values (
    p_category, p_release, promotion.id, invite, p_attendees, p_guest->>'first_name', p_guest->>'last_name',
    lower(p_guest->>'email'), p_guest->>'phone', unit_price,
    round(unit_price::numeric * cardinality(p_attendees) * e.tax_basis_points / 10000)::integer,
    e.customer_fee_per_ticket_cents * cardinality(p_attendees),
    now() + make_interval(mins => e.reservation_minutes),
    coalesce((p_guest->>'marketing_consent')::boolean, false), now(), e.checkout_terms,
    p_guest->>'city', p_guest->>'region', p_guest->>'postal_code', p_guest->>'referral',
    coalesce(p_guest->'campaign', '{}')
  ) returning * into reservation;
  return reservation;
end;
$$;

create function public.box_office_start_payment(p_token uuid)
returns public.box_office_orders
language plpgsql set search_path = '' as $$
declare
  reservation public.box_office_orders;
  e public.box_office_events;
begin
  select o.* into strict reservation from public.box_office_orders o where o.access_token = p_token;
  select ev.* into strict e from public.box_office_events ev
    join public.box_office_categories c on c.event_id = ev.id
    where c.id = reservation.category_id for update of ev;
  update public.box_office_orders set state = 'processing'
    where id = reservation.id and state = 'held' and expires_at > now()
      and e.sales_enabled and e.starts_at > now()
    returning * into reservation;
  if not found then raise exception 'Reservation cannot be charged' using errcode = 'P0001'; end if;
  return reservation;
end;
$$;

-- Only call after authenticating the provider event and checking its account and location.
create function public.box_office_settle(
  p_order uuid, p_payment text, p_status text, p_total integer, p_currency text
) returns boolean
language plpgsql set search_path = '' as $$
declare
  reservation public.box_office_orders;
begin
  perform 1 from public.box_office_events e
    join public.box_office_categories c on c.event_id = e.id
    join public.box_office_orders o on o.category_id = c.id
    where o.id = p_order for update of e;
  select * into strict reservation from public.box_office_orders where id = p_order for update;
  if p_payment is null or p_payment = '' or p_currency is distinct from reservation.currency
    or p_total is distinct from reservation.unit_cents * reservation.quantity + reservation.tax_cents + reservation.customer_fee_cents
    or (reservation.provider_payment_id is not null and reservation.provider_payment_id <> p_payment) then
    raise exception 'Payment does not match reservation' using errcode = 'P0001';
  end if;
  if reservation.state <> 'processing' then return false; end if;

  if p_status = 'COMPLETED' then
    update public.box_office_orders set state = 'paid', paid_at = now(), provider_payment_id = p_payment,
      confirmation = 'TC-' || upper(replace(id::text, '-', ''))
      where id = p_order;
    insert into public.box_office_tickets (order_id, position, attendee)
      select p_order, position, attendee from unnest(reservation.attendees) with ordinality a(attendee, position);
  elsif p_status in ('FAILED', 'CANCELED') then
    update public.box_office_orders set state = 'failed', provider_payment_id = p_payment where id = p_order;
  else
    return false;
  end if;
  return true;
end;
$$;

create function public.box_office_join_waitlist(p_event uuid, p_category uuid, p_name text, p_email text, p_quantity integer)
returns void
language plpgsql set search_path = '' as $$
declare
  e public.box_office_events;
begin
  select * into strict e from public.box_office_events where id = p_event for update;
  if p_quantity not between 1 and e.max_per_order or not exists (
    select 1 from public.box_office_offers(e.id) where category_id = p_category and status = 'sold_out'
  ) then raise exception 'Waitlist is unavailable' using errcode = 'P0001'; end if;
  insert into public.box_office_waitlist (category_id, name, email, quantity)
    values (p_category, p_name, lower(p_email), p_quantity)
    on conflict (category_id, email) do nothing;
end;
$$;

create function public.box_office_check_in(p_event uuid, p_token uuid, p_actor text)
returns table (result text, attendee_name text, admission text, check_in_time timestamptz)
language plpgsql set search_path = '' as $$
declare
  ticket public.box_office_tickets;
  reservation public.box_office_orders;
  category public.box_office_categories;
begin
  select o.* into reservation from public.box_office_orders o
    join public.box_office_tickets t on t.order_id = o.id and t.qr_token = p_token
    join public.box_office_categories c on c.id = o.category_id and c.event_id = p_event
    for update of o;
  if not found then
    return query select 'invalid'::text, null::text, null::text, null::timestamptz;
    return;
  end if;

  select * into strict ticket from public.box_office_tickets where qr_token = p_token for update;
  select * into strict category from public.box_office_categories where id = reservation.category_id;
  if reservation.state <> 'paid' then
    return query select reservation.state, ticket.attendee, category.label, ticket.checked_in_at;
  elsif ticket.checked_in_at is not null then
    return query select 'duplicate'::text, ticket.attendee, category.label, ticket.checked_in_at;
  else
    update public.box_office_tickets set checked_in_at = now(), checked_in_by = p_actor
      where id = ticket.id returning * into ticket;
    insert into public.box_office_audit (event_id, actor, action, target_id)
      values (p_event, p_actor, 'check_in', ticket.id);
    return query select 'checked_in'::text, ticket.attendee, category.label, ticket.checked_in_at;
  end if;
end;
$$;

create function public.box_office_attendance(p_event uuid)
returns table (category text, admissions bigint)
language sql stable set search_path = '' as $$
  select c.label, count(t.id) filter (where t.checked_in_at is not null)
    from public.box_office_categories c
    left join public.box_office_orders o on o.category_id = c.id and o.state = 'paid'
    left join public.box_office_tickets t on t.order_id = o.id
    where c.event_id = p_event
    group by c.id, c.label order by c.label;
$$;

create function public.box_office_allocate(
  p_event uuid, p_category uuid, p_kind text, p_name text, p_email text, p_attendees text[], p_actor text
) returns uuid
language plpgsql set search_path = '' as $$
declare
  e public.box_office_events;
  used integer;
  allocation uuid;
begin
  select * into strict e from public.box_office_events where id = p_event for update;
  if p_kind not in ('complimentary', 'sponsor') or cardinality(p_attendees) not between 1 and 20
     or not exists (select 1 from public.box_office_categories where id = p_category and event_id = e.id) then
    raise exception 'Invalid allocation' using errcode = 'P0001';
  end if;
  select coalesce(sum(o.quantity), 0) into used
    from public.box_office_orders o join public.box_office_categories c on c.id = o.category_id
    where c.event_id = e.id and (o.state in ('paid', 'processing') or (o.state = 'held' and o.expires_at > now()));
  if e.capacity is null or used + cardinality(p_attendees) > e.capacity then
    raise exception 'Venue capacity unavailable' using errcode = 'P0001';
  end if;
  insert into public.box_office_orders
    (category_id, kind, state, first_name, last_name, email, phone, attendees, unit_cents, paid_at, confirmation)
    values (p_category, p_kind, 'paid', p_name, '', lower(p_email), '', p_attendees, 0, now(),
      'TC-' || upper(replace(gen_random_uuid()::text, '-', '')))
    returning id into allocation;
  insert into public.box_office_tickets (order_id, position, attendee)
    select allocation, position, attendee from unnest(p_attendees) with ordinality a(attendee, position);
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (p_event, p_actor, p_kind || '_allocation', allocation);
  return allocation;
end;
$$;

create function public.box_office_reassign(p_event uuid, p_ticket uuid, p_name text, p_actor text)
returns boolean
language plpgsql set search_path = '' as $$
declare
  ticket_order uuid;
begin
  select o.id into ticket_order from public.box_office_orders o
    join public.box_office_tickets t on t.order_id = o.id and t.id = p_ticket
    join public.box_office_categories c on c.id = o.category_id and c.event_id = p_event
    where o.state = 'paid' for update of o;
  if not found then return false; end if;
  update public.box_office_tickets set attendee = p_name, qr_token = gen_random_uuid()
    where id = p_ticket and checked_in_at is null;
  if not found then return false; end if;
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (p_event, p_actor, 'reassign_ticket', p_ticket);
  return true;
end;
$$;

create function public.box_office_record_refund(p_payment text, p_refund text, p_amount integer, p_currency text)
returns boolean
language plpgsql set search_path = '' as $$
declare
  reservation public.box_office_orders;
  category public.box_office_categories;
  changed boolean;
begin
  perform 1 from public.box_office_events e
    join public.box_office_categories c on c.event_id = e.id
    join public.box_office_orders o on o.category_id = c.id
    where o.provider_payment_id = p_payment for update of e;
  select * into reservation from public.box_office_orders where provider_payment_id = p_payment for update;
  if not found then return false; end if;
  if p_refund is null or p_refund = '' or p_currency is distinct from reservation.currency
    or p_amount is distinct from reservation.unit_cents * reservation.quantity + reservation.tax_cents + reservation.customer_fee_cents then
    raise exception 'Refund does not match full order total' using errcode = 'P0001';
  end if;
  if reservation.state <> 'paid' then return false; end if;
  update public.box_office_orders set state = 'refunded', provider_refund_id = p_refund
    where id = reservation.id returning true into changed;
  select * into strict category from public.box_office_categories where id = reservation.category_id;
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (category.event_id, 'square-webhook', 'refund_completed', reservation.id);
  return changed;
end;
$$;

create function public.box_office_set_sales(p_event uuid, p_enabled boolean, p_actor text)
returns boolean
language plpgsql set search_path = '' as $$
begin
  update public.box_office_events set sales_enabled = p_enabled where id = p_event;
  if not found then return false; end if;
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (p_event, p_actor, case when p_enabled then 'resume_sales' else 'pause_sales' end, p_event);
  return true;
end;
$$;

create function public.box_office_event_schedule(p_event uuid, p_start timestamptz, p_capacity integer, p_actor text)
returns boolean
language plpgsql set search_path = '' as $$
declare
  e public.box_office_events;
  used integer;
begin
  select * into strict e from public.box_office_events where id = p_event for update;
  if p_start >= e.starts_at or p_capacity is null or p_capacity <= 0 then return false; end if;
  select coalesce(sum(o.quantity), 0) into used from public.box_office_orders o
    join public.box_office_categories c on c.id = o.category_id
    where c.event_id = p_event and (o.state in ('paid', 'processing') or (o.state = 'held' and o.expires_at > now()));
  if p_capacity < used then return false; end if;
  update public.box_office_events set sales_start_at = p_start, capacity = p_capacity where id = p_event;
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (p_event, p_actor, 'event_schedule_updated', p_event);
  return true;
end;
$$;

create function public.box_office_promotion(
  p_event uuid, p_code text, p_discount integer, p_limit integer, p_expiry timestamptz, p_actor text
) returns uuid
language plpgsql set search_path = '' as $$
declare
  promotion uuid;
begin
  if p_expiry <= now() then raise exception 'Promotion expiry must be in the future' using errcode = 'P0001'; end if;
  insert into public.box_office_promotions (event_id, code, discount_cents, order_limit, expires_at)
    values (p_event, upper(p_code), p_discount, p_limit, p_expiry) returning id into promotion;
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (p_event, p_actor, 'promotion_created', promotion);
  return promotion;
end;
$$;

create function public.box_office_schedule(
  p_event uuid, p_release uuid, p_open timestamptz, p_close timestamptz, p_actor text
) returns boolean
language plpgsql set search_path = '' as $$
declare
  category uuid;
  phase integer;
begin
  perform 1 from public.box_office_events where id = p_event for update;
  select r.category_id, r.position into category, phase
    from public.box_office_releases r join public.box_office_categories c on c.id = r.category_id
    where r.id = p_release and c.event_id = p_event and (r.closes_at is null or r.closes_at > now());
  if not found or (p_open is not null and p_open <= now()) or (p_close is not null and p_close <= now())
    or exists (
      select 1 from public.box_office_releases r join public.box_office_orders o on o.release_id = r.id
      where r.category_id = category and r.position >= phase
    ) then return false; end if;
  update public.box_office_releases set opens_at = p_open, closes_at = p_close where id = p_release;
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (p_event, p_actor, 'release_scheduled', p_release);
  return true;
end;
$$;

-- An approved increase applies to the final release, so earlier prices cannot reopen.
-- Invitations are limited to requests the added batch could accommodate in queue order.
create function public.box_office_open_waitlist_batch(p_event uuid, p_category uuid, p_add integer, p_actor text)
returns integer
language plpgsql set search_path = '' as $$
declare
  e public.box_office_events;
  queued public.box_office_waitlist;
  remaining integer;
  invitations integer := 0;
begin
  select * into strict e from public.box_office_events where id = p_event for update;
  if p_add not between 1 and 200 or e.capacity is null or p_add > e.capacity - (
    select coalesce(sum(r.inventory), 0) from public.box_office_releases r
      join public.box_office_categories c on c.id = r.category_id where c.event_id = e.id
  ) or not exists (
    select 1 from public.box_office_offers(p_event)
      where category_id = p_category and status = 'sold_out' and release_id is null
  ) then raise exception 'No approved capacity for this adjustment' using errcode = 'P0001'; end if;
  update public.box_office_releases set inventory = inventory + p_add, closes_at = null
    where id = (select id from public.box_office_releases where category_id = p_category order by position desc limit 1);
  remaining := p_add;
  for queued in select w.* from public.box_office_waitlist w
    where w.category_id = p_category and (invite_expires_at is null or invite_expires_at <= now())
      and not exists (select 1 from public.box_office_orders o where o.waitlist_id = w.id and o.state = 'paid')
    order by w.created_at, w.id
  loop
    if queued.quantity <= remaining then
      update public.box_office_waitlist set invite_token = gen_random_uuid(),
        invite_expires_at = now() + interval '24 hours', invite_sent_at = null where id = queued.id;
      invitations := invitations + 1;
      remaining := remaining - queued.quantity;
    end if;
    exit when remaining = 0;
  end loop;
  insert into public.box_office_audit (event_id, actor, action, target_id)
    values (p_event, p_actor, 'waitlist_inventory_added', p_category);
  return invitations;
end;
$$;

revoke execute on function public.box_office_offers(uuid),
  public.box_office_check_in(uuid, uuid, text),
  public.box_office_attendance(uuid),
  public.box_office_allocate(uuid, uuid, text, text, text, text[], text),
  public.box_office_reassign(uuid, uuid, text, text),
  public.box_office_record_refund(text, text, integer, text),
  public.box_office_set_sales(uuid, boolean, text),
  public.box_office_event_schedule(uuid, timestamptz, integer, text),
  public.box_office_promotion(uuid, text, integer, integer, timestamptz, text),
  public.box_office_schedule(uuid, uuid, timestamptz, timestamptz, text),
  public.box_office_open_waitlist_batch(uuid, uuid, integer, text),
  public.box_office_reserve(uuid, uuid, uuid, text[], jsonb),
  public.box_office_start_payment(uuid),
  public.box_office_settle(uuid, text, text, integer, text),
  public.box_office_join_waitlist(uuid, uuid, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.box_office_offers(uuid),
  public.box_office_check_in(uuid, uuid, text),
  public.box_office_attendance(uuid),
  public.box_office_allocate(uuid, uuid, text, text, text, text[], text),
  public.box_office_reassign(uuid, uuid, text, text),
  public.box_office_record_refund(text, text, integer, text),
  public.box_office_set_sales(uuid, boolean, text),
  public.box_office_event_schedule(uuid, timestamptz, integer, text),
  public.box_office_promotion(uuid, text, integer, integer, timestamptz, text),
  public.box_office_schedule(uuid, uuid, timestamptz, timestamptz, text),
  public.box_office_open_waitlist_batch(uuid, uuid, integer, text),
  public.box_office_reserve(uuid, uuid, uuid, text[], jsonb),
  public.box_office_start_payment(uuid),
  public.box_office_settle(uuid, text, text, integer, text),
  public.box_office_join_waitlist(uuid, uuid, text, text, integer)
  to service_role;
grant select, insert, update on public.box_office_events, public.box_office_categories,
  public.box_office_releases, public.box_office_promotions, public.box_office_orders, public.box_office_tickets,
  public.box_office_waitlist, public.box_office_audit to service_role;

with event as (
  insert into public.box_office_events (slug, title, subtitle, venue, starts_at)
    values ('reverie-and-ember', 'Reverie & Ember', 'A Timeless Consortium Experience',
      'Beaumont Botanical Gardens · Beaumont, Texas', '2027-03-20 00:00:00 America/Chicago')
    returning id
), categories as (
  insert into public.box_office_categories (event_id, slug, label)
    select event.id, category.slug, category.label from event cross join
      (values ('general', 'General Admission'), ('vip', 'VIP Admission')) category(slug, label)
    returning id, slug
)
insert into public.box_office_releases (category_id, position, label, price_cents, inventory)
select c.id, seed.position, seed.label, seed.price_cents, seed.inventory
from categories c join (values
  ('general', 1, 'Early Bird', 4000, 25), ('general', 2, 'Regular Release', 5000, 100),
  ('general', 3, 'Final Release', 6500, 25), ('vip', 1, 'Early Bird', 8500, 10),
  ('vip', 2, 'Regular Release', 10000, 30), ('vip', 3, 'Final Release', 12500, 10)
) seed(slug, position, label, price_cents, inventory) on seed.slug = c.slug;

commit;
