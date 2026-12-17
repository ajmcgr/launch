-- Public catalog projection only. Never return product ownership, customer or billing fields.
create function public.launch_mcp_product(p_id uuid, p_details boolean default false)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'name',p.name,'slug',p.slug,'tagline',p.tagline,
    'url','https://trylaunch.ai/launch/'||p.slug,'launch_date',p.launch_date,
    'website_url',case when p.domain_url ~* '^https?://[^[:space:]]+$' then p.domain_url else null end,
    'icon_url',(select m.url from public.product_media m where m.product_id=p.id and m.type='icon'
      and m.url ~* '^https?://[^[:space:]]+$' order by m.id limit 1),
    'net_votes',coalesce((select v.net_votes from public.product_vote_counts v where v.product_id=p.id),0),
    'ratings',coalesce((select jsonb_build_object('average',r.average_rating,'count',r.rating_count)
      from public.product_rating_stats r where r.product_id=p.id),'{"average":null,"count":0}'::jsonb),
    'categories',coalesce((select jsonb_agg(jsonb_build_object('name',c.name,'slug',
      trim(both '-' from regexp_replace(lower(c.name),'[^a-z0-9]+','-','g'))))
      from public.product_category_map m join public.product_categories c on c.id=m.category_id
      where m.product_id=p.id),'[]'::jsonb),
    'technologies',coalesce((select jsonb_agg(jsonb_build_object('name',s.name,'slug',s.slug)) from (
      select s.name,s.slug from public.product_stack_map m join public.stack_items s on s.id=m.stack_item_id
      where m.product_id=p.id order by s.name limit 20) s),'[]'::jsonb),
    'makers',coalesce((select jsonb_agg(jsonb_build_object('username',u.username,'name',u.name,
      'url','https://trylaunch.ai/@'||u.username)) from (
      select u.username,u.name from public.product_makers m join public.public_profiles u on u.id=m.user_id
      where m.product_id=p.id and nullif(u.username,'') is not null order by u.username limit 20) u),'[]'::jsonb)
  ) || case when p_details then jsonb_build_object('description',left(p.description,8000)) else '{}'::jsonb end
  from public.public_products p where p.id=p_id and p.status='launched' and p.launch_date<=now();
