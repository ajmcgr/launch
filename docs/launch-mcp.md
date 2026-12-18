# Launch MCP beta

Setup page: `https://trylaunch.ai/mcp`.
This is the human-readable guide and signed-in connection manager, not a protocol
endpoint. The header links to this page on desktop and mobile.

Active endpoint: `https://mcp.trylaunch.ai/functions/v1/mcp`

The custom domain was activated on December 18, 2026 after certificate validation
completed. Both Google and GitHub retain the original callback and have
`https://mcp.trylaunch.ai/auth/v1/callback` registered. Supabase now advertises
that branded callback for OAuth. Public MCP requests through the branded domain
return HTTP 200 and all nine public tools. The original project endpoint remains
available for existing clients:
`https://gzpypxgdkxdynovploxn.supabase.co/functions/v1/mcp`.
Launch's main Supabase client URL and existing authentication methods are unchanged.

## Public discovery: nine tools

Remote Streamable HTTP, without a Launch account or secret:

| Tool | Public data |
| --- | --- |
| `search_products` | Product names/taglines; category/technology filters |
| `get_product` | Current slug, description, makers, ratings and net votes |
| `list_launches` | Newest launches within inclusive UTC dates |
| `get_rankings` | Current net votes in a day/week/month/all launch-date cohort |
| `list_categories` | Category slugs and launched-product counts |
| `list_technologies` | Technology slugs and launched-product counts |
| `list_collections` | Explicitly public, nonempty collections |
| `get_collection` | Public collection and launched products |
| `get_maker` | Public profile and launched products |

Lists accept `limit` 1-20 and `offset` 0-500. Public list responses include
`has_more`; narrow searches beyond the ceiling. Date ranges are at most 366 days.
Rankings are provisional current standings, not historical vote snapshots or
confirmed awards. Star ratings and upvotes remain separate.

Catalog queries use the anonymous role and existing RLS. Drafts, future launches,
private collections/notes, email, billing and private revenue are not returned.
Caller cookies or credentials are not forwarded to catalog queries.

## Opt-in submissions: five more tools

Sign in normally at `/mcp`, explicitly consent, and create a submission-only
connection. Copy its configuration into a client supporting custom Bearer
headers, such as Cursor or Claude Code, then reconnect to discover 14 tools.
This is token-based authorization, **not automatic OAuth client connection**.
Clients without custom-header support can still use public discovery.

| Tool | Authorized operation |
| --- | --- |
| `list_my_products` | List only the connection owner's products |
| `get_my_product` | Read owned draft fields and revision |
| `create_draft` | Create using a stable UUID `request_id`; retries do not overwrite |
| `update_draft` | Patch allowed fields on owned drafts with `expected_revision` |
| `submit_launch` | Explicit confirmation and latest revision; free queue or paid browser handoff |

Draft fields: name, slug, tagline, description, HTTPS website/icon URLs,
category slugs (up to three) and HTTPS screenshot URLs (up to ten). Omitted media
is preserved; no images are copied from another product. Read back and review
before submitting. Stale revisions and edits to nondrafts are rejected.

Confirmed free submissions atomically create one existing free order and schedule
the product at least three UTC calendar days ahead, subject to the existing
50-free/100-total per-day queue rules. Repeated requests return the submitted
state instead of creating another order. Pro/Grow or products with paid orders
return the existing browser review URL. MCP neither charges nor grants paid
access; existing checkout and Pass handling remain in Launch.

### Credential boundaries

- Tokens have 32 random bytes, a `launch_mcp_` prefix and a 30-day expiry.
- Only SHA-256 hashes are stored. Raw tokens are displayed once, in memory only.
- Users can list/revoke only their own connections; at most ten may be active.
- Management checks the normal Launch session, including a live `auth.sessions`
  row; anonymous and delegated OAuth sessions cannot mint connections.
- Every MCP request and mutation revalidates expiry, revocation and account ban.
- Connection tokens cannot authenticate to normal Supabase or other Launch APIs.
- Native Supabase sessions are not accepted as MCP credentials.
- The service role is confined to rate limiting and allowlisted account RPCs.
  Owned-product checks are server-side; billing, admin and arbitrary SQL are absent.
