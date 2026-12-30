create table public.hq_privacy_requests (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('production', 'sandbox')),
  contact_email text not null check (length(contact_email) between 3 and 200),
  kind text not null check (kind in ('access', 'correction', 'deletion', 'opt_out', 'other')),
  status text not null default 'received' check (status in ('received', 'verified', 'completed', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index hq_privacy_environment_created on public.hq_privacy_requests (environment, created_at desc);

create table public.hq_retention_policies (
  environment text not null check (environment in ('production', 'sandbox')),
  dataset text not null check (dataset in ('analytics', 'privacy_requests', 'marketing', 'financial')),
  retention_days integer not null check (retention_days between 30 and 3650),
  updated_by text not null,
  updated_at timestamptz not null default now(),
  primary key (environment, dataset)
);

create table public.hq_audit_log (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('production', 'sandbox')),
  event_slug text,
  actor text not null,
  action text not null,
  target text not null,
  created_at timestamptz not null default now()
);
create index hq_audit_environment_created on public.hq_audit_log (environment, created_at desc);

alter table public.hq_privacy_requests enable row level security;
alter table public.hq_retention_policies enable row level security;
alter table public.hq_audit_log enable row level security;
revoke all on public.hq_privacy_requests, public.hq_retention_policies, public.hq_audit_log from public, anon, authenticated, service_role;
grant select, insert, update on public.hq_privacy_requests, public.hq_retention_policies to service_role;
grant select, insert on public.hq_audit_log to service_role;

-- Each change and its audit record commit together. The server verifies the
-- authenticated owner and supplies the actor and deployment environment.
create function public.hq_governance_change(
  p_env text, p_actor text, p_action text, p_target text, p_value text, p_expected text default null
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  subject text;
begin
  if p_env not in ('production', 'sandbox') or coalesce(length(p_actor), 0) = 0 then
    return false;
  end if;
  if p_action = 'privacy.received' then
    insert into public.hq_privacy_requests (environment, contact_email, kind)
      values (p_env, lower(p_value), p_target) returning id::text into subject;
  elsif p_action = 'privacy.update' then
    if not (
      (p_expected = 'received' and p_value in ('verified', 'declined')) or
      (p_expected = 'verified' and p_value in ('completed', 'declined'))
    ) or p_expected is null then return false; end if;
    update public.hq_privacy_requests set status = p_value, updated_at = now()
      where id = p_target::uuid and environment = p_env and status = p_expected
      returning id::text into subject;
    if not found then return false; end if;
    p_action := 'privacy.' || p_value;
  elsif p_action = 'retention.update' then
    insert into public.hq_retention_policies (environment, dataset, retention_days, updated_by)
      values (p_env, p_target, p_value::integer, p_actor)
      on conflict (environment, dataset) do update set
        retention_days = excluded.retention_days, updated_by = excluded.updated_by, updated_at = now();
    subject := p_target || ':' || p_value;
  else
    return false;
  end if;
  insert into public.hq_audit_log (environment, actor, action, target)
    values (p_env, p_actor, p_action, subject);
  return true;
end;
$$;
revoke all on function public.hq_governance_change(text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.hq_governance_change(text,text,text,text,text,text) to service_role;
