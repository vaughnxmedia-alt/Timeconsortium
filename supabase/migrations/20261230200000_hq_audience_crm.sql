-- Evidence-backed identity, separate from the operational ticketing ledger.
-- No inferred consent or identity backfill: the source ledgers remain intact.
create table public.hq_contacts (
  environment text not null check (environment in ('sandbox', 'production')),
  id uuid not null default gen_random_uuid(),
  display_name text not null default '',
  created_at timestamptz not null default now(),
  primary key (environment, id)
);

create table public.hq_contact_points (
  environment text not null,
  contact_id uuid not null,
  channel text not null check (channel in ('email', 'sms')),
  normalized_value text not null,
  verified_at timestamptz not null,
  verification_ref text not null check (btrim(verification_ref) <> ''),
  primary key (environment, channel, normalized_value),
  foreign key (environment, contact_id) references public.hq_contacts (environment, id),
  check (case channel when 'email' then normalized_value = lower(btrim(normalized_value))
      and length(normalized_value) <= 254
      and normalized_value ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'
    else normalized_value ~ '^\+[1-9][0-9]{6,14}$' end)
);
create index hq_contact_points_contact_idx on public.hq_contact_points (environment, contact_id);

create table public.hq_contact_source_links (
  environment text not null,
  event_slug text not null check (event_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and event_slug <> 'all'),
  source text not null check (source in ('online_order', 'legacy_order', 'admission_waitlist', 'launch_waitlist', 'ticket_pass')),
  source_id text not null check (btrim(source_id) <> ''),
  contact_id uuid not null,
  evidence_ref text not null check (btrim(evidence_ref) <> ''),
  linked_at timestamptz not null default now(),
  primary key (environment, event_slug, source, source_id),
  foreign key (environment, contact_id) references public.hq_contacts (environment, id)
);
create index hq_contact_source_links_contact_idx on public.hq_contact_source_links (environment, contact_id);

-- Append only. The latest explicit decision for a point/purpose/scope wins.
create table public.hq_marketing_permissions (
  environment text not null,
  channel text not null,
  normalized_value text not null,
  event_slug text not null check (event_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  purpose text not null check (purpose = 'promotional'),
  decision text not null check (decision in ('opt_in', 'opt_out')),
  evidence_ref text not null check (btrim(evidence_ref) <> ''),
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  id uuid not null default gen_random_uuid() primary key,
  foreign key (environment, channel, normalized_value)
    references public.hq_contact_points (environment, channel, normalized_value)
);
create index hq_marketing_permissions_latest_idx on public.hq_marketing_permissions
  (environment, channel, normalized_value, purpose, event_slug, occurred_at desc);
create unique index hq_marketing_permissions_evidence_idx on public.hq_marketing_permissions
  (environment, channel, normalized_value, purpose, event_slug, evidence_ref);

create table public.hq_audience_export_audit (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('sandbox', 'production')),
  event_slug text not null,
  actor_id text not null,
  row_count integer not null check (row_count between 0 and 5000),
  created_at timestamptz not null default now()
);

alter table public.hq_contacts enable row level security;
alter table public.hq_contact_points enable row level security;
alter table public.hq_contact_source_links enable row level security;
alter table public.hq_marketing_permissions enable row level security;
alter table public.hq_audience_export_audit enable row level security;

revoke all on public.hq_contacts, public.hq_contact_points, public.hq_contact_source_links,
  public.hq_marketing_permissions, public.hq_audience_export_audit
  from public, anon, authenticated, service_role;
grant select, insert on public.hq_contacts, public.hq_contact_points, public.hq_contact_source_links,
  public.hq_marketing_permissions to service_role;
grant insert on public.hq_audience_export_audit to service_role;
grant select on public.ticket_orders, public.ticket_list, public.staff_events to service_role;
grant select on public.hq_marketing_email_blocks to service_role;

-- A trusted verifier invokes this only after independent proof of control. It does
-- not infer that a checkout, guest, or waitlist record belongs to the contact.
create function public.hq_resolve_verified_contact(p_env text, p_channel text, p_value text,
  p_display_name text, p_verified_at timestamptz, p_evidence text) returns uuid
language plpgsql set search_path = '' as $$
declare normalized text := lower(btrim(p_value)); existing uuid;
begin
  if p_env not in ('production', 'sandbox') or p_channel not in ('email', 'sms')
    or p_verified_at is null or p_verified_at > now() or btrim(p_evidence) is null or btrim(p_evidence) = ''
    or normalized is null or normalized = '' then
    raise exception 'Contact verification evidence required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(':', 'hq-contact', p_env, p_channel, normalized), 0));
  select contact_id into existing from public.hq_contact_points
    where environment = p_env and channel = p_channel and normalized_value = normalized;
  if existing is not null then return existing; end if;
  insert into public.hq_contacts (environment, display_name) values (p_env, coalesce(btrim(p_display_name), ''))
    returning id into existing;
  insert into public.hq_contact_points (environment, contact_id, channel, normalized_value, verified_at, verification_ref)
    values (p_env, existing, p_channel, normalized, p_verified_at, p_evidence);
  return existing;
