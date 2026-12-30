-- Pseudonymous first-party measurement. No IP, full URL, user agent, form
-- submissions, or customer/transaction identifiers enter these tables.
create table public.tc_visitor_sessions (
  id uuid primary key default gen_random_uuid(),
  visitor_id uuid,
  lane text not null check (lane in ('local', 'preview')),
  started_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  landing text not null check (length(landing) <= 100),
  channel text not null check (length(channel) <= 40),
  referrer text not null check (length(referrer) <= 150),
  utm_source text not null check (length(utm_source) <= 60),
  utm_medium text not null check (length(utm_medium) <= 60),
  utm_campaign text not null check (length(utm_campaign) <= 60),
  country text not null check (country = '' or country ~ '^[A-Z]{2}$'),
  region text not null check (region = '' or region ~ '^[A-Z0-9]{1,3}$'),
  views integer not null default 0 check (views between 0 and 120),
  unique (lane, id)
);
create index tc_visitor_sessions_retention_idx on public.tc_visitor_sessions (started_at, id);

create table public.tc_visitor_pages (
  lane text not null,
  id uuid not null,
  session_id uuid not null,
  started_at timestamptz not null default now(),
  path text not null check (length(path) <= 100),
  event_id text check (length(event_id) <= 60),
  active_seconds integer not null default 0 check (active_seconds between 0 and 1800),
  primary key (lane, id),
  foreign key (lane, session_id) references public.tc_visitor_sessions (lane, id) on delete cascade
);
create index tc_visitor_pages_session_idx on public.tc_visitor_pages (lane, session_id);
create index tc_visitor_pages_time_idx on public.tc_visitor_pages (lane, started_at);
create index tc_visitor_pages_event_time_idx on public.tc_visitor_pages (lane, event_id, started_at);

alter table public.tc_visitor_sessions enable row level security;
alter table public.tc_visitor_pages enable row level security;
revoke all on public.tc_visitor_sessions, public.tc_visitor_pages from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.tc_visitor_sessions to service_role;
grant select, insert, update on public.tc_visitor_pages to service_role;

