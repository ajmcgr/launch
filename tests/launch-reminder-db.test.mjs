import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const exec = promisify(execFile);
const pgBin = process.env.PG_TEST_BIN;

test('real Postgres reminder claims, concurrency, limits, preferences and permissions', { skip: !pgBin }, async t => {
  const dir = await mkdtemp('/private/tmp/launch-reminder-pg-');
  const data = `${dir}/data`;
  let started = false;
  const env = { ...process.env, PGHOST: dir, PGPORT: '55473', PGDATABASE: 'postgres' };
  const sql = async query => (await exec(`${pgBin}/psql`, ['-XAt', '-v', 'ON_ERROR_STOP=1', '-c', query], { env })).stdout.trim();
  try {
    execFileSync(`${pgBin}/initdb`, ['-D', data, '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
    execFileSync(`${pgBin}/pg_ctl`, ['-D', data, '-l', `${dir}/server.log`, '-o', `-h '' -k ${dir} -p 55473`, '-w', 'start'], { stdio: 'ignore' });
    started = true;
    await sql(`create role anon; create role authenticated; create role service_role bypassrls;
      create table public.users(id uuid primary key, email_notifications_enabled boolean default true, notify_on_launch boolean default true);
      create table public.products(id uuid primary key, owner_id uuid references public.users(id), status text, launch_date timestamptz);
      grant usage on schema public to anon, authenticated, service_role;
      grant select on public.products, public.users to service_role;`);
    const migration = await readFile(new URL('../supabase/migrations/20261214065005_deduplicate_launch_reminders.sql', import.meta.url), 'utf8');
    await sql(migration);
    const makeUser = async (prefs = 'true, true') => {
      const user = randomUUID();
      await sql(`insert into public.users values ('${user}', ${prefs})`);
      return user;
    };
    const makeProduct = async user => {
      const product = randomUUID();
      await sql(`insert into public.products values ('${product}','${user}','scheduled',date_trunc('day',now() at time zone 'UTC') at time zone 'UTC' + interval '1 day 12 hours')`);
      return product;
    };
    const claim = product => sql(`set role service_role; select public.claim_launch_reminder('${product}',(select launch_date from public.products where id='${product}'))`);

    await t.test('concurrent requests for the same launch acquire exactly one claim', async () => {
      const product = await makeProduct(await makeUser());
      const claims = await Promise.all(Array.from({ length: 8 }, () => claim(product)));
      assert.equal(claims.filter(s => s.includes('idempotency_key')).length, 1);
    });
    await t.test('different launches for one recipient are serialized to one per 24 hours', async () => {
      const user = await makeUser();
      const products = await Promise.all(Array.from({ length: 8 }, () => makeProduct(user)));
      const claims = await Promise.all(products.map(claim));
      assert.equal(claims.filter(s => s.includes('idempotency_key')).length, 1);
    });
    await t.test('a different recipient can still receive their reminder', async () => {
      assert.match(await claim(await makeProduct(await makeUser())), /idempotency_key/);
    });
    await t.test('global and launch-specific opt-outs and stale launches cannot claim', async () => {
      for (const prefs of ['false, true', 'true, false']) {
        const product = await makeProduct(await makeUser(prefs));
        assert.doesNotMatch(await claim(product), /idempotency_key/);
      }
      const product = await makeProduct(await makeUser());
      await sql(`update public.products set status='launched' where id='${product}'`);
      assert.doesNotMatch(await claim(product), /idempotency_key/);
    });
    await t.test('retries keep the same provider key, respect backoff and stop before 24h', async () => {
      const product = await makeProduct(await makeUser());
      const first = JSON.parse((await claim(product)).split('\n').at(-1));
      await sql(`set role service_role; select public.finish_launch_reminder('${first.attempt_token}', false)`);
      assert.doesNotMatch(await claim(product), /idempotency_key/);
      await sql(`update public.launch_reminder_deliveries set last_attempt_at=now()-interval '6 minutes' where id='${first.id}'`);
      const retry = JSON.parse((await claim(product)).split('\n').at(-1));
      assert.equal(retry.idempotency_key, first.idempotency_key);
      assert.notEqual(retry.attempt_token, first.attempt_token);
      assert.equal(await sql(`select public.finish_launch_reminder('${first.attempt_token}',true,'stale-result')`), 'f');
      await sql(`update public.launch_reminder_deliveries set first_claimed_at=now()-interval '23 hours 1 minute',last_attempt_at=now()-interval '6 minutes',lease_until=null where id='${first.id}'`);
      assert.doesNotMatch(await claim(product), /idempotency_key/);
    });
    await t.test('sent and rollout-suppressed events never claim again', async () => {
      for (const status of ['sent', 'suppressed']) {
        const product = await makeProduct(await makeUser());
        const delivery = JSON.parse((await claim(product)).split('\n').at(-1));
        await sql(`update public.launch_reminder_deliveries set status='${status}',first_claimed_at=now()-interval '2 days',lease_until=null where id='${delivery.id}'`);
        assert.doesNotMatch(await claim(product), /idempotency_key/);
      }
    });
    await t.test('recipient window expires after 24h and a reschedule remains rate-limited', async () => {
      const user = await makeUser();
      const first = await makeProduct(user), next = await makeProduct(user);
      const delivery = JSON.parse((await claim(first)).split('\n').at(-1));
      await sql(`update public.products set launch_date=launch_date+interval '1 minute' where id='${first}'`);
      assert.doesNotMatch(await claim(first), /idempotency_key/);
      await sql(`update public.launch_reminder_deliveries set status='sent',first_claimed_at=now()-interval '25 hours',last_attempt_at=now()-interval '25 hours',sent_at=now()-interval '25 hours',lease_until=null where id='${delivery.id}'`);
      assert.match(await claim(next), /idempotency_key/);
    });
    await t.test('a delayed success reserves 24 hours from actual delivery, not initial claim', async () => {
      const user = await makeUser();
      const product = await makeProduct(user), next = await makeProduct(user);
      const delivery = JSON.parse((await claim(product)).split('\n').at(-1));
      await sql(`update public.launch_reminder_deliveries set status='sent',first_claimed_at=now()-interval '25 hours',last_attempt_at=now()-interval '3 hours',sent_at=now(),lease_until=null where id='${delivery.id}'`);
      assert.doesNotMatch(await claim(next), /idempotency_key/);
    });
    await t.test('three failed attempts exhaust the retry budget', async () => {
      const product = await makeProduct(await makeUser());
      for (let i = 0; i < 3; i++) {
        const delivery = JSON.parse((await claim(product)).split('\n').at(-1));
        await sql(`select public.finish_launch_reminder('${delivery.attempt_token}',false); update public.launch_reminder_deliveries set last_attempt_at=now()-interval '6 minutes' where id='${delivery.id}'`);
      }
      assert.doesNotMatch(await claim(product), /idempotency_key/);
    });
    await t.test('anonymous and signed-in users cannot read or mutate the ledger or call RPCs', async () => {
      for (const role of ['anon', 'authenticated']) {
        assert.equal(await sql(`select has_table_privilege('${role}','public.launch_reminder_deliveries','select') or has_table_privilege('${role}','public.launch_reminder_deliveries','insert') or has_function_privilege('${role}','public.claim_launch_reminder(uuid,timestamptz)','execute') or has_function_privilege('${role}','public.finish_launch_reminder(uuid,boolean,text)','execute')`), 'f');
      }
      assert.equal(await sql(`select relrowsecurity from pg_class where oid='public.launch_reminder_deliveries'::regclass`), 't');
    });
  } finally {
    if (started) execFileSync(`${pgBin}/pg_ctl`, ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    await rm(dir, { recursive: true, force: true });
  }
});
