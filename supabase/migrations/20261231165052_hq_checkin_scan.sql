create table public.ticketing_scan_sessions (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('production', 'sandbox')),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  phone_last4 text not null default '' check (phone_last4 ~ '^[0-9]{0,4}$'),
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_result jsonb,
  last_at timestamptz
);
create index ticketing_scan_sessions_env_created on public.ticketing_scan_sessions (environment, created_at desc);

alter table public.ticketing_scan_sessions enable row level security;
revoke all on public.ticketing_scan_sessions from public, anon, authenticated, service_role;
grant select, insert, update on public.ticketing_scan_sessions to service_role;

create function public.ticketing_scan_open(
  p_env text, p_token_hash text, p_phone_last4 text, p_actor text, p_ttl_seconds integer
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare session_id uuid;
begin
  if p_env not in ('production', 'sandbox') or p_token_hash !~ '^[0-9a-f]{64}$'
    or coalesce(p_actor, '') = '' or p_ttl_seconds not between 300 and 14400 then
    return null;
  end if;
  insert into public.ticketing_scan_sessions (environment, token_hash, phone_last4, created_by, expires_at)
    values (p_env, p_token_hash, coalesce(p_phone_last4, ''), p_actor, now() + make_interval(secs => p_ttl_seconds))
    returning id into session_id;
  return session_id;
end;
$$;

create function public.ticketing_scan_lookup(p_env text, p_token_hash text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare row public.ticketing_scan_sessions;
begin
  select * into row from public.ticketing_scan_sessions
    where environment = p_env and token_hash = p_token_hash and expires_at > now();
  if not found then return null; end if;
  return jsonb_build_object('id', row.id, 'actor', row.created_by, 'expires_at', row.expires_at);
end;
$$;

create function public.ticketing_scan_note(p_env text, p_token_hash text, p_result jsonb) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  update public.ticketing_scan_sessions
    set last_result = p_result, last_at = now()
    where environment = p_env and token_hash = p_token_hash and expires_at > now();
  return found;
end;
$$;

create function public.ticketing_scan_status(p_env text, p_id uuid) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare row public.ticketing_scan_sessions;
begin
  select * into row from public.ticketing_scan_sessions
    where environment = p_env and id = p_id and expires_at > now();
  if not found then return null; end if;
  return jsonb_build_object(
    'id', row.id, 'phone_last4', row.phone_last4, 'expires_at', row.expires_at,
    'last_at', row.last_at, 'last_result', row.last_result
  );
end;
$$;

revoke all on function public.ticketing_scan_open(text,text,text,text,integer) from public, anon, authenticated;
revoke all on function public.ticketing_scan_lookup(text,text) from public, anon, authenticated;
revoke all on function public.ticketing_scan_note(text,text,jsonb) from public, anon, authenticated;
revoke all on function public.ticketing_scan_status(text,uuid) from public, anon, authenticated;
grant execute on function public.ticketing_scan_open(text,text,text,text,integer) to service_role;
grant execute on function public.ticketing_scan_lookup(text,text) to service_role;
grant execute on function public.ticketing_scan_note(text,text,jsonb) to service_role;
grant execute on function public.ticketing_scan_status(text,uuid) to service_role;