- No new provider, OAuth access-token hook, auth method or parallel user store.
- Tokens/configurations must stay out of chat, logs and source control.

Endpoint: POST/OPTIONS only, stateless, 16 KiB request limit. Rate budgets are
60 requests per forwarded-address hash/minute and 600 globally/minute; hashes
are abuse hints, not identity boundaries. Counter failures fail closed with 503;
exhaustion returns 429 and `Retry-After: 60`. Descriptions/bios are untrusted data.
The public catalog RPC remains accessible through PostgREST under existing RLS.

## Deployment and checks

Production migrations:

- `20261217035954_launch_public_mcp_catalog`
- `20261217065105_launch_mcp_submission_access`

Functions deployed only to Launch project `gzpypxgdkxdynovploxn`:

- `mcp` version 2: gateway JWT verification off; verifies scoped tokens itself.
- `mcp-access` version 1: gateway JWT verification off; validates normal Launch
  sessions itself before invoking the caller-scoped management RPC.

Existing Supabase secrets suffice; no new secret required. Both handlers fail
closed if linked to another project. No Stripe or other function is redeployed.
Publish the frontend through the existing Launch/Lovable path.

```sh
cd supabase/functions/mcp
npm exec --yes --package=deno@2.9.9 -- deno task check
npm exec --yes --package=deno@2.9.9 -- deno task test
```

From the root with local PostgreSQL binaries:

```sh
PG_TEST_BIN=/opt/homebrew/opt/postgresql@14/bin node --test tests/launch-mcp-db.test.mjs tests/launch-mcp-submission-db.test.mjs tests/auth-return-path.test.mjs tests/launch-mcp-setup.test.mjs
```

Database tests create and remove isolated local clusters, not production fixtures.
Protocol tests use the official MCP client.

## Live verification: December 17, 2026

The nine public tools were exercised with the official MCP client. The deployed
submission path was exercised with a disposable normal Launch account: password
sign-in, consented token issuance, 14 authenticated/9 public tools, draft creation,
idempotent retry, image-preserving edit, stale-revision rejection, explicit free
submission, production scheduling and exactly one free order. Paid submission
returned the existing browser checkout without charging or granting access.
Revocation immediately denied MCP access; a scoped token failed normal Auth API
access; a logged-out Launch session could not mint a token through the direct RPC.
The disposable identity, draft/product, order and connection were removed and
verified absent. No customer product or purchase was changed. Full third-party
client UI connection and Google/GitHub interactive sign-in are not claimed by
these protocol checks.

## Branded-domain verification: December 18, 2026

The branded endpoint passed live public discovery and authenticated checks using
a disposable account: normal Launch session creation, scoped connection issuance,
14-tool discovery, an empty owned-product read and immediate revocation. The
account and connection were removed; no products were created or changed.
Google/GitHub authorization requests return their provider redirects with the
registered branded callback. Interactive OAuth consent/sign-in was not exercised.

## Admin tracker

Migration: `20261218082024_launch_mcp_admin_tracker`. Deploy only `mcp` after
applying it, then publish the frontend through Lovable.

`/admin` has an MCP tab with 7/30 UTC calendar-day execution totals, outcomes,
anonymous/authenticated breakdowns, mean backend time, active connections,
connected members and existing `mcp_free_` submission receipts. Recent connection
metadata and free submissions are admin-only. Raw credentials/hashes never leave
the database. The admin RPC checks the existing server-side admin role and rejects
anonymous, non-admin and delegated OAuth callers.

Tool usage begins with the tracker deployment; it is not backfilled. Counts are
best-effort validated executions, including retries, not HTTP requests or unique
clients. Invalid arguments, initialization and tool-list requests are excluded.
Only UTC day, tool name, authentication boolean, outcome, count and total duration
are stored. No arguments, prompts, tokens, IPs or per-request identities are logged.
Recording runs via `EdgeRuntime.waitUntil` with a two-second network deadline and
no retries; failures cannot change tool results. Aggregate counters are atomic.
Successful paid browser handoffs are not treated as purchases or free submissions.
