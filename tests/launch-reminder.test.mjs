import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = await readFile(new URL('../supabase/functions/launch-scheduler/index.ts', import.meta.url), 'utf8');
const compiled = stripTypeScriptTypes(source.replace(/^import .*;\n/gm, ''));
const product = { id: 'product-test', launch_date: '2026-12-15T08:00:00Z' };
const payload = { to: ['test@example.test'], subject: 'Reminder', html: '<p>Launch</p>' };

function harness({ apiKey = 'test-provider-key', claimError = null, fetchImpl, finishError = null } = {}) {
  let state = 'new';
  const sends = [], calls = [];
  const claim = { id: 'delivery-test', attempt_token: 'attempt-test', idempotency_key: 'launch-reminder/delivery-test' };
  const admin = {
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === 'claim_launch_reminder') {
        if (claimError) return { error: claimError };
        if (state !== 'new') return { data: null };
        state = 'sending';
        return { data: claim };
      }
      assert.equal(name, 'finish_launch_reminder');
      if (finishError) return { error: finishError };
      state = args.p_succeeded ? 'sent' : 'failed';
      return { data: true };
    },
  };
  const context = {
    Deno: { env: { get: () => apiKey }, serve() {} },
    console: { log() {}, error() {} }, AbortSignal,
    fetch: async (url, options) => {
      sends.push({ url, options });
      return fetchImpl ? fetchImpl(url, options) : new Response(JSON.stringify({ id: 'provider-test' }), { status: 200 });
    },
  };
  vm.createContext(context);
  vm.runInContext(compiled, context);
  return {
    sends, calls, claim,
    retry() { state = 'new'; },
    send: () => context.sendLaunchReminderOnce(admin, product, payload),
  };
}

test('eight repeat runs send only one reminder', async () => {
  const app = harness();
  for (let i = 0; i < 8; i++) await app.send();
  assert.equal(app.sends.length, 1);
  assert.equal(app.sends[0].options.headers['Idempotency-Key'], app.claim.idempotency_key);
  assert.equal(app.calls[0].args.p_product_id, product.id);
  assert.equal(app.calls[0].args.p_launch_date, product.launch_date);
});

test('overlapping runs must acquire an atomic claim before sending', async () => {
  const app = harness();
  const results = await Promise.all(Array.from({ length: 8 }, () => app.send()));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(app.sends.length, 1);
});

test('database verification failure and missing provider configuration fail closed', async () => {
  for (const config of [{ claimError: { code: 'unavailable' } }, { apiKey: '' }]) {
    const app = harness(config);
    assert.equal(await app.send(), false);
    assert.equal(app.sends.length, 0);
  }
});

test('provider failure and malformed success are not recorded as sent', async () => {
  for (const response of [new Response('{}', { status: 429 }), new Response('{}', { status: 200 })]) {
    const app = harness({ fetchImpl: async () => response });
    assert.equal(await app.send(), false);
    assert.equal(app.calls.at(-1).args.p_succeeded, false);
    assert.equal(app.calls.at(-1).args.p_provider_message_id, null);
  }
});

test('timeout after acceptance retries with the same provider key and body', async () => {
  const accepted = new Set();
  let calls = 0;
  const app = harness({ fetchImpl: async (_url, options) => {
    accepted.add(options.headers['Idempotency-Key']);
    if (++calls === 1) throw new Error('connection lost after provider accepted');
    return new Response(JSON.stringify({ id: 'same-provider-message' }), { status: 200 });
  } });
  assert.equal(await app.send(), false);
  app.retry();
  assert.equal(await app.send(), true);
  assert.equal(accepted.size, 1);
  assert.equal(app.sends[0].options.body, app.sends[1].options.body);
});

test('failed result recording cannot discard the database claim', async () => {
  const app = harness({ finishError: { code: 'unavailable' } });
  await app.send();
  await app.send();
  assert.equal(app.sends.length, 1);
});

test('only the tomorrow-reminder path uses the new sender', () => {
  assert.match(source, /await resend\.emails\.send\(\{[\s\S]*subject: `.*You're live on Launch!/);
  assert.match(source, /const reminderSent = await sendLaunchReminderOnce\(supabaseAdmin, product, \{/);
  assert.match(source, /if \(reminderSent\) console\.log\(`24h reminder email sent/);
});
