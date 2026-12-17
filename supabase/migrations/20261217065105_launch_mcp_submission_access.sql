-- MCP credentials are independent, revocable capabilities, not Supabase sessions.
create schema if not exists launch_mcp_private;
revoke all on schema launch_mcp_private from public, anon, authenticated;

create table public.launch_mcp_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check(length(name) between 1 and 80),
  token_hash text not null unique check(token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now()+interval '30 days'),
  revoked_at timestamptz
);
create index launch_mcp_connections_user on public.launch_mcp_connections(user_id,created_at desc);
alter table public.launch_mcp_connections enable row level security;
revoke all on public.launch_mcp_connections from public,anon,authenticated;
grant select,insert,update,delete on public.launch_mcp_connections to service_role;
create policy launch_mcp_connections_service on public.launch_mcp_connections for all to service_role using(true) with check(true);

-- Normal Launch sessions may manage their own MCP connections, never inspect hashes.
create function public.launch_mcp_manage_connection(p_action text,p_name text default null,p_hash text default null,p_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid(); result jsonb;
begin
  if caller is null or coalesce(auth.jwt()->>'role','')<>'authenticated'
    or auth.jwt()->>'client_id' is not null
    or coalesce((auth.jwt()->>'is_anonymous')::boolean,false)
    or not exists(select 1 from auth.sessions s where s.id::text=auth.jwt()->>'session_id' and s.user_id=caller and (s.not_after is null or s.not_after>now()))
    or not exists(select 1 from auth.users where id=caller and (banned_until is null or banned_until<=now())) then
    raise exception 'Sign in to Launch first' using errcode='42501';
  end if;
  if p_action='create' then
    if p_hash is null or p_hash !~ '^[a-f0-9]{64}$' or p_name is null or length(btrim(p_name)) not between 1 and 80 then
      raise exception 'Invalid connection details' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('launch-mcp-connections:'||caller,0));
    if (select count(*) from public.launch_mcp_connections where user_id=caller and revoked_at is null and expires_at>now())>=10 then
      raise exception 'Revoke an existing connection before creating another' using errcode='22023';
    end if;
    insert into public.launch_mcp_connections(user_id,name,token_hash) values(caller,btrim(p_name),p_hash)
      returning jsonb_build_object('id',id,'name',name,'created_at',created_at,'expires_at',expires_at,'revoked_at',revoked_at) into result;
  elsif p_action='list' then
    select coalesce(jsonb_agg(row_data order by created_at desc),'[]'::jsonb) into result from (
      select created_at,jsonb_build_object('id',id,'name',name,'created_at',created_at,'expires_at',expires_at,'revoked_at',revoked_at) row_data
      from public.launch_mcp_connections where user_id=caller order by created_at desc limit 30
    ) c;
  elsif p_action='revoke' then
    update public.launch_mcp_connections set revoked_at=coalesce(revoked_at,now()) where id=p_id and user_id=caller;
    result:=jsonb_build_object('revoked',found);
  else raise exception 'Invalid connection action' using errcode='22023'; end if;
  return result;
end;
$$;
revoke all on function public.launch_mcp_manage_connection(text,text,text,uuid) from public,anon;
grant execute on function public.launch_mcp_manage_connection(text,text,text,uuid) to authenticated;

