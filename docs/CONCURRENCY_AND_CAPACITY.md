# Concurrency & Capacity

This guide explains how Tessera serves simultaneous API users, how to tune the
defaults, and where the current limits are. It covers the per-instance HTTP/DB
concurrency path; CI runner concurrency is separate (see
[SELF_HOSTED_RUNNERS.md](./SELF_HOSTED_RUNNERS.md)).

## The constraint that was fixed

Tenant isolation uses PostgreSQL row-level security (RLS). Every `/api` request
(except the skip-listed public/health paths below) checks out **one exclusive
PostgreSQL client**, applies the tenant GUCs, runs every query for that request
on that client, then resets the GUCs and releases the client when the response
closes.

Before this change:

- The pool was fixed at `max: 10`.
- The production rate limiter called `pool.query()` for
  `consume_rate_limit_bucket`, opening a **second** pool connection while the
  request still held its first. At ~10 concurrent API requests every client was
  held by a request waiting for the limiter, so the process deadlocked until the
  connection timeout.
- Health/public requests also went through the tenant checkout and competed for
  the same 10 clients.

A local 30-client probe against `/api/v1/billing/overview` showed the failure:
**2 successful requests, 30 client timeouts, 2 req/s** over 8 seconds.

## What changed

| Area | Behaviour |
| --- | --- |
| Pool size | `SQL_POOL_MAX`, default **25** (bounded 2–200). `SQL_POOL_CONNECT_TIMEOUT_MS` (default 15 s) and `SQL_POOL_IDLE_TIMEOUT_MS` (default 30 s). |
| Reserved connections | `SQL_POOL_RESERVE`, default `ceil(SQL_POOL_MAX / 5)` = **5**. Kept outside the tenant request budget for rate-limit queries made before a tenant checkout, health probes, background delivery and system queries. |
| Tenant request slots | `SQL_POOL_MAX - SQL_POOL_RESERVE` = **20** concurrent requests may hold a tenant client. Additional requests wait in a FIFO queue up to `SQL_REQUEST_WAIT_TIMEOUT_MS` (default 10 s), then receive **HTTP 503** `{"error":"Server is busy. Please retry shortly."}` with `Retry-After: 1` and `Cache-Control: no-store`. |
| Rate limiter | `createPostgresRateLimitStore()` reuses the request's already-checked-out tenant client when present (which is the normal case, because `tenantScope` runs before the limiter). It no longer opens a second connection per request. |
| Health/public bypass | `/api/health`, `/api/version`, `/api/public/status`, `/api/public/plans` and `/api/v1/openapi.json` skip the tenant client checkout and slot queue, so load-balancer probes and public pages are not starved by API traffic. |
| HTTP keep-alive | `server.keepAliveTimeout` defaults to **95 s** (was Node's 5 s) and `server.headersTimeout` to at least **100 s**, avoiding proxy keep-alive mismatch and connection churn behind Render/Cloudflare. Override with `HTTP_KEEP_ALIVE_TIMEOUT_MS` / `HTTP_HEADERS_TIMEOUT_MS`. |
| Observability | `/api/health` now returns `pool: {max, reserve, requestConcurrency, total, idle, waiting}` and `concurrency: {limit, active, waiting}` on both the healthy and degraded responses. |

The limiter implementation is in
[`src/db/requestSlots.ts`](../src/db/requestSlots.ts); the pool configuration is
in [`src/db/index.ts`](../src/db/index.ts); checkout/release logic is in
[`src/db/tenant.ts`](../src/db/tenant.ts).

## Tuning and connection budget

```dotenv
SQL_POOL_MAX=25
SQL_POOL_RESERVE=5
SQL_POOL_CONNECT_TIMEOUT_MS=15000
SQL_POOL_IDLE_TIMEOUT_MS=30000
SQL_REQUEST_WAIT_TIMEOUT_MS=10000
HTTP_KEEP_ALIVE_TIMEOUT_MS=95000
HTTP_HEADERS_TIMEOUT_MS=100000
```

- `SQL_POOL_MAX` is **per Node process**. Total database connections are roughly
  `instances × SQL_POOL_MAX` plus admin/system clients and other services.
- Render Basic Postgres allows **100 connections**. One web instance at the
  default 25 leaves ample room. Three instances at 25 = 75, leaving 25 for
  system/admin connections and other consumers.
- `SQL_REQUEST_WAIT_TIMEOUT_MS` shortens the queue wait for interactive users;
  too short a value turns normal bursts into 503s, too long a value makes users
  wait instead of retrying. 10 s is a starting point, not a benchmarked optimum.
- Raising `SQL_POOL_MAX` does **not** create CPU capacity. The Render Starter web
  plan has **0.5 CPU / 512 MB**, and the managed Postgres instance has its own
  CPU limit, so more connections can increase latency without increasing
  throughput. Tune against real production timings.
- When slots are full, requests queue; the queue is in-process FIFO and bounded
  by the wait timeout. There is no separate queue-length cap beyond that.

## Load test

[`scripts/load-test.mjs`](../scripts/load-test.mjs) is a dependency-free
concurrency probe. It refuses non-local targets unless `--allow-live` is passed;
`--xff` (distinct simulated client IPs) is allowed only against localhost and
requires the server to run with `TRUST_PROXY=1`.

```bash
# Against a local production-mode server with ALLOW_SANDBOX=true:
node scripts/load-test.mjs \
  --base=http://127.0.0.1:3000 \
  --path=/api/v1/billing/overview \
  --sandbox --xff --concurrency=30 --duration=8
```

`--sandbox` creates a sandbox `org_admin` session automatically. The script
prints request count, RPS, status counts, errors and p50/p95/p99 latency. Do not
run a high-concurrency probe against production without an explicit maintenance
window and owner approval.

### Measured locally (not a production benchmark)

Local Windows development host, app in production mode with the production
Postgres rate-limit store, local PostgreSQL 17 with the full 40-migration schema,
30 simulated clients on `/api/v1/billing/overview` for 8 s:

| Metric | Before | After |
| --- | --- | --- |
| Requests completed | 32 | 128 |
| HTTP 200 | 2 | 128 |
| Client errors/timeouts | 30 | 0 |
| Requests/sec | 2 | 13.9 |
| p50 latency | 570 ms | 1983 ms |
| p95 latency | 623 ms | 4338 ms |

At 20 concurrent clients for 8 s after the change: 78/78 HTTP 200, 8 req/s,
p50 2250 ms, p95 3265 ms. During that load `/api/health` stayed at 89–283 ms and
`/api/version` responded in 136 ms. Absolute latency on this shared dev machine
(other work was using CPU) is noisy and should not be used as a production SLO;
the before/after difference is the deadlock being removed.

## Capacity and scaling limits

- **One web instance:** at most 20 API requests can hold a tenant DB client at
  once; 5 pool connections remain for other work. Bursts above 20 queue for up
  to 10 s, then get a fast 503. Non-API/static responses and the skip-listed
  public endpoints do not consume tenant slots.
- **Render Starter (0.5 CPU / 512 MB):** one instance. This is the current
  production plan. The fix removes the pool deadlock and raises usable API
  concurrency, but 0.5 CPU and a small managed Postgres still bound throughput.
  For materially more traffic, move to a larger Render web plan/Postgres plan
  before or alongside adding instances.
- **Multiple web instances:** the API is designed to be stateless across
  instances (database-backed rate limits, signed sessions), and Render paid
  plans allow manual scaling multiple instances. **However**, background loops
  start in every server process: webhook retry poller, email outbox poller,
  agent-task retry consumer, lifecycle scheduler and health monitor. Most claim
  work through the database, but this has not been verified as safe for
  duplicate concurrent schedulers (the health monitor's alert state is
  in-memory). Move the background loops to a single Render background worker
  and disable them in web instances, or add a PostgreSQL advisory-lock leader
  election, **before** scaling the web service beyond one instance.
- **Node cluster / multiple processes per instance:** not implemented. Each
  process would create its own pool and its own copy of the background loops, so
  the same multi-instance caveat applies.

## Operational checks

```bash
curl -s https://tessera.aiazimara.com/api/health | jq '.pool, .concurrency'
```

- `pool.waiting > 0` and a rising `pool.total` toward `pool.max` indicate
  connection pressure.
- `concurrency.waiting > 0` means requests are queued behind the tenant slot
  limit; a sustained non-zero queue or a rise in HTTP 503 responses is the signal
  to investigate latency/DB time or scale the plan.
- Health checks and public pages should stay responsive during API load because
  they bypass tenant slots; reserve connections cover their pool access.
