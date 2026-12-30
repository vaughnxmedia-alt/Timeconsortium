-- Reverie & Ember event policies, proposed venue capacity, and tax-inclusive receipts.
-- Proposed values are saved for staff review. They stay unconfirmed until an administrator
-- explicitly confirms venue capacity, ticket policies, and tax treatment.

alter table public.ticketing_settings
  add column if not exists venue_name text not null default 'Beaumont Botanical Gardens',
  add column if not exists paid_ga_inventory integer not null default 150,
  add column if not exists paid_vip_inventory integer not null default 50,
  add column if not exists reserved_allocation integer not null default 50,
  add column if not exists capacity_confirmed boolean not null default false,
  add column if not exists policies_confirmed boolean not null default false,
  add column if not exists tax_confirmed boolean not null default false,
  add column if not exists tax_rate_bps integer not null default 825,
  add column if not exists tax_inclusive boolean not null default true,
  add column if not exists policy_version integer not null default 1,
  add column if not exists approved_policy_version integer;

alter table public.ticketing_orders
  add column if not exists tax_cents integer not null default 0,
  add column if not exists processing_fee_cents integer not null default 0;

do $$
declare item record;
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'ticketing_settings_paid_inventory'
      and conrelid = 'public.ticketing_settings'::regclass
  ) then
    alter table public.ticketing_settings
      add constraint ticketing_settings_paid_inventory
      check (paid_ga_inventory = 150 and paid_vip_inventory = 50 and reserved_allocation >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'ticketing_settings_tax_rate'
      and conrelid = 'public.ticketing_settings'::regclass
  ) then
    alter table public.ticketing_settings
      add constraint ticketing_settings_tax_rate
      check (tax_rate_bps between 0 and 2000);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'ticketing_orders_tax_cents'
      and conrelid = 'public.ticketing_orders'::regclass
  ) then
    alter table public.ticketing_orders
      add constraint ticketing_orders_tax_cents
      check (tax_cents >= 0 and tax_cents <= total_cents);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'ticketing_orders_processing_fee'
      and conrelid = 'public.ticketing_orders'::regclass
  ) then
    alter table public.ticketing_orders
      add constraint ticketing_orders_processing_fee
      check (processing_fee_cents >= 0);
  end if;
  for item in
    select conname from pg_constraint
    where conrelid = 'public.ticketing_settings'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%approved_at%'
  loop
    execute format('alter table public.ticketing_settings drop constraint %I', item.conname);
  end loop;
end $$;

-- Sandbox stays approved for rehearsal. Production confirmations stay false.
update public.ticketing_settings set
  capacity_confirmed = true,
  policies_confirmed = true,
  tax_confirmed = true,
  approved_policy_version = policy_version
where environment = 'sandbox' and approved_at is not null;

alter table public.ticketing_settings
  add constraint ticketing_settings_approval_ready
  check (
    approved_at is null
    or (
      venue_capacity is not null
      and checkout_terms <> ''
      and refund_policy <> ''
      and tax_treatment <> ''
      and capacity_confirmed
      and policies_confirmed
      and tax_confirmed
    )
  );

create or replace function public.ticketing_included_tax(p_total integer, p_rate_bps integer) returns integer
language sql immutable set search_path = '' as $$
  select case
    when coalesce(p_total, 0) <= 0 or coalesce(p_rate_bps, 0) <= 0 then 0
    else round(p_total::numeric * p_rate_bps / (10000 + p_rate_bps))::integer
  end;
$$;

