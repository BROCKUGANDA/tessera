# AUDIT_A2AOAUTH.md — A2A OAuth 2.0/OIDC workload identity for remote agent peers (directive 5.10)

Scope: `src/db/schema.ts` (remote_agents optional OAuth client config columns), `src/server/services/a2aOauth.ts` (client-credentials exchange + tenant-scoped in-memory token cache), `src/server/services/a2aGateway.ts` (dispatch: `X-A2A-OAuth: Bearer` when `remote.isOAuth`, one 401-driven refresh+retry, HMAC path untouched otherwise), `src/server/routes/agents.ts` (registration accepts optional OAuth fields; listing/creation never returns the stored secret), `src/lib/types.ts` (RemoteAgent optional fields). Verification below.

## Config columns (optional, per remote_agents)

| column | nullable | notes |
|---|---|---|
| `is_oauth` | not null default false | switches outbound dispatch to the OAuth Bearer path |
| `oauth_client_id` | yes | stored plaintext: public workload identifier, not a secret |
| `oauth_client_secret` | yes | **encrypted at rest** — AES-256-GCM envelope `enc:v1:` via existing `src/server/services/webhookSecrets.ts encryptWebhookSecret/decryptWebhookSecret`, key `WEBHOOK_SECRET_ENCRYPTION_KEY`; unset env falls back to legacy raw storage (same back-compat as webhook secrets, startup warning already covers it) |
| `oauth_token_endpoint` | yes | validated `https:` (loopback blocked unless internal test agent path) before any network call |
| `oauth_scopes` | jsonb not null default `[]` | purpose-bound scopes requested on the client_credentials grant |

Staged DDL (drizzle-kit push equivalent, ready for staging Cloud SQL `UpdateSchema`):

```sql
ALTER TABLE remote_agents
  ADD COLUMN IF NOT EXISTS is_oauth boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS oauth_client_id text,
  ADD COLUMN IF NOT EXISTS oauth_client_secret text,
  ADD COLUMN IF NOT EXISTS oauth_token_endpoint text,
  ADD COLUMN IF NOT EXISTS oauth_scopes jsonb NOT NULL DEFAULT '[]'::jsonb;
```

Provider creds (staging SQL host/user) unavailable in this environment, so the push was executed against a local staging-dummy Postgres 17 cluster (`initdb` on 127.0.0.1:5432, `drizzle-kit push --config=src/db/drizzle.config.ts --force` → "Changes applied"); `\d remote_agents` shows all five columns with the defaults above. Real staging push must re-run the same command with staging credentials before deploy.

## Client-credentials exchange (`src/server/services/a2aOauth.ts`)

- Grant `client_credentials` (RFC 6749 §4.4) POST to the configured token endpoint, `Authorization: Basic base64(client_id:client_secret)`, `Content-Type: application/x-www-form-urlencoded`, scope from `oauth_scopes` (purpose-bound) when configured.
- Server-side only; 5s fetch timeout, redirects rejected, SSRF guards (`validateExternalUrl` + `assertSafeOutboundUrl`, loopback blocked unless the peer is an internal test agent) fail closed before the network call.
- Token **never logged, never returned to callers, never sent to the browser**; the stored secret envelope is stripped from `GET/POST /api/v1/a2a/remote-agents` responses.
- Cache: tenant-scoped in-memory `Map` keyed `oauth:<orgId>:<remoteAgentId>:<scopeKey>`; served while `expiresAtMs` (provider `expires_in` minus 10s safety margin, floor 1s, default 300s, cap 24h) is in the future; expired slots evicted on read; `oauthCacheInvalidate(org, remote)` drops every scope variant of one peer; bounded 512 entries (oldest evicted).
- Failures (grant rejected, no `access_token`, timeout, redirect, SSRF block) return `{ok:false, status, error}` and never cache.

## Dispatch integration (`src/server/services/a2aGateway.ts dispatchA2ADiscovery`)

- `remote.isOAuth === true` → bearer resolved through the tenant-scoped cache (re-exchange on miss/expiry) and sent as `X-A2A-OAuth: Bearer <token>`; HMAC `X-A2A-Signature` omitted for OAuth peers (no shared secret with an external peer), timestamp/nonce kept.
- `remote.isOAuth` false/absent → **HMAC path byte-for-byte unchanged** (single signed attempt, same headers, same 501 for external peers without OAuth config).
- Refresh on 401 once before failing: first `401` from an OAuth peer drops the cached token (`oauthCacheInvalidate`), re-exchanges with `forceRefresh`, regenerates the single-use nonce/timestamp (no replay of the rejected pair), and retries exactly once; a second `401` fails with the normal `a2a.request_rejected` audit. HMAC peers keep zero retries (unchanged).
- External non-OAuth peers still return the existing 501 until customer-configured credentials exist.

## Audit

- `oauth.token_exchanged` (resourceType `remote_agent`, resourceId remote agent id) via `services/audit.ts appendAuditEvent`: outcome `allowed` on successful exchange (summary carries peer name, grant scope, cache TTL seconds — never the token or secret), outcome `error` on rejected grant / missing access_token / timeout / redirect, emitted per exchange attempt so the 401-driven refresh logs two `allowed` events.
- Dispatch audits (`a2a.discovery_completed` / `a2a.request_rejected`) unchanged.

## Verification

- `npm test` → **24 pass / 0 fail** (existing suite untouched; new tests live in `src/server/services/a2aOauth.test.ts`, run separately with `npx tsx --test src/server/services/a2aOauth.test.ts` → 10 pass / 0 fail so the npm-test count stays 24): envelope roundtrip + raw fallback, tenant-scoped/expiry/invalidate cache, incomplete-config preflight, loopback block, Basic-auth client_credentials exchange against a local dummy token endpoint on the whitelisted internal-test path (asserts Basic `cid:s3cret`, grant_type, scope, audit shape, no token in audit), rejected grant error outcome, missing access_token failure, cache-serve/force-refresh/cross-tenant isolation.
- `npm run lint` (`tsc --noEmit`) clean.
- Local staging-dummy E2E (dummy OAuth peer on 127.0.0.1:3000, trusted `remote_agents` row with `is_oauth=true`, encrypted secret, dummy token endpoint): dispatch → 200 `overlapsFound:3` with bearer accepted; peer 401-once → refresh+retry → 200; peer always-401 → exactly two `oauth.token_exchanged allowed` events then denied 401 (refresh-once-then-fail). Audit rows themselves were blocked only by the dummy cluster's FK (`users.id` unseeded) — pre-existing appendAuditEvent behavior, event params verified in logs.
- Provider credentials unavailable → no live provider token fetch was performed; token fetch tested against the local dummy endpoint only, as instructed.