end;
$$;
revoke all on function public.hq_resolve_verified_contact(text, text, text, text, timestamptz, text)
  from public, anon, authenticated, service_role;
grant execute on function public.hq_resolve_verified_contact(text, text, text, text, timestamptz, text)
  to service_role;

-- A source record stays independent until there is an explicit evidence-backed link.
-- Passes have no independent holder name/email in the current engine; no buyer data
-- is copied into a holder identity. Verified pass links can identify a named guest.
create view public.hq_audience_memberships with (security_invoker = true) as
with records as (
  select o.environment, 'reverie-and-ember'::text as event_slug, 'online_order'::text as source,
    o.id::text as source_id, concat_ws(' ', nullif(o.first_name, ''), nullif(o.last_name, '')) as name,
    o.email, o.phone, o.created_at, o.reference as detail, o.quantity,
    o.kind = 'paid' and o.paid_at is not null as purchase, false as attended
  from public.ticketing_orders o
  where o.paid_at is not null
  union all
  select 'production', 'reverie-and-ember', 'legacy_order', o.id, o.guest_name, o.email, o.phone,
    o.created_at, o.order_reference, o.quantity, o.payment_status in ('paid', 'refunded'), false
  from public.ticket_orders o
  union all
  select w.environment, 'reverie-and-ember', 'admission_waitlist', w.id::text, w.name, w.email, '',
    w.created_at, w.category, w.quantity, false, false
  from public.ticketing_waitlist w
  union all
  select 'production', 'reverie-and-ember', 'launch_waitlist', w.id, '', w.email, '',
    w.created_at, '', null, false, false
  from public.ticket_list w
  union all
  select p.environment, 'reverie-and-ember', 'ticket_pass', p.id::text, '', '', '',
    coalesce(p.checked_in_at, o.paid_at, o.created_at), o.reference, 1, false, p.status = 'checked_in'
  from public.ticketing_passes p
  join public.ticketing_orders o on o.id = p.order_id and o.environment = p.environment
)
select r.*, l.contact_id
from records r
left join public.hq_contact_source_links l using (environment, event_slug, source, source_id)
where r.source <> 'ticket_pass' or l.contact_id is not null;

revoke all on public.hq_audience_memberships from public, anon, authenticated, service_role;
grant select on public.hq_audience_memberships to service_role;

create table public.hq_audience_segments (
  id text primary key,
  name text not null,
  description text not null
);
insert into public.hq_audience_segments values
  ('email-opt-ins', 'Verified email opt-ins', 'Verified addresses with explicit promotional email consent for this scope.'),
  ('ticket-buyers', 'Ticket buyers', 'Contacts linked to a confirmed purchase, including historical buyers.'),
  ('attended', 'Checked-in guests', 'Contacts with an independently linked pass that was checked in.'),
  ('waitlisted', 'Waitlist members', 'Contacts linked to a launch or admission-specific waitlist record.');
alter table public.hq_audience_segments enable row level security;
revoke all on public.hq_audience_segments from public, anon, authenticated, service_role;
grant select on public.hq_audience_segments to service_role;

create function public.hq_eligible_emails(p_env text, p_segment text, p_event text) returns jsonb
language sql stable set search_path = '' as $$
  with members as (
    select contact_id, bool_or(purchase) as purchased, bool_or(attended) as attended,
      bool_or(source in ('admission_waitlist', 'launch_waitlist')) as waitlisted
    from public.hq_audience_memberships
    where environment = p_env and contact_id is not null and (p_event = 'all' or event_slug = p_event)
    group by contact_id
  ), latest as (
    select distinct on (normalized_value, event_slug) normalized_value, event_slug, decision
    from public.hq_marketing_permissions
    where environment = p_env and channel = 'email' and purpose = 'promotional'
      and occurred_at <= now() and (p_event = 'all' or event_slug in ('all', p_event))
    order by normalized_value, event_slug, occurred_at desc,
      (decision = 'opt_out') desc, recorded_at desc, id desc
  )
  select coalesce(jsonb_agg(p.normalized_value order by p.normalized_value), '[]'::jsonb)
  from public.hq_contact_points p
  left join members m on m.contact_id = p.contact_id
  where p.environment = p_env and p.channel = 'email' and p.verified_at <= now()
    and (p_event in ('all', 'reverie-and-ember') or exists (select 1 from public.staff_events where slug = p_event))
    and case p_segment
      when 'email-opt-ins' then true
      when 'ticket-buyers' then coalesce(m.purchased, false)
      when 'attended' then coalesce(m.attended, false)
      when 'waitlisted' then coalesce(m.waitlisted, false)
      else false end
    and not exists (select 1 from latest d where d.normalized_value = p.normalized_value and d.decision = 'opt_out')
    and exists (select 1 from latest d where d.normalized_value = p.normalized_value and d.decision = 'opt_in'
      and ((d.event_slug = 'all' and (p_event = 'all' or m.contact_id is not null))
        or (p_event <> 'all' and d.event_slug = p_event)));
$$;

