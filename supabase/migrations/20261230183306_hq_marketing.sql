-- Promotional email only. No CRM contacts or recipient email addresses live here.
alter table public.staff_links add column sent_to text;
alter table public.staff_sessions add column verified_email text;

create table public.hq_marketing_templates (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('production', 'sandbox')),
  name text not null check (length(name) between 1 and 100),
  created_by text not null,
  created_at timestamptz not null default now()
);

create table public.hq_marketing_template_versions (
  template_id uuid not null references public.hq_marketing_templates(id),
  version integer not null check (version > 0),
  subject text not null check (length(subject) between 1 and 150 and subject !~ '[\r\n]'),
  body text not null check (length(body) between 1 and 12000),
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (template_id, version)
);

create table public.hq_marketing_campaigns (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('production', 'sandbox')),
  event_id text not null,
  event_slug text not null check (event_slug ~ '^[a-z0-9][a-z0-9-]{0,59}$' and event_slug <> 'all'),
  name text not null check (length(name) between 1 and 100),
  subject text not null check (length(subject) between 1 and 150 and subject !~ '[\r\n]'),
  body text not null check (length(body) between 1 and 12000),
  segment_id text check (length(segment_id) between 1 and 160),
  status text not null default 'draft' check (status in ('draft','scheduled','sending','complete','cancelled','blocked')),
  revision integer not null default 1,
  scheduled_at timestamptz,
  finished_at timestamptz,
  next_at timestamptz,
  snapshot_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  block_reason text,
  created_by text not null,
  updated_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index hq_marketing_campaign_scope on public.hq_marketing_campaigns(environment, event_id, updated_at desc);
create index hq_marketing_campaign_queue on public.hq_marketing_campaigns(environment, next_at)
  where status in ('scheduled', 'sending');

create table public.hq_marketing_deliveries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.hq_marketing_campaigns(id),
  address_key text not null check (address_key ~ '^[0-9a-f]{64}$'),
  unsubscribe_token uuid not null unique default gen_random_uuid(),
  state text not null default 'pending' check (state in ('pending','submitting','accepted','skipped','failed','unknown')),
  provider_id uuid unique,
  first_attempt_at timestamptz,
  retry_at timestamptz not null default now(),
  attempts integer not null default 0,
  accepted_at timestamptz,
  delivered_at timestamptz,
  bounced_at timestamptz,
  complained_at timestamptz,
  provider_failed_at timestamptz,
  opened_at timestamptz,
  clicked_at timestamptz,
  unsubscribed_at timestamptz,
  unique (campaign_id, address_key)
);
create index hq_marketing_delivery_queue on public.hq_marketing_deliveries(campaign_id, retry_at, id)
  where state in ('pending','submitting');

create table public.hq_marketing_email_blocks (
  environment text not null check (environment in ('production','sandbox')),
  address_key text not null check (address_key ~ '^[0-9a-f]{64}$'),
  reason text not null check (reason in ('unsubscribe','complaint','hard_bounce','provider_suppression')),
  created_at timestamptz not null default now(),
  primary key (environment, address_key)
);

create table public.hq_marketing_webhooks (
  environment text not null check (environment in ('production','sandbox')),
  message_id text not null,
  delivery_id uuid not null references public.hq_marketing_deliveries(id),
  kind text not null,
  created_at timestamptz not null default now(),
  primary key (environment, message_id)
);

create table public.hq_marketing_controls (
  environment text primary key check (environment in ('production','sandbox')),
  paused boolean not null default true,
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into public.hq_marketing_controls(environment) values ('production'), ('sandbox');

create table public.hq_marketing_activity (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('production','sandbox')),
  event_id text,
  actor_id text not null,
  action text not null,
  record_id uuid,
  created_at timestamptz not null default now()
);
create index hq_marketing_activity_scope on public.hq_marketing_activity(environment, created_at desc);

create table public.hq_marketing_test_limits (
  environment text not null check (environment in ('production','sandbox')),
  staff_id text not null,
  last_at timestamptz not null default now(),
  primary key (environment, staff_id)
);

