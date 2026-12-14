create table public.launch_reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  launch_date timestamptz not null,
  status text not null check (status in ('sending', 'sent', 'failed', 'suppressed')),
  first_claimed_at timestamptz not null default now(),
  last_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  attempt_token uuid,
  attempts integer not null default 0 check (attempts between 0 and 3),
  sent_at timestamptz,
  provider_message_id text,
  unique (product_id, launch_date)
);

create index launch_reminder_recipient_window
  on public.launch_reminder_deliveries (user_id, (greatest(last_attempt_at, sent_at)) desc);
alter table public.launch_reminder_deliveries enable row level security;
revoke all on public.launch_reminder_deliveries from public, anon, authenticated;
grant select, insert, update on public.launch_reminder_deliveries to service_role;
create policy launch_reminder_service_only on public.launch_reminder_deliveries
  for all to service_role using (true) with check (true);

create function public.claim_launch_reminder(p_product_id uuid, p_launch_date timestamptz)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  recipient uuid;
  delivery public.launch_reminder_deliveries%rowtype;
begin
  select p.owner_id into recipient
  from public.products p join public.users u on u.id = p.owner_id
  where p.id = p_product_id and p.launch_date = p_launch_date
    and p.status = 'scheduled'
    and (p.launch_date at time zone 'UTC')::date =
      (now() at time zone 'UTC')::date + 1
    and u.email_notifications_enabled is true and u.notify_on_launch is true;
  if not found then return null; end if;

  -- Serialize different products for the same inbox, not just the same launch.
  perform pg_advisory_xact_lock(hashtextextended('launch-reminder:' || recipient::text, 0));
  select * into delivery from public.launch_reminder_deliveries
  where product_id = p_product_id and launch_date = p_launch_date for update;

  if found then
    if delivery.user_id <> recipient or delivery.status in ('sent', 'suppressed')
      or delivery.attempts >= 3 or delivery.lease_until > now()
      or delivery.last_attempt_at > now() - interval '5 minutes'
      -- Resend retains idempotency keys for 24 hours. Never retry beyond that window.
      or delivery.first_claimed_at < now() - interval '23 hours' then
      return null;
    end if;
  else
    if exists (
      select 1 from public.launch_reminder_deliveries
      where user_id = recipient
        and greatest(last_attempt_at, sent_at) > now() - interval '24 hours'
    ) then return null; end if;

    insert into public.launch_reminder_deliveries (product_id, user_id, launch_date, status)
    values (p_product_id, recipient, p_launch_date, 'sending') returning * into delivery;
  end if;

  update public.launch_reminder_deliveries set status = 'sending',
    attempt_token = gen_random_uuid(), attempts = attempts + 1,
    last_attempt_at = now(), lease_until = now() + interval '2 minutes'
  where id = delivery.id returning * into delivery;
  return jsonb_build_object('id', delivery.id, 'attempt_token', delivery.attempt_token,
    'idempotency_key', 'launch-reminder/' || delivery.id::text);
end;
$$;

create function public.finish_launch_reminder(
  p_attempt_token uuid, p_succeeded boolean, p_provider_message_id text default null
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_succeeded and nullif(p_provider_message_id, '') is null then
    raise exception 'Successful delivery requires a provider message ID';
  end if;
  update public.launch_reminder_deliveries set
    status = case when p_succeeded then 'sent' else 'failed' end,
    lease_until = null,
    sent_at = case when p_succeeded then now() else null end,
    provider_message_id = case when p_succeeded then left(p_provider_message_id, 200) else null end
  where attempt_token = p_attempt_token and status = 'sending';
  return found;
end;
$$;

revoke all on function public.claim_launch_reminder(uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.finish_launch_reminder(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.claim_launch_reminder(uuid, timestamptz) to service_role;
grant execute on function public.finish_launch_reminder(uuid, boolean, text) to service_role;

-- The old sender has no reliable ledger. Avoid another email to today's cohort
-- during the rollout, without pretending these historical sends were confirmed.
insert into public.launch_reminder_deliveries
  (product_id, user_id, launch_date, status)
select id, owner_id, launch_date, 'suppressed' from public.products
where status = 'scheduled'
  and (launch_date at time zone 'UTC')::date = (now() at time zone 'UTC')::date + 1;
