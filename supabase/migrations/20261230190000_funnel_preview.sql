-- Temporary owner funnel preview. Public launch stays January 1, 2027.
-- Preview lets the purchase pages create holds before owner approval.
-- Turning funnel_preview off restores the launch and approval gates.

alter table public.ticketing_settings
  add column if not exists funnel_preview boolean not null default false;

create or replace function public.ticketing_reserve(p_env text, p_input jsonb) returns jsonb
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

  if s.paused then return public.ticketing_error('closed'); end if;
  if not s.funnel_preview and (s.approved_at is null or now() < s.launch_at or now() >= s.sales_close_at) then
    return public.ticketing_error('closed');
  end if;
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

create or replace function public.ticketing_begin_payment(p_env text, p_token text, p_source text) returns jsonb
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
  if s.paused or (s.approved_at is null and not s.funnel_preview) then return public.ticketing_error('closed'); end if;
  update public.ticketing_orders set status = 'processing', processing_at = now(), payment_source = p_source
    where id = o.id;
  return jsonb_build_object('ok', true, 'order', public.ticketing_order_json(o.id, true));
end;
$$;

update public.ticketing_settings
set funnel_preview = true, updated_at = now()
where environment = 'production'
  and launch_at = '2027-01-01 00:00:00 America/Chicago'
  and approved_at is null;
