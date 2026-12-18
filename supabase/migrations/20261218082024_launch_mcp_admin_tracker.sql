-- Aggregate execution counts only: no tokens, prompts, arguments, IPs or user IDs.
create table public.launch_mcp_tool_usage (
  day date not null,
  tool text not null,
  authenticated boolean not null,
  outcome text not null check(outcome in ('success','not_found','error')),
  calls bigint not null default 1 check(calls>0),
  total_ms bigint not null default 0 check(total_ms>=0),
  primary key(day,tool,authenticated,outcome)
);
alter table public.launch_mcp_tool_usage enable row level security;
revoke all on public.launch_mcp_tool_usage from public,anon,authenticated;
grant select,insert,update on public.launch_mcp_tool_usage to service_role;
create policy launch_mcp_usage_service on public.launch_mcp_tool_usage
  for all to service_role using(true) with check(true);

create function public.launch_mcp_record_tool_usage(p_tool text,p_authenticated boolean,p_outcome text,p_duration_ms integer)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if p_tool is null or p_tool not in ('search_products','get_product','list_launches','get_rankings','list_categories',
    'list_technologies','list_collections','get_collection','get_maker','list_my_products','get_my_product','create_draft','update_draft','submit_launch')
    or p_authenticated is null or p_outcome is null or p_outcome not in ('success','not_found','error')
    or p_duration_ms is null or p_duration_ms not between 0 and 60000 then
    raise exception 'Invalid MCP usage metric' using errcode='22023';
  end if;
  insert into public.launch_mcp_tool_usage(day,tool,authenticated,outcome,calls,total_ms)
    values((now() at time zone 'UTC')::date,p_tool,p_authenticated,p_outcome,1,p_duration_ms)
    on conflict(day,tool,authenticated,outcome) do update
      set calls=public.launch_mcp_tool_usage.calls+1,total_ms=public.launch_mcp_tool_usage.total_ms+excluded.total_ms;
end;
$$;
revoke all on function public.launch_mcp_record_tool_usage(text,boolean,text,integer) from public,anon,authenticated;
grant execute on function public.launch_mcp_record_tool_usage(text,boolean,text,integer) to service_role;

create function public.admin_mcp_tracker(p_days integer default 7)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='8s' as $$
declare
  start_day date; today date:=(now() at time zone 'UTC')::date;
  summary jsonb; daily jsonb; tools jsonb; connections jsonb; submissions jsonb;
begin
  if auth.uid() is null or coalesce(auth.jwt()->>'role','')<>'authenticated'
    or auth.jwt()->>'client_id' is not null
    or not public.has_role(auth.uid(),'admin'::public.app_role) then
    raise exception 'Admin privileges required' using errcode='42501';
  end if;
  if p_days is null or p_days not in (7,30) then raise exception 'Choose 7 or 30 days' using errcode='22023'; end if;
  start_day:=today-(p_days-1);
  select jsonb_build_object('calls',coalesce(sum(calls),0),'success',coalesce(sum(calls) filter(where outcome='success'),0),
    'not_found',coalesce(sum(calls) filter(where outcome='not_found'),0),'errors',coalesce(sum(calls) filter(where outcome='error'),0),
    'authenticated',coalesce(sum(calls) filter(where authenticated),0),
    'avg_ms',coalesce(round(sum(total_ms)::numeric/nullif(sum(calls),0)),0),
    'active_connections',(select count(*) from public.launch_mcp_connections where revoked_at is null and expires_at>now()),
    'connected_members',(select count(distinct user_id) from public.launch_mcp_connections where revoked_at is null and expires_at>now()),
    'free_submissions',(select count(*) from public.orders where plan='free' and left(stripe_session_id,9)='mcp_free_'
      and created_at>=start_day::timestamp at time zone 'UTC' and created_at<(today+1)::timestamp at time zone 'UTC')) into summary
    from public.launch_mcp_tool_usage where day between start_day and today;
  select coalesce(jsonb_agg(row_data order by day),'[]'::jsonb) into daily from (
    select d::date as day,jsonb_build_object('day',d::date,'calls',coalesce(sum(u.calls),0),
      'success',coalesce(sum(u.calls) filter(where u.outcome='success'),0),
      'not_found',coalesce(sum(u.calls) filter(where u.outcome='not_found'),0),
      'errors',coalesce(sum(u.calls) filter(where u.outcome='error'),0),
      'authenticated',coalesce(sum(u.calls) filter(where u.authenticated),0)) row_data
    from generate_series(start_day::timestamp,today::timestamp,interval '1 day') d
    left join public.launch_mcp_tool_usage u on u.day=d::date group by d
  ) s;
  select coalesce(jsonb_agg(row_data order by calls desc,tool),'[]'::jsonb) into tools from (
    select tool,sum(calls) calls,jsonb_build_object('tool',tool,'calls',sum(calls),
      'success',coalesce(sum(calls) filter(where outcome='success'),0),'not_found',coalesce(sum(calls) filter(where outcome='not_found'),0),
      'errors',coalesce(sum(calls) filter(where outcome='error'),0),'authenticated',coalesce(sum(calls) filter(where authenticated),0),
      'avg_ms',coalesce(round(sum(total_ms)::numeric/nullif(sum(calls),0)),0)) row_data
    from public.launch_mcp_tool_usage where day between start_day and today group by tool
  ) s;
  select coalesce(jsonb_agg(row_data order by created_at desc,id),'[]'::jsonb) into connections from (
    select c.created_at,c.id,jsonb_build_object('id',c.id,'name',c.name,'username',u.username,'created_at',c.created_at,
      'expires_at',c.expires_at,'revoked_at',c.revoked_at) row_data
    from public.launch_mcp_connections c left join public.users u on u.id=c.user_id order by c.created_at desc,c.id limit 20
  ) s;
  select coalesce(jsonb_agg(row_data order by created_at desc,id),'[]'::jsonb) into submissions from (
    select o.created_at,o.id,jsonb_build_object('id',o.id,'product_name',coalesce(p.name,'Product removed'),'slug',p.slug,
      'status',p.status,'username',u.username,'created_at',o.created_at) row_data
    from public.orders o left join public.products p on p.id=o.product_id left join public.users u on u.id=o.user_id
    where o.plan='free' and left(o.stripe_session_id,9)='mcp_free_'
      and o.created_at>=start_day::timestamp at time zone 'UTC' and o.created_at<(today+1)::timestamp at time zone 'UTC'
    order by o.created_at desc,o.id limit 20
  ) s;
  return jsonb_build_object('period_days',p_days,'summary',summary,'daily',daily,'tools',tools,
    'connections',connections,'submissions',submissions);
end;
$$;
revoke all on function public.admin_mcp_tracker(integer) from public,anon;
grant execute on function public.admin_mcp_tracker(integer) to authenticated;
