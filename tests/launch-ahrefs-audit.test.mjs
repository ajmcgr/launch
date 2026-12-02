import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../supabase/functions/launch-ahrefs-audit/index.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
assert.equal(compiled.diagnostics?.length || 0, 0);

function harness({ env = {}, quota = 10000, failure, deferred = false } = {}) {
  let handler, release;
  const calls = [];
  const block = new Promise(resolve => { release = resolve; });
  vm.runInNewContext(compiled.outputText, {
    exports: {}, Response, Request, URL, URLSearchParams, AbortSignal, TextEncoder, crypto,
    Deno: { env: { get: name => ({ SUPABASE_URL: 'https://gzpypxgdkxdynovploxn.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'server-only', AHREFS_API_KEY: 'test-ahrefs', ...env })[name] }, serve: fn => { handler = fn; } },
    fetch: async (url, options) => {
      calls.push({ url: String(url), options });
      if (failure) return new Response(failure, { status: 403 });
      if (String(url).includes('limits-and-usage')) return Response.json({ limits_and_usage: { units_limit_api_key: quota, units_usage_api_key: 0, units_limit_workspace: null, units_usage_workspace: null } });
      if (deferred) await block;
      return Response.json({ data: 'measured' }, { headers: { 'x-api-units-cost-total-actual': '50' } });
    },
  });
  return { calls, release, invoke: (body = { report: 'usage' }, auth = 'server-only', method = 'POST') => handler(new Request('https://local.test', {
    method, headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), 'Content-Type': 'application/json' },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  })) };
}

test('rejects anonymous and normal user requests without spending units', async () => {
  for (const auth of ['', 'user-jwt', '']) {
    const h = harness();
    assert.equal((await h.invoke(undefined, auth)).status, 401);
    assert.equal(h.calls.length, 0);
  }
});
test('refuses cross-project deployments before fetching', async () => {
  const h = harness({ env: { SUPABASE_URL: 'https://rocket.test' } });
  assert.equal((await h.invoke()).status, 503);
  assert.equal(h.calls.length, 0);
});
test('usage only calls the free endpoint and never returns the API key', async () => {
  const h = harness();
  const response = await h.invoke();
  assert.equal(response.status, 200);
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].url, /subscription-info\/limits-and-usage/);
  assert.doesNotMatch(await response.text(), /test-ahrefs|server-only/);
});
test('rejects unknown reports, targets, dates, malformed and oversized bodies', async () => {
  for (const body of [{ report: 'constructor' }, { report: '__proto__' }, { report: 'rating', target: 'other.test' }, { report: 'rating', date: '2026-02-30' }, { report: 'rating', date: '2099-01-01' }, 'invalid', 'x'.repeat(1025)]) {
    const h = harness();
    assert.ok((await h.invoke(body)).status >= 400);
    assert.equal(h.calls.length, 0);
  }
});
test('fails closed with missing key or unknown quota', async () => {
  const missing = harness({ env: { AHREFS_API_KEY: '' } });
  assert.equal((await missing.invoke()).status, 503);
  assert.equal(missing.calls.length, 0);
  const unknown = harness({ quota: null });
  assert.equal((await unknown.invoke({ report: 'rating' })).status, 409);
  assert.equal(unknown.calls.length, 1);
});
test('checks allowance before paid reports', async () => {
  const h = harness({ quota: 49 });
  assert.equal((await h.invoke({ report: 'rating' })).status, 409);
  assert.equal(h.calls.length, 1);
});
test('caches a report and fixes the target, date and maximum rows', async () => {
  const h = harness();
  assert.equal((await h.invoke({ report: 'keywords' })).status, 200);
  const result = await (await h.invoke({ report: 'keywords' })).json();
  assert.equal(result.cached, true);
  assert.equal(h.calls.length, 2);
  const url = new URL(h.calls[1].url);
  assert.equal(url.searchParams.get('target'), 'trylaunch.ai/');
  assert.equal(url.searchParams.get('limit'), '20');
  assert.equal(url.hostname, 'api.ahrefs.com');
});
test('deduplicates concurrent requests in one isolate', async () => {
  const h = harness({ deferred: true });
  const first = h.invoke({ report: 'rating' });
  const second = h.invoke({ report: 'rating' });
  await new Promise(resolve => setTimeout(resolve, 30));
  h.release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  assert.equal(h.calls.length, 2);
});
test('does not retry upstream errors or echo secrets', async () => {
  const h = harness({ failure: 'Bad token test-ahrefs' });
  const result = await h.invoke();
  assert.equal(result.status, 502);
  assert.doesNotMatch(await result.text(), /test-ahrefs/);
  assert.equal(h.calls.length, 1);
});
test('rejects GET rather than spending units', async () => {
  const h = harness();
  assert.equal((await h.invoke(undefined, 'server-only', 'GET')).status, 405);
  assert.equal(h.calls.length, 0);
});