create function public.tc_visitor_start(
  p_lane text, p_session uuid, p_page uuid, p_path text, p_event text, p_channel text, p_referrer text,
  p_source text, p_medium text, p_campaign text, p_country text, p_region text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare session_key uuid;
declare existing uuid;
begin
  if p_session is not null then
    select id into session_key from public.tc_visitor_sessions
    where lane = p_lane and id = p_session and seen_at > now() - interval '30 minutes'
      and started_at > now() - interval '2 hours' for update;
  end if;
  select session_id into existing from public.tc_visitor_pages where lane = p_lane and id = p_page;
  if existing is not null then
    return case when existing = session_key then existing else null end;
  end if;
  if session_key is null then
    insert into public.tc_visitor_sessions (lane, landing, channel, referrer, utm_source, utm_medium, utm_campaign, country, region)
    values (p_lane, p_path, p_channel, p_referrer, p_source, p_medium, p_campaign, p_country, p_region)
    returning id into session_key;
  elsif (select views from public.tc_visitor_sessions where id = session_key) >= 120 then
    return null;
  end if;
  insert into public.tc_visitor_pages (lane, id, session_id, path, event_id)
  values (p_lane, p_page, session_key, p_path, p_event);
  update public.tc_visitor_sessions set seen_at = greatest(seen_at, now()), views = views + 1 where id = session_key;
  return session_key;
end;
$$;

create function public.tc_visitor_active(p_lane text, p_session uuid, p_page uuid, p_seconds integer)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.tc_visitor_sessions
  where lane = p_lane and id = p_session and seen_at > now() - interval '30 minutes'
    and started_at > now() - interval '2 hours' for update;
  if not found then return false; end if;
  update public.tc_visitor_pages
  set active_seconds = greatest(active_seconds, least(p_seconds, 1800,
    floor(extract(epoch from (now() - started_at)))::integer + 1))
  where lane = p_lane and id = p_page and session_id = p_session;
  if not found then return false; end if;
  update public.tc_visitor_sessions set seen_at = greatest(seen_at, now()) where id = p_session;
  return true;
end;
$$;

create function public.tc_visitor_report(p_lane text, p_event text, p_from date, p_to date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with raw as materialized (
    select p.session_id, coalesce(s.visitor_id, s.id) as cohort_key, p.path, p.active_seconds,
      (p.started_at at time zone 'America/Chicago')::date as day,
      p.started_at, s.landing, s.channel, s.referrer, s.utm_source, s.utm_medium, s.utm_campaign, s.country, s.region
    from public.tc_visitor_pages p
    join public.tc_visitor_sessions s on (s.lane, s.id) = (p.lane, p.session_id)
    where p.lane = p_lane and (p_event is null or p.event_id = p_event)
      and s.started_at >= now() - interval '90 days'
      and p.started_at >= (p_from::timestamp at time zone 'America/Chicago')
      and p.started_at < ((p_to + 1)::timestamp at time zone 'America/Chicago')
  ), dimensions as (
    select d.dimension, d.label, count(*) as views, count(distinct r.session_id) as sessions,
      sum(r.active_seconds) as active_seconds
    from raw r cross join lateral (values
      ('day', r.day::text), ('page', r.path), ('landing', r.landing), ('channel', r.channel),
      ('referrer', nullif(r.referrer, '')), ('source', nullif(r.utm_source, '')), ('medium', nullif(r.utm_medium, '')),
      ('campaign', nullif(concat_ws(' / ', nullif(r.utm_source, ''), nullif(r.utm_medium, ''), nullif(r.utm_campaign, '')), ''))
    ) d(dimension, label)
    where d.label is not null
    group by d.dimension, d.label
  ), ranked as (
    select *, row_number() over (partition by dimension order by views desc, label) as rank from dimensions
  ), countries as (
    select country, count(*) as views, count(distinct session_id) as sessions, sum(active_seconds) as active_seconds
    from raw where country <> '' group by country having count(distinct cohort_key) >= 5
  ), region_buckets as (
    select country, region, count(*) as views, count(distinct session_id) as sessions, sum(active_seconds) as active_seconds,
      count(distinct cohort_key) as cohort_size
    from raw where country in (select country from countries) group by country, region
  ), geo as (
    select 'country' as dimension, country as label, views, sessions, active_seconds from countries
    union all
    select 'region', country || '-' || region, views, sessions, active_seconds from region_buckets r
    where region <> '' and not exists (
      select 1 from region_buckets sparse where sparse.country = r.country and sparse.cohort_size < 5
    )
  ), metrics as (
    select dimension, label, views, sessions, active_seconds from ranked where dimension = 'day' or rank <= 50
    union all select * from geo
  )
  select jsonb_build_object(
    'views', count(*), 'sessions', count(distinct session_id),
    'active_seconds', coalesce(sum(active_seconds), 0),
    'ticket_sessions', count(distinct session_id) filter (where path = '/tickets'),
    'first_observed', min(started_at), 'last_observed', max(started_at),
    'rows', coalesce((select jsonb_agg(to_jsonb(metrics) order by dimension, views desc, label) from metrics), '[]'::jsonb)
  ) from raw;
$$;

-- Authoritative, read-only counts from existing intake and ticketing records.
-- Launch signups and legacy operations belong to the built-in event in a
-- dedicated Preview database; they do not have a ticketing environment field.
create function public.tc_visitor_operations(p_from date, p_to date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with bounds as (
    select (p_from::timestamp at time zone 'America/Chicago') as lo,
      ((p_to + 1)::timestamp at time zone 'America/Chicago') as hi
  ), paid as (
    select o.* from public.ticketing_orders o cross join bounds b
    where environment = 'sandbox' and kind = 'paid' and paid_at >= b.lo and paid_at < b.hi
  ), signup_months as (
    select to_char(created_at at time zone 'America/Chicago', 'YYYY-MM') as month, count(*) as signups
    from public.ticket_list, bounds where created_at >= lo and created_at < hi group by 1
  )
  select jsonb_build_object(
    'launch_signups', (select count(*) from public.ticket_list, bounds where created_at >= lo and created_at < hi),
    'launch_by_month', coalesce((select jsonb_agg(to_jsonb(signup_months) order by month) from signup_months), '[]'::jsonb),
    'admission_waitlist', (select count(*) from public.ticketing_waitlist, bounds where environment = 'sandbox' and created_at >= lo and created_at < hi),
    'reservation_requests', (select count(*) from public.ticketing_orders, bounds where environment = 'sandbox' and kind = 'paid' and created_at >= lo and created_at < hi),
    'purchases', (select count(*) from paid),
    'paid_tickets', (select coalesce(sum(quantity), 0) from paid),
    'gross_cents', (select coalesce(sum(total_cents), 0) from paid),
    'recorded_tax_cents', (select coalesce(sum(tax_cents), 0) from paid),
    'recorded_fees_cents', (select coalesce(sum(processing_fee_cents), 0) from paid),
    'refunds_cents', (select coalesce(sum(amount_cents), 0) from public.ticketing_refunds, bounds
      where environment = 'sandbox' and status = 'COMPLETED' and updated_at >= lo and updated_at < hi),
    'vendors', (select count(*) from public.vendors, bounds where created_at >= lo and created_at < hi),
    'vendors_confirmed', (select count(*) from public.vendors, bounds where created_at >= lo and created_at < hi and status = 'confirmed'),
    'partners', (select count(*) from public.sponsors, bounds where coalesce(event_slug, '') in ('', 'reverie-and-ember') and created_at >= lo and created_at < hi),
    'partners_confirmed', (select count(*) from public.sponsors, bounds where coalesce(event_slug, '') in ('', 'reverie-and-ember') and created_at >= lo and created_at < hi and status = 'confirmed'),
    'legacy_manual_tickets', (select coalesce(sum(quantity), 0) from public.ticket_orders, bounds where payment_status = 'paid' and source = 'manual' and created_at >= lo and created_at < hi),
    'legacy_manual_cents', (select coalesce(sum(amount_cents), 0) from public.ticket_orders, bounds where payment_status = 'paid' and source = 'manual' and created_at >= lo and created_at < hi),
    'legacy_square_tickets', (select coalesce(sum(quantity), 0) from public.ticket_orders, bounds where payment_status = 'paid' and source = 'square' and created_at >= lo and created_at < hi),
    'legacy_square_cents', (select coalesce(sum(amount_cents), 0) from public.ticket_orders, bounds where payment_status = 'paid' and source = 'square' and created_at >= lo and created_at < hi)
  );
$$;

-- Report queries hide expired sessions immediately; schedule this bounded
-- deletion separately to remove identifiers physically. Never backfill.
create function public.tc_visitor_prune() returns integer
language sql volatile security invoker set search_path = '' as $$
  with doomed as (
    select id from public.tc_visitor_sessions where started_at < now() - interval '90 days'
    order by started_at, id limit 10000 for update skip locked
  ), removed as (
    delete from public.tc_visitor_sessions where id in (select id from doomed) returning id
  )
  select count(*)::integer from removed;
$$;

revoke all on function
  public.tc_visitor_start(text, uuid, uuid, text, text, text, text, text, text, text, text, text),
  public.tc_visitor_active(text, uuid, uuid, integer),
  public.tc_visitor_report(text, text, date, date),
  public.tc_visitor_operations(date, date),
  public.tc_visitor_prune()
from public, anon, authenticated, service_role;
grant execute on function
  public.tc_visitor_start(text, uuid, uuid, text, text, text, text, text, text, text, text, text),
  public.tc_visitor_active(text, uuid, uuid, integer),
  public.tc_visitor_report(text, text, date, date),
  public.tc_visitor_operations(date, date),
  public.tc_visitor_prune()
to service_role;