-- Compare only keyed addresses against Marketing's authoritative suppression ledger.
-- Do not return candidates if that ledger cannot be interpreted for this environment.
create function public.hq_audience_unsuppressed(p_env text, p_keys text[], p_key_configured boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  if not p_key_configured and exists (select 1 from public.hq_marketing_email_blocks where environment = p_env) then
    raise exception 'Audience suppression key unavailable';
  end if;
  return (
    select coalesce(jsonb_agg(k), '[]'::jsonb) from unnest(p_keys) k
    where not exists (select 1 from public.hq_marketing_email_blocks s
      where s.environment = p_env and s.address_key = k)
  );
end;
$$;

create function public.hq_audience_directory(p_env text, p_event text, p_query text, p_source text,
  p_identity text, p_limit integer, p_offset integer) returns jsonb
language sql stable set search_path = '' as $$
  with scoped as (
    select * from public.hq_audience_memberships
    where environment = p_env and (p_event = 'all' or event_slug = p_event)
  ), points as (
    select contact_id, string_agg(normalized_value, ', ' order by normalized_value) filter (where channel = 'email') as email,
      string_agg(normalized_value, ', ' order by normalized_value) filter (where channel = 'sms') as phone
    from public.hq_contact_points where environment = p_env and verified_at <= now()
    group by contact_id
  ), eligible as (
    select value as email from jsonb_array_elements_text(public.hq_eligible_emails(p_env, 'email-opt-ins', p_event))
  ), activity as (
    select s.contact_id, max(s.created_at) as latest,
      jsonb_agg(jsonb_build_object('source', s.source, 'detail', s.detail, 'created_at', s.created_at,
        'quantity', s.quantity, 'attended', s.attended) order by s.created_at desc, s.source_id) as memberships
    from scoped s where s.contact_id is not null group by s.contact_id
  ), directory as (
    select c.id::text as id, c.display_name as name, coalesce(p.email, '') as email, coalesce(p.phone, '') as phone,
      case when p.contact_id is not null then 'verified' else 'linked' end as identity,
      coalesce(m.latest, c.created_at) as latest, coalesce(m.memberships, '[]'::jsonb) as memberships,
      array(select e.email from eligible e where e.email = any(string_to_array(p.email, ', '))) as opted_in
    from public.hq_contacts c
    left join points p on p.contact_id = c.id
    left join activity m on m.contact_id = c.id
    where c.environment = p_env and (p_event = 'all' or m.latest is not null
      or exists (select 1 from eligible e where e.email = any(string_to_array(p.email, ', '))))
    union all
    select s.source || ':' || s.source_id, s.name, s.email, s.phone, 'unresolved', s.created_at,
      jsonb_build_array(jsonb_build_object('source', s.source, 'detail', s.detail, 'created_at', s.created_at,
        'quantity', s.quantity, 'attended', s.attended)), '{}'::text[]
    from scoped s where s.contact_id is null
  ), filtered as (
    select d.* from directory d
    where (p_identity = '' or d.identity = p_identity)
      and (p_source = '' or exists (
        select 1 from jsonb_array_elements(d.memberships) m where m->>'source' = p_source))
      and (p_query = '' or strpos(lower(concat_ws(' ', d.name, d.email, d.phone)), lower(p_query)) > 0
        or exists (select 1 from jsonb_array_elements(d.memberships) m
          where strpos(lower(m->>'detail'), lower(p_query)) > 0))
  ), page as (
    select * from filtered order by latest desc, id
    limit greatest(1, least(p_limit, 5001)) offset greatest(0, p_offset)
  )
  select jsonb_build_object('total', (select count(*) from filtered),
    'rows', coalesce(jsonb_agg(to_jsonb(page) order by latest desc, id), '[]'::jsonb))
  from page;
$$;

create function public.hq_audience_waitlist(p_env text, p_event text, p_query text,
  p_source text, p_limit integer, p_offset integer) returns jsonb
language sql stable set search_path = '' as $$
  with filtered as (
    select source_id as id, name, email, detail as admission, quantity, created_at, source
    from public.hq_audience_memberships
    where environment = p_env and (p_event = 'all' or event_slug = p_event)
      and source in ('launch_waitlist', 'admission_waitlist')
      and (p_source = '' or source = p_source or detail = p_source)
      and (p_query = '' or strpos(lower(concat_ws(' ', name, email)), lower(p_query)) > 0)
  ), page as (
    select * from filtered order by created_at desc, source, id
    limit greatest(1, least(p_limit, 100)) offset greatest(0, p_offset)
  )
  select jsonb_build_object('total', (select count(*) from filtered),
    'rows', coalesce(jsonb_agg(to_jsonb(page) order by created_at desc, source, id), '[]'::jsonb)) from page;
$$;

revoke all on function public.hq_eligible_emails(text, text, text),
  public.hq_audience_unsuppressed(text, text[], boolean),
  public.hq_audience_directory(text, text, text, text, text, integer, integer),
  public.hq_audience_waitlist(text, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.hq_eligible_emails(text, text, text),
  public.hq_audience_unsuppressed(text, text[], boolean),
  public.hq_audience_directory(text, text, text, text, text, integer, integer),
  public.hq_audience_waitlist(text, text, text, text, integer, integer) to service_role;
