-- Pro and Grow share Launch's paid Pro fulfilment; other plans are not eligible.
create or replace function public.launch_x_pro_eligible(p_product_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.products p
    where p.id = p_product_id and p.status = 'launched'
      and exists (select 1 from public.orders o
        where o.product_id = p.id and o.plan in ('skip', 'grow'))
  );
$$;
revoke all on function public.launch_x_pro_eligible(uuid) from public, anon, authenticated;
grant execute on function public.launch_x_pro_eligible(uuid) to service_role;

create or replace function public.enqueue_launch_x_post() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'launched' and public.launch_x_pro_eligible(new.id)
    and not exists (select 1 from public.product_analytics
      where product_id = new.id and event_type = 'launch_tweet_posted_trylaunchai') then
    insert into public.launch_x_post_queue (product_id) values (new.id)
    on conflict (product_id) do update set status = 'queued', next_attempt_at = now(), last_error = null
    where launch_x_post_queue.status = 'skipped'
      and launch_x_post_queue.last_error = 'Not a Pro launch'
      and launch_x_post_queue.x_post_id is null;
  end if;
  return new;
end;
$$;
revoke all on function public.enqueue_launch_x_post() from public, anon, authenticated;

-- Checkout fulfilment can write the paid order after publishing the product.
create or replace function public.enqueue_launch_x_pro_order() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.plan in ('skip', 'grow') and public.launch_x_pro_eligible(new.product_id)
    and not exists (select 1 from public.product_analytics
      where product_id = new.product_id and event_type = 'launch_tweet_posted_trylaunchai') then
    insert into public.launch_x_post_queue (product_id) values (new.product_id)
    on conflict (product_id) do update set status = 'queued', next_attempt_at = now(), last_error = null
    where launch_x_post_queue.status = 'skipped'
      and launch_x_post_queue.last_error = 'Not a Pro launch'
      and launch_x_post_queue.x_post_id is null;
  end if;
  return new;
end;
$$;
revoke all on function public.enqueue_launch_x_pro_order() from public, anon, authenticated;
create trigger enqueue_launch_x_pro_order after insert or update of plan, product_id on public.orders
for each row execute function public.enqueue_launch_x_pro_order();

create or replace function public.claim_launch_x_post() returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  control public.launch_x_post_control%rowtype;
  job public.launch_x_post_queue%rowtype;
begin
  select * into control from public.launch_x_post_control where singleton for update skip locked;
  if not found or not control.enabled or control.next_post_at > now() then return null; end if;

  update public.launch_x_post_queue set status = 'review',
    last_error = 'Posting timed out; check X before retrying'
  where status = 'posting' and claimed_at < now() - interval '10 minutes';
  if exists (select 1 from public.launch_x_post_queue where status = 'posting') then return null; end if;

  update public.launch_x_post_queue q set status = 'skipped', last_error = 'Not a Pro launch'
  where q.status = 'queued' and not public.launch_x_pro_eligible(q.product_id);

  select q.* into job from public.launch_x_post_queue q
  where q.status = 'queued' and q.next_attempt_at <= now()
    and public.launch_x_pro_eligible(q.product_id)
    and q.x_post_id is null
    and not exists (select 1 from public.product_analytics a
      where a.product_id = q.product_id and a.event_type = 'launch_tweet_posted_trylaunchai')
  order by q.enqueued_at, q.product_id limit 1 for update skip locked;
  if not found then return null; end if;
  update public.launch_x_post_queue
  set status = 'posting', claimed_at = now(), attempt_id = gen_random_uuid(), attempts = attempts + 1
  where product_id = job.product_id returning * into job;
  update public.launch_x_post_control set next_post_at = now() + interval '1 day' where singleton;
  return to_jsonb(job);
end;
$$;

create or replace function public.finish_launch_x_post(p_attempt_id uuid, p_status text,
  p_post_id text default null, p_error text default null) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare job public.launch_x_post_queue%rowtype;
begin
  if p_status not in ('queued','posted','review','failed','skipped') then
    raise exception 'Invalid post result';
  end if;
  select * into job from public.launch_x_post_queue
  where attempt_id = p_attempt_id and status = 'posting' for update;
  if not found then return false; end if;
  update public.launch_x_post_queue set
    status = case when p_status = 'queued' and attempts >= 5 then 'failed' else p_status end,
    next_attempt_at = now() + interval '1 hour',
    posted_at = case when p_status = 'posted' then now() else null end,
    x_post_id = left(p_post_id, 100), last_error = left(p_error, 500)
  where product_id = job.product_id;
  if p_status = 'queued' and p_error like 'X API error [402]:%' then
    update public.launch_x_post_control set enabled = false where singleton;
  end if;
  return true;
end;
$$;
revoke all on function public.claim_launch_x_post(), public.finish_launch_x_post(uuid,text,text,text)
from public, anon, authenticated;
grant execute on function public.claim_launch_x_post(), public.finish_launch_x_post(uuid,text,text,text)
to service_role;

-- X 402 is an explicit rejection, unlike a timeout or unknown result.
-- Recover only existing Pro jobs with no evidence of a successful announcement.
update public.launch_x_post_queue q set status = 'queued', next_attempt_at = now(),
  last_error = null, attempt_id = null, claimed_at = null
where q.status = 'review' and q.last_error like 'X API error [402]:%'
  and q.x_post_id is null and public.launch_x_pro_eligible(q.product_id)
  and not exists (select 1 from public.product_analytics a
    where a.product_id = q.product_id and a.event_type = 'launch_tweet_posted_trylaunchai');

update public.launch_x_post_queue q set status = 'skipped', last_error = 'Not a Pro launch'
where q.status = 'queued' and not public.launch_x_pro_eligible(q.product_id);
