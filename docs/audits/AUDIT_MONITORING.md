# AUDIT_MONITORING.md — Tessera operational monitoring foundation (staging gate record)

Scope: protected `platform_admin` Prometheus-text endpoint `GET /api/v1/platform/metrics`, the
ephemeral in-memory HTTP route counter middleware it reads, and the read-only aggregate queries it
serves. Staging DB: localhost:5433/tessera (`SQL_USER=tessera`). `npm test` green before and after
(24 pass / 0 fail, existing tests only — none added per task); `npx tsc --noEmit` clean before and
after. RLS wrapper files (`src/db/tenant.ts`, `src/db/index.ts` tenant proxy) were **not touched**;
platform-wide aggregates rely on the pre-existing `SET ROLE platform_admin` bypass already wired for
platform_admin actors. Working-tree dirtiness outside this scope pre-exists from other tasks.

---

## 1. Endpoint and protection

`src/server/routes/admin.ts` registers `router.get('/platform/metrics', requireRole('platform_admin'), …)`
inside `createAdminRouter()`, mounted at `/api/v1` behind `requireAuthScoped` (requireAuth + tenant
re-scoping). Three stacked gates all must pass before exposition:

1. `app.use('/api/v1/platform', requireAuthScoped, requireRole('platform_admin'))` prefix guard (defense-in-depth, pre-existing).
2. `app.use('/api/v1', apiLimiter, requireAuthScoped, createAdminRouter())` mount-level `requireAuth`.
3. Route-level `requireRole('platform_admin')`.

Verified live (local dev, sandbox personas minted with a pinned `SANDBOX_SESSION_KEY`, ports 3005–3009):

| request | result |
|---|---|
| `GET /api/v1/platform/metrics`, no auth | **401** `{"error":"Authentication required. Please sign in."}` |
| `GET /api/v1/platform/metrics`, `member` persona bearer | **403** `Access denied. Required role: platform_admin.` |
| `GET /api/v1/platform/metrics`, `platform_admin` persona bearer | **200** Prometheus text, `Content-Type: text/plain; charset=utf-8; version=0.0.4`, `Cache-Control: no-store` |

Workspace API-key auth resolves role `member` / `platformRole 'user'`, so key-authenticated scrapes
fall to 403 — correct least-privilege; platform admins authenticate via Firebase/SSO/sandbox persona.
Sandbox `platform_admin` persona is admitted (persona allow-list in `verifySandboxToken`) and its
scrape is demo-isolated (see §5). HEAD falls through to the GET handler; body stripped by Express.

Failure path: any throw inside the handler logs server-side (`platform metrics failed: …`) and returns
generic `500 {"error":"Unable to render platform metrics."}` — no stack, no env, no rows to the client.

## 2. Exposition format

One `# HELP` + `# TYPE` pair per family, then samples; label values and HELP strings are backslash-,
quote- and newline-escaped (`esc()`). `res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')`
(observed `text/plain; charset=utf-8; version=0.0.4`) and `Cache-Control: no-store` so scrapers never
cache. Unknown-path JSON 404 middleware sits after the API mounts; the metrics route answers before it.

## 3. Metric families

| metric | type | labels | source |
|---|---|---|---|
| `tessera_process_uptime_seconds` | gauge | — | `process.uptime()`, floored |
| `tessera_http_requests_total` | counter | `route`, `method` | `src/server/middleware/metrics.ts` in-memory counter, `res finish/close` (once-guarded) |
| `tessera_db_pool_clients` | gauge | `state` ∈ total/active/idle/waiting | pg `Pool.totalCount` / `idleCount` / `waitingCount`; `active = max(0, total − idle)` |
| `tessera_agent_tasks_current` | gauge | `status` ∈ queued/running/completed/failed/cancelled/denied | read-only `SELECT status, count(*) … GROUP BY status` on `agent_tasks` (schema comment statuses match the label set exactly) |
| `tessera_security_events_last_hour` | gauge | `severity` ∈ low/medium/high/critical | read-only count grouped by severity, `created_at >= now() − interval '1 hour'` |

Pool note: the scrape itself holds one checked-out per-request client (`tenantScope`), so a scrape
observed `total=1 active=1 idle=0 waiting=0` mid-request; idle/active/waiting are point-in-time gauges
by design. `waiting` is emitted in addition to the requested total/active/idle.

## 4. Counter middleware audit (`src/server/middleware/metrics.ts`)

- Bounded label set: matched routes contribute `baseUrl + route.path` (pattern, never values — verified
  `/api/v1/platform/overview` labeled as pattern); unmatched requests collapse to a single `unmatched`
  label so arbitrary paths cannot grow the map (observed `unmatched GET` after 404-style probes).
- Auth-denied prefix-guard responses (e.g. `/api/v1/org/overview` with `member`) respond before any
  route layer matches, so they count under `unmatched` — bounded, and security events already capture
  the denial itself.
- **Bug found and fixed during verification:** the scrape-exclusion checked `req.path`, but by
  response-finish time `req.path` is mount-relative (`/platform/metrics` inside the `/api/v1` mount;
  debug-observed `path="/platform/metrics" orig="/api/v1/platform/metrics"`). The scrape therefore
  counted itself: 4 scrapes moved `route="/api/v1/platform/metrics" GET` by +4 while `/api/health`
  moved +1 for one hit. Fixed to compare the query-stripped **original URL** pathname against
  `METRICS_PATH`. Re-verified live: 3 scrapes + 1 health hit → only `/api/health` incremented, no
  metrics-route series at all; 401/403 probes on the scrape path also stay uncounted, unmatched-path
  probes still count under `unmatched`.
- The scrape path constant `METRICS_PATH = '/api/v1/platform/metrics'` matches the mounted route
  prefix exactly (admin router at `/api/v1`), including query strings (stripped before compare).
- Counter is process-local and lost on restart (documented intent: counter type, never persisted);
  Prometheus `rate()` over scrapes still works since the process restart resets the counter.

## 5. Read-only aggregates, privacy, sandbox isolation

- Both DB families are `SELECT count(*) … GROUP BY` — no writes, no tenant rows, no emails, no
  summaries, no `event_type`, no `purpose`/`model_used`, no org ids in labels. HELP strings are static
  text. Route labels are patterns. Nothing reads `.env`, headers, or request bodies.
- Cross-checked against direct SQL with `SET ROLE platform_admin` (read-only node script, then removed):
  `agent_tasks GROUP BY status` = completed 2 / cancelled 1 / denied 1 — identical to the endpoint's
  sandbox-persona scrape (demo rows), confirming the query shape executes under the platform bypass.
- Security events last hour: the demo cluster has one in-hour event (`sec_de5e2bef452e0d73`, low,
  `isDemo=false`, org null at 08:57). Direct SQL platform-wide returns `low: 1`; the sandbox persona
  scrape correctly returns zeros because sandbox filters `is_demo = true` (demo isolation, not a query
  failure — handler catches are logged server-side and would drop the family, they did not fire).
  Real (non-sandbox) `platform_admin` omits the demo filter and sees the platform-wide count.
- `agent task status counts query read-only` honored: single SELECT, no transaction, no mutation.

## 6. Constraints honored

- No tests added (task: no tests needed); `npm test` 24/24 green before and after; `tsc --noEmit` clean.
- RLS wrapper files untouched; no migration, schema, or RLS-policy edits.
- No secrets/PII exposed: families carry counts/patterns/severities only; error paths generic.
- Scrape self-count eliminated so `tessera_http_requests_total{route="/api/v1/platform/metrics"}`
  no longer inflates with polling cadence.