create function public.hq_marketing_template_save(
  p_env text, p_actor text, p_id uuid, p_version integer, p_name text, p_subject text, p_body text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare target uuid; current_version integer;
begin
  if p_id is null then
    insert into public.hq_marketing_templates(environment, name, created_by)
      values (p_env, p_name, p_actor) returning id into target;
    current_version := 0;
  else
    select id into target from public.hq_marketing_templates
      where id = p_id and environment = p_env for update;
    if target is null then return null; end if;
    select max(version) into current_version from public.hq_marketing_template_versions where template_id = target;
    if current_version is distinct from p_version then return null; end if;
  end if;
  insert into public.hq_marketing_template_versions(template_id, version, subject, body, created_by)
    values (target, current_version + 1, p_subject, p_body, p_actor);
  insert into public.hq_marketing_activity(environment, actor_id, action, record_id)
    values (p_env, p_actor, 'template_version_saved', target);
  return target;
end;
$$;

create function public.hq_marketing_campaign_change(
  p_env text, p_event text, p_slug text, p_actor text, p_intent text, p_id uuid, p_revision integer,
  p_name text, p_subject text, p_body text, p_segment text, p_schedule timestamptz
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare target uuid;
begin
  if p_intent = 'save' and p_id is null then
    insert into public.hq_marketing_campaigns(environment, event_id, event_slug, name, subject, body, segment_id, created_by, updated_by)
      values (p_env, p_event, p_slug, p_name, p_subject, p_body, p_segment, p_actor, p_actor) returning id into target;
  else
    update public.hq_marketing_campaigns set
      name = case when p_intent = 'save' then p_name else name end,
      subject = case when p_intent = 'save' then p_subject else subject end,
      body = case when p_intent = 'save' then p_body else body end,
      segment_id = case when p_intent = 'save' then p_segment else segment_id end,
      status = case when p_intent = 'schedule' then 'scheduled' when p_intent = 'cancel' then 'cancelled' else status end,
      scheduled_at = case when p_intent = 'schedule' then p_schedule else scheduled_at end,
      next_at = case when p_intent = 'schedule' then p_schedule when p_intent = 'cancel' then null else next_at end,
      finished_at = case when p_intent = 'cancel' then now() else finished_at end,
      revision = revision + 1, updated_by = p_actor, updated_at = now()
    where id = p_id and environment = p_env and event_id = p_event and event_slug = p_slug and revision = p_revision
      and (
        (p_intent = 'save' and status = 'draft')
        or (p_intent = 'schedule' and p_env = 'production' and status = 'draft' and segment_id = p_segment
           and p_schedule > now() and p_schedule <= now() + interval '1 year')
        or (p_intent = 'cancel' and status in ('scheduled','sending'))
      )
    returning id into target;
    if p_intent = 'cancel' and target is not null then
      update public.hq_marketing_deliveries set state = 'skipped' where campaign_id = target and state = 'pending';
      update public.hq_marketing_deliveries set state = 'unknown' where campaign_id = target and state = 'submitting';
    end if;
  end if;
  if target is not null then
    insert into public.hq_marketing_activity(environment, event_id, actor_id, action, record_id)
      values (p_env, p_event, p_actor, 'campaign_' || p_intent, target);
  end if;
  return target;
end;
$$;

create function public.hq_marketing_control(p_env text, p_actor text, p_paused boolean)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update public.hq_marketing_controls set paused = p_paused, updated_by = p_actor, updated_at = now()
    where environment = p_env and paused <> p_paused;
  if found then
    insert into public.hq_marketing_activity(environment, actor_id, action)
      values (p_env, p_actor, case when p_paused then 'queue_paused' else 'queue_resumed' end);
  end if;
end;
$$;

create function public.hq_marketing_test_allow(p_env text, p_actor text, p_campaign uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.hq_marketing_test_limits(environment, staff_id)
    values (p_env, p_actor || case when p_campaign is null then ':verify' else ':test' end)
    on conflict (environment, staff_id) do update set last_at = now()
      where public.hq_marketing_test_limits.last_at < now() - interval '1 minute';
  if not found then return false; end if;
  if p_campaign is null then
    insert into public.hq_marketing_activity(environment, actor_id, action)
      values (p_env, p_actor, 'mailbox_verification_requested');
  else
    insert into public.hq_marketing_activity(environment, event_id, actor_id, action, record_id)
      select p_env, event_id, p_actor, 'test_requested', id from public.hq_marketing_campaigns where id = p_campaign and environment = p_env;
  end if;
  return true;
end;
$$;

create function public.hq_marketing_claim(p_env text)
returns setof public.hq_marketing_campaigns language sql security invoker set search_path = '' as $$
  update public.hq_marketing_campaigns set status = 'sending', lease_id = gen_random_uuid(), lease_until = now() + interval '2 minutes'
  where id = (
    select c.id from public.hq_marketing_campaigns c
    join public.hq_marketing_controls s on s.environment = c.environment
    where c.environment = p_env and p_env = 'production' and not s.paused
      and c.status in ('scheduled','sending') and c.next_at <= now()
      and coalesce(c.lease_until, '-infinity'::timestamptz) <= now()
    order by c.next_at, c.id for update of c skip locked limit 1
  ) returning *;
$$;

create function public.hq_marketing_snapshot(p_campaign uuid, p_lease uuid, p_keys text[])
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if cardinality(p_keys) > 2000 then return false; end if;
  update public.hq_marketing_campaigns set snapshot_at = now()
    where id = p_campaign and status = 'sending' and lease_id = p_lease and lease_until > now() and snapshot_at is null;
  if not found then return false; end if;
  insert into public.hq_marketing_deliveries(campaign_id, address_key)
    select p_campaign, k from unnest(p_keys) k on conflict (campaign_id, address_key) do nothing;
  return true;
end;
$$;

-- Check suppression and a live, unpaused claim next to the provider handoff.
create function public.hq_marketing_prepare(p_campaign uuid, p_lease uuid, p_delivery uuid, p_eligible boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare c public.hq_marketing_campaigns; d public.hq_marketing_deliveries;
begin
  select * into c from public.hq_marketing_campaigns
    where id = p_campaign and status = 'sending' and lease_id = p_lease and lease_until > now() for update;
  if not found then return false; end if;
  perform 1 from public.hq_marketing_controls where environment = c.environment and not paused for share;
  if not found then return false; end if;
  select * into d from public.hq_marketing_deliveries where id = p_delivery and campaign_id = p_campaign
    and state in ('pending','submitting') and retry_at <= now() for update;
  if not found then return false; end if;
  if not coalesce(p_eligible, false) or exists (select 1 from public.hq_marketing_email_blocks
      where environment = c.environment and address_key = d.address_key) then
    update public.hq_marketing_deliveries set state = case when attempts = 0 then 'skipped' else 'unknown' end where id = d.id;
    return false;
  end if;
  -- Provider idempotency is 24h. Never retry after our conservative 23h cutoff.
  if d.attempts >= 5 or coalesce(d.first_attempt_at + interval '23 hours' <= now(), false) then
    update public.hq_marketing_deliveries set state = 'unknown' where id = d.id;
    return false;
  end if;
  update public.hq_marketing_deliveries set state = 'submitting', attempts = attempts + 1,
    first_attempt_at = coalesce(first_attempt_at, now()), retry_at = now() + interval '3 minutes' where id = d.id;
  return true;
end;
$$;

create function public.hq_marketing_finish(p_campaign uuid, p_lease uuid, p_block text)
returns void language plpgsql security invoker set search_path = '' as $$
declare due timestamptz;
begin
  perform 1 from public.hq_marketing_campaigns
    where id = p_campaign and status = 'sending' and lease_id = p_lease for update;
  if not found then return; end if;
  select min(retry_at) into due from public.hq_marketing_deliveries
    where campaign_id = p_campaign and state in ('pending','submitting');
  update public.hq_marketing_campaigns set lease_id = null, lease_until = null, block_reason = p_block,
    status = case when p_block is not null then 'blocked' when snapshot_at is not null and due is null then 'complete' else status end,
    next_at = case when p_block is not null or (snapshot_at is not null and due is null) then null
      when snapshot_at is null then now() + interval '1 minute'
      else greatest(due, now() + interval '5 seconds') end,
    finished_at = case when p_block is not null or (snapshot_at is not null and due is null) then now() end
  where id = p_campaign;
end;
$$;

create function public.hq_marketing_unsubscribe(p_env text, p_token uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare d public.hq_marketing_deliveries;
begin
  select d0.* into d from public.hq_marketing_deliveries d0
    join public.hq_marketing_campaigns c on c.id = d0.campaign_id and c.environment = p_env
    where d0.unsubscribe_token = p_token and d0.first_attempt_at is not null for update of d0;
  if not found then return false; end if;
  insert into public.hq_marketing_email_blocks(environment, address_key, reason)
    values (p_env, d.address_key, 'unsubscribe') on conflict do nothing;
  update public.hq_marketing_deliveries set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = d.id;
  return true;
end;
$$;

create function public.hq_marketing_webhook(
  p_env text, p_message text, p_delivery uuid, p_provider uuid, p_kind text, p_at timestamptz, p_hard boolean
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare d public.hq_marketing_deliveries; suppression text;
begin
  if p_kind not in ('sent','delivered','bounced','complained','failed','suppressed','opened','clicked') then return false; end if;
  select d0.* into d from public.hq_marketing_deliveries d0
    join public.hq_marketing_campaigns c on c.id = d0.campaign_id
    where d0.id = p_delivery and c.environment = p_env and d0.first_attempt_at is not null
      and (d0.provider_id is null or d0.provider_id = p_provider)
    for update of d0;
  if not found then return false; end if;
  insert into public.hq_marketing_webhooks(environment, message_id, delivery_id, kind)
    values (p_env, p_message, d.id, p_kind) on conflict do nothing;
  if not found then return true; end if;
  update public.hq_marketing_deliveries set
    provider_id = p_provider, state = 'accepted', accepted_at = coalesce(accepted_at, p_at),
    delivered_at = case when p_kind = 'delivered' then least(delivered_at, p_at) else delivered_at end,
    bounced_at = case when p_kind = 'bounced' then least(bounced_at, p_at) else bounced_at end,
    complained_at = case when p_kind = 'complained' then least(complained_at, p_at) else complained_at end,
    provider_failed_at = case when p_kind in ('failed','suppressed') then least(provider_failed_at, p_at) else provider_failed_at end,
    opened_at = case when p_kind = 'opened' then least(opened_at, p_at) else opened_at end,
    clicked_at = case when p_kind = 'clicked' then least(clicked_at, p_at) else clicked_at end
  where id = d.id;
  suppression := case when p_kind = 'complained' then 'complaint' when p_kind = 'bounced' and p_hard then 'hard_bounce'
    when p_kind = 'suppressed' then 'provider_suppression' end;
  if suppression is not null then
    insert into public.hq_marketing_email_blocks(environment, address_key, reason)
      values (p_env, d.address_key, suppression) on conflict do nothing;
  end if;
  return true;
end;
$$;

create function public.hq_marketing_report(p_env text, p_event text)
returns table (
  id uuid, name text, event_slug text, status text, accepted bigint, delivered bigint, bounced bigint,
  complained bigint, failed bigint, skipped bigint, unknown bigint, opened bigint, clicked bigint, unsubscribed bigint
) language sql stable security invoker set search_path = '' as $$
  select c.id, c.name, c.event_slug, c.status,
    count(d.accepted_at), count(d.delivered_at), count(d.bounced_at), count(d.complained_at),
    count(*) filter (where d.state = 'failed' or d.provider_failed_at is not null),
    count(*) filter (where d.state = 'skipped'), count(*) filter (where d.state = 'unknown'),
    count(d.opened_at), count(d.clicked_at), count(d.unsubscribed_at)
  from (select * from public.hq_marketing_campaigns where environment = p_env
      and (p_event is null or event_id = p_event) and status <> 'draft' order by scheduled_at desc limit 100) c
  left join public.hq_marketing_deliveries d on d.campaign_id = c.id
  group by c.id, c.name, c.event_slug, c.status, c.scheduled_at
  order by c.scheduled_at desc;
$$;

do $$
declare object_name text;
begin
  foreach object_name in array array['templates','template_versions','campaigns','deliveries','email_blocks','webhooks','controls','activity','test_limits']
  loop
    execute format('alter table public.%I enable row level security', 'hq_marketing_' || object_name);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', 'hq_marketing_' || object_name);
    execute format('grant select, insert on table public.%I to service_role', 'hq_marketing_' || object_name);
  end loop;
  grant update on table public.hq_marketing_campaigns, public.hq_marketing_deliveries,
    public.hq_marketing_templates, public.hq_marketing_controls, public.hq_marketing_test_limits to service_role;
  for object_name in select p.oid::regprocedure::text from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and left(p.proname, 13) = 'hq_marketing_'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', object_name);
    execute format('grant execute on function %s to service_role', object_name);
  end loop;
end;
$$;