create function launch_mcp_private.product_snapshot(p_id uuid,p_owner uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('id',p.id,'name',p.name,'slug',p.slug,'tagline',p.tagline,
    'description',p.description,'website_url',p.domain_url,'status',p.status,'launch_date',p.launch_date,
    'category_slugs',coalesce((select jsonb_agg(slug order by slug) from (
      select trim(both '-' from regexp_replace(lower(c.name),'[^a-z0-9]+','-','g')) slug from public.product_category_map m
      join public.product_categories c on c.id=m.category_id where m.product_id=p.id) c),'[]'::jsonb),
    'icon_url',(select url from public.product_media where product_id=p.id and type='icon' order by id limit 1),
    'screenshot_urls',coalesce((select jsonb_agg(url order by id) from public.product_media where product_id=p.id and type='screenshot'),'[]'::jsonb),
    'edit_url','https://trylaunch.ai/submit?draft='||p.id)
  from public.products p where p.id=p_id and p.owner_id=p_owner;
$$;
revoke all on function launch_mcp_private.product_snapshot(uuid,uuid) from public,anon,authenticated;
grant usage on schema launch_mcp_private to service_role;
grant execute on function launch_mcp_private.product_snapshot(uuid,uuid) to service_role;

-- Narrow auth-schema check: service_role does not receive SELECT on auth.users.
create function launch_mcp_private.connection_owner(p_hash text)
returns uuid language sql stable security definer set search_path='' as $$
  select c.user_id from public.launch_mcp_connections c join auth.users u on u.id=c.user_id
  where c.token_hash=p_hash and c.revoked_at is null and c.expires_at>now()
    and (u.banned_until is null or u.banned_until<=now());
$$;
revoke all on function launch_mcp_private.connection_owner(text) from public,anon,authenticated;
grant execute on function launch_mcp_private.connection_owner(text) to service_role;

create function public.launch_mcp_account(p_hash text,p_tool text,p_args jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' set statement_timeout='8s' as $$
declare
  caller uuid; connection_id uuid; pid uuid; product public.products%rowtype;
  snapshot jsonb; result jsonb; patch jsonb; key text; value jsonb; cats text[];
  n int:=coalesce((p_args->>'limit')::int,10); off int:=coalesce((p_args->>'offset')::int,0);
  target timestamptz; day_start timestamptz; total_count int; free_count int; i int;
begin
  select c.user_id,c.id into caller,connection_id from public.launch_mcp_connections c
    where c.token_hash=p_hash and c.revoked_at is null and c.expires_at>now() for share of c;
  if caller is null or caller is distinct from launch_mcp_private.connection_owner(p_hash) then
    raise exception 'MCP connection expired or revoked' using errcode='28000'; end if;
  if p_tool='authenticate' then return jsonb_build_object('connected',true); end if;
  if p_args is null or jsonb_typeof(p_args)<>'object' or n not between 1 and 20 or off not between 0 and 500 then
    raise exception 'Invalid request arguments' using errcode='22023';
  end if;
  if p_tool='list_my_products' then
    select coalesce(jsonb_agg(row_data order by created_at desc,id),'[]'::jsonb) into result from (
      select p.id,p.created_at,jsonb_build_object('id',p.id,'name',p.name,'slug',p.slug,'status',p.status,'launch_date',p.launch_date,
        'edit_url','https://trylaunch.ai/submit?draft='||p.id) row_data from public.products p where p.owner_id=caller
      order by p.created_at desc,p.id limit n offset off
    ) s;
    return jsonb_build_object('items',result,'offset',off,'limit',n);
  end if;
  if p_tool not in ('get_my_product','create_draft','update_draft','submit_launch') then
    raise exception 'Unknown account tool' using errcode='22023';
  end if;
  pid:=(case when p_tool='create_draft' then p_args->>'request_id' else p_args->>'product_id' end)::uuid;
  if pid is null then raise exception 'Product ID is required' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('launch-mcp-product:'||pid,0));
  select * into product from public.products where id=pid and owner_id=caller for update;
  if p_tool='create_draft' and not found then
    if exists(select 1 from public.products where id=pid) then raise exception 'Product unavailable' using errcode='42501'; end if;
    insert into public.products(id,owner_id,name,slug,status,submission_type,submitted_by_user_id,original_submitter_id)
      values(pid,caller,'Untitled Product','draft-'||pid,'draft','founder',caller,caller) returning * into product;
  elsif not found then raise exception 'Product unavailable' using errcode='42501';
  elsif p_tool='create_draft' then
    snapshot:=launch_mcp_private.product_snapshot(pid,caller);
    return snapshot||jsonb_build_object('revision',md5(snapshot::text),'reused',true);
  end if;
  snapshot:=launch_mcp_private.product_snapshot(pid,caller);
  if p_tool='get_my_product' then return snapshot||jsonb_build_object('revision',md5(snapshot::text)); end if;
  if p_tool='submit_launch' and product.status<>'draft' then
    return jsonb_build_object('product_id',pid,'status',product.status,'launch_date',product.launch_date,'already_submitted',true);
  end if;
  if product.status<>'draft' then raise exception 'Only drafts can be edited through MCP' using errcode='22023'; end if;
  if p_tool<>'create_draft' and coalesce(p_args->>'expected_revision','')<>md5(snapshot::text) then
    raise exception 'Draft changed. Read get_my_product and confirm the latest revision before retrying' using errcode='40001';
  end if;
  if p_tool in ('create_draft','update_draft') then
    patch:=p_args->'fields';
    if patch is null or jsonb_typeof(patch)<>'object' then raise exception 'Draft fields required' using errcode='22023'; end if;
    for key,value in select * from jsonb_each(patch) loop
      if key not in ('name','slug','tagline','description','website_url','category_slugs','icon_url','screenshot_urls') then
        raise exception 'Unsupported draft field' using errcode='22023';
      end if;
      if key in ('category_slugs','screenshot_urls') then
        if jsonb_typeof(value)<>'array' or jsonb_array_length(value)>(case when key='category_slugs' then 3 else 10 end)
          or exists(select 1 from jsonb_array_elements(value) x where jsonb_typeof(x)<>'string') then
          raise exception 'Invalid draft list' using errcode='22023'; end if;
      elsif jsonb_typeof(value)<>'string' then raise exception 'Draft fields must be strings' using errcode='22023'; end if;
    end loop;
    if patch ? 'name' and length(btrim(patch->>'name')) not between 1 and 100
      or patch ? 'tagline' and length(patch->>'tagline')>200
      or patch ? 'description' and length(patch->>'description')>5000
      or patch ? 'slug' and (length(patch->>'slug') not between 1 and 100 or patch->>'slug' !~ '^[a-z0-9]+(-[a-z0-9]+)*$') then
      raise exception 'Invalid draft text' using errcode='22023'; end if;
    for key,value in select entry.key,entry.value from jsonb_each(patch) entry where entry.key in ('website_url','icon_url') loop
      if length(value#>>'{}')>(case when key='website_url' then 500 else 2000 end) or (value#>>'{}') !~ '^https://[^[:space:]@/?#]+([/?#][^[:space:]]*)?$' then
        raise exception 'Use a valid HTTPS URL without credentials' using errcode='22023'; end if;
    end loop;
    if patch ? 'screenshot_urls' and exists(select 1 from jsonb_array_elements_text(patch->'screenshot_urls') u
      where length(u)>2000 or u !~ '^https://[^[:space:]@/?#]+([/?#][^[:space:]]*)?$') then
      raise exception 'Invalid screenshot URL' using errcode='22023'; end if;
    update public.products set
      name=case when patch ? 'name' then btrim(patch->>'name') else name end,
      slug=coalesce(patch->>'slug',slug),tagline=coalesce(patch->>'tagline',tagline),
      description=coalesce(patch->>'description',description),domain_url=coalesce(patch->>'website_url',domain_url)
      where id=pid and owner_id=caller;
    if patch ? 'category_slugs' then
      select array_agg(distinct x) into cats from jsonb_array_elements_text(patch->'category_slugs') x;
      if exists(select 1 from unnest(cats) s where not exists(select 1 from public.product_categories c
        where trim(both '-' from regexp_replace(lower(c.name),'[^a-z0-9]+','-','g'))=s)) then
        raise exception 'Unknown category slug. Use list_categories first' using errcode='22023'; end if;
      delete from public.product_category_map where product_id=pid;
      insert into public.product_category_map(product_id,category_id) select pid,c.id from public.product_categories c
        where trim(both '-' from regexp_replace(lower(c.name),'[^a-z0-9]+','-','g'))=any(cats);
    end if;
    if patch ? 'icon_url' then
      delete from public.product_media where product_id=pid and type='icon';
      insert into public.product_media(product_id,type,url) values(pid,'icon',patch->>'icon_url');
    end if;
    if patch ? 'screenshot_urls' then
      delete from public.product_media where product_id=pid and type='screenshot';
      insert into public.product_media(product_id,type,url) select pid,'screenshot',u from jsonb_array_elements_text(patch->'screenshot_urls') u;
    end if;
    snapshot:=launch_mcp_private.product_snapshot(pid,caller);
    return snapshot||jsonb_build_object('revision',md5(snapshot::text));
  end if;
  if coalesce((p_args->>'confirm')::boolean,false) is not true then
    raise exception 'Explicit user confirmation is required before submission' using errcode='22023'; end if;
  if length(btrim(coalesce(product.name,''))) not between 1 and 100 or length(btrim(coalesce(product.tagline,''))) not between 1 and 200
    or length(btrim(coalesce(product.description,''))) not between 1 and 5000 or coalesce(product.domain_url,'') !~ '^https://[^[:space:]@/?#]+([/?#][^[:space:]]*)?$'
    or length(product.domain_url)>500 or product.slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(product.slug)>100
    or not exists(select 1 from public.product_category_map where product_id=pid)
    or (select count(*) from public.product_category_map where product_id=pid)>3
    or not exists(select 1 from public.product_media where product_id=pid and type='icon' and url ~ '^https://[^[:space:]@/?#]+([/?#][^[:space:]]*)?$') then
    raise exception 'Complete the name, tagline, description, website, category and icon before submitting' using errcode='22023'; end if;
  if coalesce(p_args->>'plan','') not in ('free','pro','grow') then raise exception 'Choose free, pro or grow' using errcode='22023'; end if;
  if p_args->>'plan'<>'free' or exists(select 1 from public.orders where product_id=pid and user_id=caller and plan<>'free') then
    return jsonb_build_object('product_id',pid,'status','browser_action_required','requested_plan',p_args->>'plan',
      'url','https://trylaunch.ai/submit?draft='||pid||'&step=4',
      'message','Continue in Launch to choose your plan and launch date. Existing payment or Pass entitlements and checkout are applied there. No paid access has been granted by MCP.');
  end if;
  -- Same free-queue rules as the existing submit flow: >=3 days, <=50 free / 100 total per day.
  perform pg_advisory_xact_lock(hashtextextended('launch-free-submission-queue',0));
  for i in 3..59 loop
    day_start:=((now() at time zone 'UTC')::date+i)::timestamp at time zone 'UTC';
    select count(*),count(*) filter(where not exists(select 1 from public.orders o where o.product_id=p.id and o.plan in ('join','skip','relaunch','grow')))
      into total_count,free_count from public.products p where p.status in ('scheduled','launched') and p.launch_date>=day_start and p.launch_date<day_start+interval '1 day';
    if total_count<100 and free_count<50 then target:=day_start+interval '1 minute'; exit; end if;
  end loop;
  if target is null then raise exception 'No free launch slots available. The draft is unchanged' using errcode='22023'; end if;
  insert into public.orders(user_id,product_id,plan,stripe_session_id) values(caller,pid,'free','mcp_free_'||pid);
  update public.products set status='scheduled',launch_date=target where id=pid and owner_id=caller;
  return jsonb_build_object('product_id',pid,'status','scheduled','plan','free','launch_date',target,
    'url','https://trylaunch.ai/launch/'||product.slug);
end;
$$;
revoke all on function public.launch_mcp_account(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.launch_mcp_account(text,text,jsonb) to service_role;