create or replace function public.ticketing_confirm(p_env text, p_id uuid, p_payment jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare o public.ticketing_orders; r public.ticketing_releases; s public.ticketing_settings; sold integer; fee integer;
begin
  select * into strict s from public.ticketing_settings where environment = p_env for update;
  select * into o from public.ticketing_orders where environment = p_env and id = p_id for update;
  if not found then return public.ticketing_error('not_found'); end if;
  if coalesce(p_payment->>'id', '') = '' or p_payment->>'status' is distinct from 'COMPLETED' then
    return public.ticketing_error('not_completed');
  end if;
  fee := greatest(0, coalesce(nullif(p_payment->>'processing_fee_cents', '')::integer, 0));
  if o.paid_at is not null and o.square_payment_id = p_payment->>'id' then
    if fee > 0 then
      update public.ticketing_orders set processing_fee_cents = fee where id = o.id;
    end if;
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
    receipt_url = coalesce(p_payment->>'receipt_url', ''),
    tax_cents = case when s.tax_inclusive then public.ticketing_included_tax(o.total_cents, s.tax_rate_bps) else 0 end,
    processing_fee_cents = fee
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

create or replace function public.ticketing_update_settings(p_env text, p_input jsonb, p_actor text) returns jsonb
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
      policy_version = policy_version + 1,
      -- Saving records the draft. Confirmation stays with an explicit administrator approval.
      capacity_confirmed = case when p_env = 'production' then false else capacity_confirmed end,
      policies_confirmed = case when p_env = 'production' then false else policies_confirmed end,
      tax_confirmed = case when p_env = 'production' then false else tax_confirmed end,
      approved_at = case when p_env = 'production' then null else approved_at end,
      approved_by = case when p_env = 'production' then '' else approved_by end,
      approved_policy_version = case when p_env = 'production' then null else approved_policy_version end,
      updated_at = now()
      where environment = p_env;
  elsif action = 'approve' then
    if s.venue_capacity is null or s.checkout_terms = '' or s.refund_policy = '' or s.tax_treatment = '' then
      return public.ticketing_error('incomplete');
    end if;
    if coalesce(p_input->>'confirm_capacity', '') <> 'true'
      or coalesce(p_input->>'confirm_policies', '') <> 'true'
      or coalesce(p_input->>'confirm_tax', '') <> 'true' then
      return public.ticketing_error('unconfirmed');
    end if;
    if p_env = 'production' and s.email_verified_at is null then return public.ticketing_error('email_unverified'); end if;
    update public.ticketing_settings set
      approved_at = now(),
      approved_by = p_actor,
      approved_policy_version = policy_version,
      capacity_confirmed = true,
      policies_confirmed = true,
      tax_confirmed = true,
      paused = false
      where environment = p_env;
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

update public.ticketing_settings set
  venue_name = 'Beaumont Botanical Gardens',
  paid_ga_inventory = 150,
  paid_vip_inventory = 50,
  reserved_allocation = 50,
  tax_rate_bps = 825,
  tax_inclusive = true,
  policy_version = 1,
  capacity_confirmed = true,
  policies_confirmed = true,
  tax_confirmed = true,
  approved_policy_version = 1
where environment = 'sandbox';

update public.ticketing_settings set
  venue_name = 'Beaumont Botanical Gardens',
  venue_capacity = 250,
  paid_ga_inventory = 150,
  paid_vip_inventory = 50,
  reserved_allocation = 50,
  checkout_terms = $terms$Each ticket admits one guest to Reverie & Ember on March 20, 2027, at Beaumont Botanical Gardens.
A valid digital ticket or QR code is required for admission.
Admission benefits are determined by the purchased ticket category.
Tickets may not be duplicated or resold without authorization.
Programming, participating Makers, designers and scheduled experiences are subject to change.
Guests are expected to conduct themselves respectfully.
Photography and videography may take place during the event.
Guests must acknowledge and accept the ticket terms and refund policy before completing their purchase.$terms$,
  refund_policy = $refund$All ticket purchases are final and non-refundable for personal scheduling conflicts, non-attendance or changes of mind, except where required by applicable law.

Ticket transfers may be requested through Timeless Consortium and are subject to approval.

If the organizers cancel Reverie & Ember, guests will receive a full refund of their ticket purchase.

If the event is rescheduled, existing tickets will remain valid for the new date, and guests will be notified of available refund options.

For assistance, contact office@timelessconsortium.com.$refund$,
  tax_treatment = $tax$Proposed sales tax rate: 8.25%. Pricing model: tax-inclusive. All advertised ticket prices remain unchanged. No additional sales tax or processing fees are added to the advertised customer-facing price. Square processing fees are absorbed by the organizer. Receipts must clearly indicate that applicable sales tax is included. Gross ticket revenue, included sales tax, processing fees, refunds, and net revenue are tracked separately.$tax$,
  tax_rate_bps = 825,
  tax_inclusive = true,
  policy_version = 1,
  capacity_confirmed = false,
  policies_confirmed = false,
  tax_confirmed = false,
  approved_at = null,
  approved_by = '',
  approved_policy_version = null,
  updated_at = now()
where environment = 'production'
  and launch_at = '2027-01-01 00:00:00 America/Chicago';

revoke all on function public.ticketing_included_tax(integer, integer) from public, anon, authenticated;
grant execute on function public.ticketing_included_tax(integer, integer) to service_role;
