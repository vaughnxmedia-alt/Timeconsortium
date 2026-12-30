alter table public.tc_visitor_sessions add column if not exists visitor_id uuid;
create index tc_visitor_browsers on public.tc_visitor_sessions (lane, visitor_id, started_at) where visitor_id is not null;

create function public.tc_visitor_start_identified(
  p_lane text, p_session uuid, p_page uuid, p_path text, p_event text, p_channel text, p_referrer text,
  p_source text, p_medium text, p_campaign text, p_country text, p_region text, p_visitor uuid
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare session_key uuid;
begin
  if p_session is not null and exists (
    select 1 from public.tc_visitor_sessions where lane = p_lane and id = p_session
      and visitor_id is not null and visitor_id is distinct from p_visitor
  ) then
    p_session := null;
  end if;
  session_key := public.tc_visitor_start(p_lane, p_session, p_page, p_path, p_event, p_channel,
    p_referrer, p_source, p_medium, p_campaign, p_country, p_region);
  if p_visitor is not null and session_key is not null then
    update public.tc_visitor_sessions set visitor_id = p_visitor
      where lane = p_lane and id = session_key and visitor_id is null;
  end if;
  return session_key;
end;
$$;

create function public.tc_visitor_identified_report(p_lane text, p_event text, p_from date, p_to date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with selected as (
    select distinct s.id, s.visitor_id, s.started_at, s.seen_at
    from public.tc_visitor_pages p
    join public.tc_visitor_sessions s on (s.lane, s.id) = (p.lane, p.session_id)
    where p.lane = p_lane and (p_event is null or p.event_id = p_event)
      and s.started_at >= now() - interval '90 days'
      and p.started_at >= (p_from::timestamp at time zone 'America/Chicago')
      and p.started_at < ((p_to + 1)::timestamp at time zone 'America/Chicago')
  )
  select public.tc_visitor_report(p_lane, p_event, p_from, p_to) || jsonb_build_object(
    'unique_visitors', count(distinct visitor_id),
    'identified_sessions', count(visitor_id),
    'active_sessions', count(*) filter (where seen_at >= now() - interval '30 minutes'),
    'returning_visitors', count(distinct visitor_id) filter (
      where exists (
        select 1 from public.tc_visitor_sessions earlier
        where earlier.lane = p_lane and earlier.visitor_id = selected.visitor_id
          and earlier.started_at >= now() - interval '90 days' and earlier.started_at < selected.started_at
      )
    )
  ) from selected;
$$;

revoke all on function
  public.tc_visitor_start_identified(text,uuid,uuid,text,text,text,text,text,text,text,text,text,uuid),
  public.tc_visitor_identified_report(text,text,date,date)
from public, anon, authenticated, service_role;
grant execute on function
  public.tc_visitor_start_identified(text,uuid,uuid,text,text,text,text,text,text,text,text,text,uuid),
  public.tc_visitor_identified_report(text,text,date,date)
to service_role;