$$;
revoke all on function public.launch_mcp_product(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.launch_mcp_product(uuid,boolean) to anon;

create function public.launch_mcp_read(p_tool text, p_args jsonb default '{}')
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  n integer:=coalesce((p_args->>'limit')::integer,10);
  skip integer:=coalesce((p_args->>'offset')::integer,0);
  q text:=btrim(coalesce(p_args->>'query',''));
  lookup_slug text:=p_args->>'slug';
  category text:=p_args->>'category';
  technology text:=p_args->>'technology';
  result jsonb;
  items jsonb;
  has_more boolean;
  period_start timestamptz;
  period_end timestamptz;
  anchor_date date:=coalesce((p_args->>'date')::date,(now() at time zone 'UTC')::date);
  profile public.public_profiles%rowtype;
  collection public.user_collections%rowtype;
begin
  if jsonb_typeof(p_args)<>'object' or n not between 1 and 20 or skip not between 0 and 500
    or length(q)>100 or length(coalesce(lookup_slug,''))>160
    or length(coalesce(category,''))>100 or length(coalesce(technology,''))>100
    or length(coalesce(p_args->>'username',''))>100 then
    raise exception 'Invalid catalog arguments' using errcode='22023';
  end if;

  if p_tool in ('search_products','list_launches','get_rankings') then
    if p_tool='get_rankings' then
      if anchor_date>(now() at time zone 'UTC')::date then
        raise exception 'Future rankings are unavailable' using errcode='22023';
      end if;
      case coalesce(p_args->>'period','week')
        when 'day' then period_start:=anchor_date::timestamp at time zone 'UTC'; period_end:=period_start+interval '1 day';
        when 'week' then period_start:=date_trunc('week',anchor_date::timestamp) at time zone 'UTC'; period_end:=period_start+interval '1 week';
        when 'month' then period_start:=date_trunc('month',anchor_date::timestamp) at time zone 'UTC'; period_end:=period_start+interval '1 month';
        when 'all' then period_start:='1970-01-01'::timestamptz; period_end:=now();
        else raise exception 'Invalid ranking period' using errcode='22023';
      end case;
    elsif p_tool='list_launches' then
      period_start:=coalesce((p_args->>'start_date')::date,anchor_date-7)::timestamp at time zone 'UTC';
      period_end:=(coalesce((p_args->>'end_date')::date,anchor_date)+1)::timestamp at time zone 'UTC';
      if period_end<=period_start or period_end-period_start>interval '366 days' then
        raise exception 'Invalid launch date range' using errcode='22023';
      end if;
    end if;
    with selected as (
      select p.id,p.launch_date,coalesce(v.net_votes,0) score
      from public.public_products p left join public.product_vote_counts v on v.product_id=p.id
      where p.status='launched' and p.launch_date<=now()
        and (q='' or strpos(lower(p.name||' '||coalesce(p.tagline,'')),lower(q))>0)
        and (period_start is null or p.launch_date>=period_start)
        and (period_end is null or p.launch_date<period_end)
        and (category is null or exists(select 1 from public.product_category_map m
          join public.product_categories c on c.id=m.category_id where m.product_id=p.id
          and trim(both '-' from regexp_replace(lower(c.name),'[^a-z0-9]+','-','g'))=category))
        and (technology is null or exists(select 1 from public.product_stack_map m
          join public.stack_items s on s.id=m.stack_item_id where m.product_id=p.id and s.slug=technology))
      order by case when p_tool='get_rankings' then coalesce(v.net_votes,0) end desc,
        p.launch_date desc,p.id
      limit n+1 offset skip
    ), numbered as (select *,row_number() over(order by
      case when p_tool='get_rankings' then score end desc,launch_date desc,id) rn from selected)
    select coalesce(jsonb_agg(public.launch_mcp_product(id) order by rn) filter(where rn<=n),'[]'::jsonb),
      count(*)>n into items,has_more from numbered;
    result:=jsonb_build_object('items',items,'has_more',has_more,'offset',skip);
    if period_start is not null then
      result:=result||jsonb_build_object('launch_cohort_start',period_start,'launch_cohort_end_exclusive',period_end);
    end if;
    if p_tool='get_rankings' then
      result:=result||jsonb_build_object('score_basis','Current net votes, not historical vote snapshots or confirmed awards',
        'provisional',true,'timezone','UTC');
    end if;
  elsif p_tool='get_product' then
    select public.launch_mcp_product(p.id,true) into result from public.public_products p
      where p.slug=lookup_slug and p.status='launched' and p.launch_date<=now();
  elsif p_tool='get_maker' then
    select * into profile from public.public_profiles where username=p_args->>'username';
    if not found then return null; end if;
    with selected as (
      select p.id,p.launch_date from public.public_products p where p.status='launched' and p.launch_date<=now()
        and (p.owner_id=profile.id or exists(select 1 from public.product_makers m
          where m.product_id=p.id and m.user_id=profile.id))
      order by p.launch_date desc,p.id limit n+1 offset skip
    ), numbered as(select *,row_number() over(order by launch_date desc,id) rn from selected)
    select coalesce(jsonb_agg(public.launch_mcp_product(id) order by rn) filter(where rn<=n),'[]'::jsonb),
      count(*)>n into items,has_more from numbered;
    result:=jsonb_build_object('username',profile.username,'name',profile.name,'bio',left(profile.bio,2000),
      'url','https://trylaunch.ai/@'||profile.username,'products',items,'has_more',has_more,'offset',skip);
  elsif p_tool in ('list_categories','list_technologies') then
    with taxonomy as (
      select c.name,trim(both '-' from regexp_replace(lower(c.name),'[^a-z0-9]+','-','g')) slug,
        '/category/' path,count(distinct p.id) product_count from public.product_categories c
        join public.product_category_map m on m.category_id=c.id
        join public.public_products p on p.id=m.product_id and p.status='launched' and p.launch_date<=now()
      where p_tool='list_categories' group by c.id,c.name
      union all
      select s.name,s.slug,'/tech/',count(distinct p.id) from public.stack_items s
        join public.product_stack_map m on m.stack_item_id=s.id
        join public.public_products p on p.id=m.product_id and p.status='launched' and p.launch_date<=now()
      where p_tool='list_technologies' group by s.id,s.name,s.slug
    ), selected as (
      select *,row_number() over(order by product_count desc,name,slug) rn from taxonomy
      where q='' or strpos(lower(name),lower(q))>0 order by product_count desc,name,slug limit n+1 offset skip
    ) select coalesce(jsonb_agg(jsonb_build_object('name',name,'slug',slug,'product_count',product_count,
      'url','https://trylaunch.ai'||path||slug) order by rn) filter(where rn<=skip+n),'[]'::jsonb),
      count(*)>n into items,has_more from selected;
    result:=jsonb_build_object('items',items,'has_more',has_more,'offset',skip);
  elsif p_tool='list_collections' then
    with selected as (
      select c.name,c.slug,left(c.description,600) description,c.updated_at,
        row_number() over(order by c.is_featured desc,c.updated_at desc,c.slug) rn
      from public.user_collections c where c.is_public is true
        and (q='' or strpos(lower(c.name||' '||coalesce(c.description,'')),lower(q))>0)
        and exists(select 1 from public.user_collection_items m join public.public_products p on p.id=m.product_id
          where m.collection_id=c.id and p.status='launched' and p.launch_date<=now())
      order by c.is_featured desc,c.updated_at desc,c.slug limit n+1 offset skip
    ) select coalesce(jsonb_agg(jsonb_build_object('name',name,'slug',slug,'description',description,
      'url','https://trylaunch.ai/collections/'||slug) order by rn) filter(where rn<=skip+n),'[]'::jsonb),
      count(*)>n into items,has_more from selected;
    result:=jsonb_build_object('items',items,'has_more',has_more,'offset',skip);
  elsif p_tool='get_collection' then
    select * into collection from public.user_collections where user_collections.slug=lookup_slug and is_public is true;
    if not found then return null; end if;
    with selected as (
      select p.id,m.added_at from public.user_collection_items m join public.public_products p on p.id=m.product_id
      where m.collection_id=collection.id and p.status='launched' and p.launch_date<=now()
      order by m.added_at desc,p.id limit n+1 offset skip
    ), numbered as(select *,row_number() over(order by added_at desc,id) rn from selected)
    select coalesce(jsonb_agg(public.launch_mcp_product(id) order by rn) filter(where rn<=n),'[]'::jsonb),
      count(*)>n into items,has_more from numbered;
    result:=jsonb_build_object('name',collection.name,'slug',collection.slug,'description',left(collection.description,3000),
      'url','https://trylaunch.ai/collections/'||collection.slug,'products',items,'has_more',has_more,'offset',skip);
  else
    raise exception 'Unknown public catalog tool' using errcode='22023';
  end if;
  if result is null then return null; end if;
  return result||jsonb_build_object('source','https://trylaunch.ai','as_of',now());
end;
$$;
revoke all on function public.launch_mcp_read(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.launch_mcp_read(text,jsonb) to anon;

-- Operational counters only; these are not exposed as MCP tools or public tables.
create table public.launch_mcp_rate_windows (
  bucket text primary key, window_start timestamptz not null, requests integer not null
);
create index launch_mcp_rate_expiry on public.launch_mcp_rate_windows(window_start);
alter table public.launch_mcp_rate_windows enable row level security;
revoke all on public.launch_mcp_rate_windows from public,anon,authenticated;
grant select,insert,update,delete on public.launch_mcp_rate_windows to service_role;
create policy launch_mcp_rate_service_only on public.launch_mcp_rate_windows
  for all to service_role using(true) with check(true);

create function public.launch_mcp_allow_request(p_client_key text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare slot timestamptz:=date_trunc('minute',clock_timestamp()); allowed integer;
begin
  if p_client_key !~ '^[a-f0-9]{64}$' then return false; end if;
  delete from public.launch_mcp_rate_windows where window_start<slot-interval '2 minutes';
  insert into public.launch_mcp_rate_windows values('global',slot,1)
  on conflict(bucket) do update set window_start=excluded.window_start,
    requests=case when launch_mcp_rate_windows.window_start=slot then launch_mcp_rate_windows.requests+1 else 1 end
  where launch_mcp_rate_windows.window_start<>slot or launch_mcp_rate_windows.requests<600
  returning requests into allowed;
  if not found then return false; end if;
  insert into public.launch_mcp_rate_windows values('client:'||p_client_key,slot,1)
  on conflict(bucket) do update set window_start=excluded.window_start,
    requests=case when launch_mcp_rate_windows.window_start=slot then launch_mcp_rate_windows.requests+1 else 1 end
  where launch_mcp_rate_windows.window_start<>slot or launch_mcp_rate_windows.requests<60
  returning requests into allowed;
  return found;
end;
$$;
revoke all on function public.launch_mcp_allow_request(text) from public,anon,authenticated;
grant execute on function public.launch_mcp_allow_request(text) to service_role;
