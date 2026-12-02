const PROJECT_URL = 'https://gzpypxgdkxdynovploxn.supabase.co';
const TARGET = 'trylaunch.ai/';
const API = 'https://api.ahrefs.com/v3/';
const TTL = 24 * 60 * 60 * 1000;

type Report = { path: string; params: Record<string, string>; maxUnits: number };
const reports: Record<string, Report> = {
  rating: { path: 'site-explorer/domain-rating', params: {}, maxUnits: 50 },
  backlinks: { path: 'site-explorer/backlinks-stats', params: { mode: 'subdomains' }, maxUnits: 50 },
  metrics: { path: 'site-explorer/metrics', params: { mode: 'subdomains', traffic_mode: 'adaptive' }, maxUnits: 100 },
  keywords: {
    path: 'site-explorer/organic-keywords', maxUnits: 480,
    params: { mode: 'subdomains', traffic_mode: 'adaptive', limit: '20', order_by: 'volume:desc',
      select: 'keyword,keyword_country,best_position,best_position_url,volume,keyword_difficulty' },
  },
  pages: {
    path: 'site-explorer/top-pages', maxUnits: 140,
    params: { mode: 'subdomains', traffic_mode: 'adaptive', limit: '10', order_by: 'sum_traffic:desc',
      select: 'url,sum_traffic,keywords,top_keyword,top_keyword_best_position' },
  },
  broken: {
    path: 'site-explorer/broken-backlinks', maxUnits: 140,
    params: { mode: 'subdomains', limit: '20', aggregation: '1_per_domain', order_by: 'domain_rating_source:desc',
      select: 'url_from,url_to,http_code_target,domain_rating_source,anchor,is_dofollow,is_spam' },
  },
  ai: {
    path: 'site-explorer/ai-responses-count', maxUnits: 150,
    params: { mode: 'subdomains', select: 'all_platforms,chatgpt,google_ai_overviews,google_ai_overviews_keywords,google_ai_mode,google_ai_mode_keywords,gemini,perplexity,copilot,grok' },
  },
};

type Result = { data: unknown; usage: Record<string, string | null>; fetched_at: string };
const cache = new Map<string, { expires: number; result: Result }>();
const pending = new Map<string, Promise<Result>>();

class AuditError extends Error {
  constructor(public status: number, public code: string, public detail?: string) { super(code); }
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
}

async function authorized(req: Request): Promise<boolean> {
  const expected = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  const supplied = (req.headers.get('authorization') || '').replace(/^Bearer /, '').trim();
  if (!expected || !supplied) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([expected, supplied].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < x.length; i++) difference |= x[i] ^ y[i];
  return difference === 0;
}

async function requestAhrefs(path: string, params: Record<string, string>, key: string): Promise<Result> {
  const url = new URL(path, API);
  url.search = new URLSearchParams({ ...params, output: 'json' }).toString();
  const response = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    const raw = (await response.text()).split(key).join('[redacted]').replace(/sb_secret_[\w-]+/g, '[redacted]');
    throw new AuditError(502, `ahrefs_http_${response.status}`, raw.slice(0, 600));
  }
  const data = await response.json();
  if (!data || typeof data !== 'object' || data.error) throw new AuditError(502, 'invalid_ahrefs_response');
  return { data, fetched_at: new Date().toISOString(), usage: Object.fromEntries([
    'x-api-rows', 'x-api-units-cost-row', 'x-api-units-cost-total', 'x-api-units-cost-total-actual', 'x-api-cache',
  ].map(name => [name, response.headers.get(name)])) };
}

function checkAllowance(data: unknown, required: number) {
  const usage = (data as { limits_and_usage?: Record<string, unknown> }).limits_and_usage;
  if (!usage) throw new AuditError(502, 'invalid_usage_response');
  const remaining: number[] = [];
  for (const [limit, used] of [['units_limit_api_key', 'units_usage_api_key'], ['units_limit_workspace', 'units_usage_workspace']]) {
    if (typeof usage[limit] === 'number' && typeof usage[used] === 'number') {
      remaining.push((usage[limit] as number) - (usage[used] as number));
    }
  }
  // Do not assume that an unknown or unlimited allowance authorizes unbounded spending.
  if (!remaining.length) throw new AuditError(409, 'finite_api_allowance_required');
  if (Math.min(...remaining) < required) throw new AuditError(409, 'insufficient_api_units');
}

function reportDate(value: unknown): string {
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (value === undefined) return yesterday;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AuditError(400, 'invalid_date');
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value || value > yesterday || time < Date.now() - 91 * 86400000) {
    throw new AuditError(400, 'date_out_of_range');
  }
  return value;
}

Deno.serve(async (req: Request) => {
  try {
    if (Deno.env.get('SUPABASE_URL') !== PROJECT_URL) return json({ error: 'wrong_supabase_project' }, 503);
    if (!await authorized(req)) return json({ error: 'unauthorized' }, 401);
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const text = await req.text();
    if (text.length > 1024) return json({ error: 'request_too_large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'invalid_json' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(name => !['report', 'date'].includes(name))) {
      return json({ error: 'invalid_request' }, 400);
    }
    const name = body.report;
    if (name !== 'usage' && (typeof name !== 'string' || !Object.hasOwn(reports, name))) return json({ error: 'unknown_report' }, 400);
    const key = (Deno.env.get('AHREFS_API_KEY') || '').trim();
    if (!key) return json({ error: 'ahrefs_key_not_configured' }, 503);
    if (name === 'usage') return json({ report: name, target: TARGET, ...await requestAhrefs('subscription-info/limits-and-usage', {}, key) });
    const date = reportDate(body.date);
    const cacheKey = `${name}:${date}`;
    const cached = cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return json({ report: name, target: TARGET, date: name === 'broken' ? null : date, cached: true, ...cached.result });
    let work = pending.get(cacheKey);
    if (!work) {
      work = (async () => {
        const spec = reports[name];
        const quota = await requestAhrefs('subscription-info/limits-and-usage', {}, key);
        checkAllowance(quota.data, spec.maxUnits);
        const params = { ...spec.params, target: TARGET, ...(name === 'broken' ? {} : { date }) };
        const result = await requestAhrefs(spec.path, params, key);
        // Warm-isolate cache only; callers should persist private reports for durable reuse.
        for (const [key, entry] of cache) if (entry.expires <= Date.now()) cache.delete(key);
        cache.set(cacheKey, { expires: Date.now() + TTL, result });
        return result;
      })();
      pending.set(cacheKey, work);
      work.finally(() => pending.delete(cacheKey)).catch(() => {});
    }
    return json({ report: name, target: TARGET, date: name === 'broken' ? null : date, cached: false, ...await work });
  } catch (error) {
    if (error instanceof AuditError) return json({ error: error.code, ...(error.detail ? { detail: error.detail } : {}) }, error.status);
    return json({ error: 'ahrefs_request_failed' }, 502);
  }
});
