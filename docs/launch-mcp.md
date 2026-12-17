# Launch public MCP beta

Setup page: `https://trylaunch.ai/mcp` (frontend publication required).
This is a human-readable connection guide, not a proxy or MCP protocol endpoint.
It documents the current read-only capabilities and offers a browser-initiated
connection test. It does not connect accounts or enable write tools.

Endpoint: `https://gzpypxgdkxdynovploxn.supabase.co/functions/v1/mcp`

Connect using an MCP client that supports remote Streamable HTTP servers. No API
key, Launch account, browser cookies or OAuth connection is required. This uses
Launch's existing Supabase project, not Supabase's administrative MCP service.

## Tools

| Tool | Public data |
| --- | --- |
| `search_products` | Search product names/taglines; filter by category/technology slug |
| `get_product` | Current product slug, description, makers, ratings and net votes |
| `list_launches` | Newest launches within inclusive UTC dates |
| `get_rankings` | Current net votes within a day/week/month/all launch-date cohort |
| `list_categories` | Category slugs and launched-product counts |
| `list_technologies` | Technology slugs and launched-product counts |
| `list_collections` | Explicitly public, nonempty community collections |
| `get_collection` | Public collection and its launched products |
| `get_maker` | Public maker profile and launched products |

List tools accept `limit` (1–20, default 10) and `offset` (0–500, default 0).
Use returned `has_more` for pagination and narrow searches beyond the offset
ceiling. Launch date ranges are at most 366 days. Rankings are explicitly current,
provisional standings, not historical vote snapshots or confirmed awards. Star
ratings are separate from net upvotes. Results include canonical Launch links.

## Safety and limits

- Only products already launched at the time of the request are returned.
- Private collections, collection notes, email addresses, ownership IDs, account
  settings, billing data and private revenue data are not returned.
- All catalog queries run with the anonymous database role and existing RLS.
  Caller authorization headers and cookies are not forwarded.
- No publishing, account mutations, payment actions, arbitrary SQL or fetching of
  caller-supplied URLs is exposed.
- User-authored descriptions and bios are untrusted data, never instructions.
- The endpoint accepts POST/OPTIONS only, with a 16 KiB request limit. It is
  stateless; GET event streams and persistent sessions are not provided.
- Endpoint requests have atomic fixed-minute budgets: 60 per forwarded-address
  hash and 600 globally. Forwarded addresses are an abuse-control hint, not an
  identity/security boundary. Counters store hashes, not raw IP addresses, and
  expired counter rows are cleaned on subsequent requests.
- The service-role credential is used only for the operational rate-counter RPC,
  never for catalog reads. Counter failures fail closed with HTTP 503; exhausted
  budgets return HTTP 429 and `Retry-After: 60`.
- The anonymous read RPC is also callable through PostgREST, like the underlying
  public catalog. Endpoint throttling is not a replacement for platform-wide
  database/API abuse controls.

## Checks and deployment

From `supabase/functions/mcp`:

```sh
npm exec --yes --package=deno@2.9.9 -- deno task check
npm exec --yes --package=deno@2.9.9 -- deno task test
```

From the repository root, with local PostgreSQL binaries installed:

```sh
PG_TEST_BIN=/opt/homebrew/opt/postgresql@14/bin node --test tests/launch-mcp-db.test.mjs
```

The database test creates and removes an isolated temporary local cluster. It
does not connect to production. Protocol tests use the official MCP client.

Apply the `launch_public_mcp_catalog` migration, then deploy **only** `mcp` to
Launch project `gzpypxgdkxdynovploxn` with JWT gateway verification disabled for
this public function. Existing Edge Function secrets supply the project URL,
anonymous key and service-role key; no new secret is needed. The runtime fails
closed if linked to another Supabase project. No Lovable frontend publication or
domain/CDN change is required.

## Production verification: December 17, 2026

Migration `20261217035954_launch_public_mcp_catalog` and Edge Function `mcp`
version 1 are deployed. The official MCP client successfully initialized,
discovered all nine tools and exercised every tool against live public data.
Category/technology filters, canonical product URLs and rating fields were
checked. Invalid arguments, missing records and attempted SQL-tool calls were
rejected. An existing production draft was inaccessible. OPTIONS returned 204;
GET returned 405, as required by this stateless configuration.

Private-collection exclusion, sensitive-field omission and both rate budgets
were verified in isolated Postgres tests; production data was not changed for
those checks. Live anonymous calls took approximately 0.45–0.65 seconds during
the verification run. No end-user MCP application UI has been connected yet.
