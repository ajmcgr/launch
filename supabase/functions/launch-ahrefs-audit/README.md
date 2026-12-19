# Launch Ahrefs audit reader

Read-only, server-to-server reporting for trylaunch.ai. No frontend, scheduled job,
page mutations, indexing changes, email, or outreach.

Deploy only to Supabase project `gzpypxgdkxdynovploxn`. The handler refuses any other
project URL. Configure `AHREFS_API_KEY` through Supabase secrets, never source.

Gateway JWT verification is disabled because the handler authenticates the exact
server-side `SUPABASE_SERVICE_ROLE_KEY` itself. Public keys and normal user JWTs are
rejected before making any upstream request. Do not expose server keys in a browser.

Send authenticated POST JSON with one report name: `usage`, `rating`, `backlinks`,
`metrics`, `keywords`, `pages`, `broken`, or `ai`. An optional ISO `date` accepts
yesterday through the last 90 days. Broken backlinks are a current snapshot and
return a null data date. Targets, API paths, filters and row limits are not public
parameters and cannot be overridden.

`usage` only calls Ahrefs' free limits endpoint. Each other report first checks a
finite quota and refuses insufficient allowance. Per-request maximum estimated
costs are 50, 50, 100, 480, 140, 140 and 150 units respectively (1110 total).
These are request bounds, not a durable monthly spending limit. Consumption is
returned from Ahrefs' actual-cost response headers. No automatic retries.

Warm-isolate results cache for 24 hours and concurrent identical requests share a
promise. This is not a cross-region or persistent cache: retain private report
files and reuse them instead of invoking again. Keep account-level unit caps in
Ahrefs. No billing settings are changed by this function.

Run regression tests from the repository root:

```sh
node --test tests/launch-ahrefs-audit.test.mjs
```

Never commit private reports, API usage exports, invocation credentials or keys.
Successful fetches are not proof of improved rankings. Measure changes separately
against Search Console and qualified conversions.
