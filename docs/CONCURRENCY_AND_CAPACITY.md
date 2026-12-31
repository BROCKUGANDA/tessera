# Concurrency & Capacity

This guide covers the two concurrency paths in Tessera:

1. **API request concurrency** — how many simultaneous `/api` requests can hold a
   tenant-scoped PostgreSQL client.
2. **Background-job leadership** — how the webhook retry poller, email outbox
   poller, agent retry consumer, lifecycle scheduler and health monitor run on
   exactly one web instance.

It also records the production connection budget, measured local results and
what still needs a real staging environment. CI runner concurrency is separate
(see [SELF_HOSTED_RUNNERS.md](./SELF_HOSTED_RUNNERS.md)).

## API request concurrency

Tenant isolation uses PostgreSQL row-level security (RLS). Every `/api` request
(except the skip-listed public/health paths below) checks out **one exclusive
PostgreSQL client**, applies the tenant GUCs, runs every query for that request
on that client, then resets the GUCs and releases the client when the response
closes.

Before the first concurrency change:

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

### What changed

| Area | Behaviour |
| --- | --- |
| Pool size | `SQL_POOL_MAX`, production **16** (code fallback **25**; bounded 2–200). `SQL_POOL_CONNECT_TIMEOUT_MS` (default 15 s) and `SQL_POOL_IDLE_TIMEOUT_MS` (default 30 s). |
| Reserved connections | `SQL_POOL_RESERVE`, production **4** (default `ceil(SQL_POOL_MAX / 5)`). Kept outside the tenant request budget for rate-limit queries made before a tenant checkout, health probes, the background-leader lock client and system queries. |
| Tenant request slots | `SQL_POOL_MAX - SQL_POOL_RESERVE` per instance (production 16 − 4 = **12**; code fallback 25 − 5 = 20). Additional requests wait in a FIFO queue up to `SQL_REQUEST_WAIT_TIMEOUT_MS` (default 10 s), then receive **HTTP 503** `{"error":"Server is busy. Please retry shortly."}` with `Retry-After: 1` and `Cache-Control: no-store`. |
| Rate limiter | `createPostgresRateLimitStore()` reuses the request's already-checked-out tenant client when present (the normal case, because `tenantScope` runs before the limiter). It no longer opens a second connection per request. |
| Health/public bypass | `/api/health`, `/api/version`, `/api/public/status`, `/api/public/plans` and `/api/v1/openapi.json` skip the tenant client checkout and slot queue, so load-balancer probes and public pages are not starved by API traffic. |
| HTTP keep-alive | `server.keepAliveTimeout` defaults to **95 s** (was Node's 5 s) and `server.headersTimeout` to at least **100 s**, avoiding proxy keep-alive mismatch and connection churn behind Render/Cloudflare. Override with `HTTP_KEEP_ALIVE_TIMEOUT_MS` / `HTTP_HEADERS_TIMEOUT_MS`. |
| Leader lock | The background-jobs leader holds **one pooled client** for its session advisory lock. That client is part of `SQL_POOL_MAX`, not an extra connection; the reserve covers it plus short-lived health/limiter queries. |
| Observability | `/api/health` returns `pool: {max, reserve, requestConcurrency, total, idle, waiting}`, `concurrency: {limit, active, waiting}` and `backgroundJobs: {electionEnabled, isLeader, jobsRunning, instanceId, leaderSince}`. |

The limiter implementation is in
[`src/db/requestSlots.ts`](../src/db/requestSlots.ts); the pool configuration is
in [`src/db/index.ts`](../src/db/index.ts); checkout/release logic is in
[`src/db/tenant.ts`](../src/db/tenant.ts).

## Background jobs: single leader

Every web instance runs the same server process. Without coordination each
instance would run the background loops, which risks duplicate health alerts,
duplicate scheduler ticks and duplicate outbound work. Leader election is
implemented in
[`src/server/services/backgroundLeader.ts`](../src/server/services/backgroundLeader.ts)
and is enabled by default (`BACKGROUND_JOBS_LEADER_ELECTION=true`).

### Loops owned by the leader

| Loop | Started by | Notes |
| --- | --- | --- |
| Webhook retry poller | `ensureWebhookRetryPoller()` in `webhookDispatcher.ts` | Every 15 s; drains due persisted retries. |
| Email outbox poller | `ensureEmailOutboxPoller()` in `emailOutbox.ts` | `EMAIL_OUTBOX_POLL_MS` (default 15 s); claims and delivers queued mail. |
| Agent task retry consumer | `startRetryConsumer()` in `agentTaskRetry.ts` | Currently a no-op unless `opts.executor` is supplied; owned by the coordinator for when an executor is wired. |
| Lifecycle scheduler | `startLifecycleScheduler()` in `lifecycle.ts` | First tick after 60 s, then `LIFECYCLE_INTERVAL_MINUTES` (default 60 min). Account/org purges still require `ENABLE_LIFECYCLE_JOBS=true`. |
| Health monitor / SLO samples | `startHealthMonitor()` in `healthMonitor.ts` | Starts only when `ENABLE_HEALTH_ALERTS=true`; SLO sample inserts require `ENABLE_SLO_SAMPLES=true`. |

All starts are idempotent and each now has a matching `stop…()` hook. Followers
start none of these loops.

### Election protocol

- Each instance calls `startBackgroundLeader()` from `server.ts` before listen.
- The coordinator checks out a pool client and calls
  `SELECT pg_try_advisory_lock(0x54455353, 0x4c454144)` (two-int4 key space
  `"TESS"` / `"LEAD"`).
- The winner keeps that session lock, starts all loops and logs
  `[background-leader] acquired background-jobs lock (instance=…)`.
- Other instances release the probe client, log once that they are followers,
  and retry every `BACKGROUND_LEADER_POLL_INTERVAL_MS` (default 10 s).
- The leader sends `SELECT 1` on the lock client every
  `BACKGROUND_LEADER_HEARTBEAT_MS` (default 10 s). A heartbeat failure or
  `error` event on the lock client:
  1. marks the process as a follower,
  2. stops all loops,
  3. **destroys** the client (`release(true)`) so a possibly still-locked
     session is never returned to the pool (this also releases the server-side
     advisory lock when the session ends), and
  4. lets the poll loop try to reacquire.
- Because the lock is a PostgreSQL **session** advisory lock, a crashed leader
  releases it when its connection closes; a surviving instance takes over on
  its next poll. `SIGTERM`/`SIGINT` shutdown stops the loops, unlocks and
  destroys the lock client in parallel with closing the HTTP server, and closes
  the pool only after both finish.
- The lock client is checked out from the normal pool and counts against
  `SQL_POOL_MAX`. Leadership state is in-process only; the lock is the source of
  truth.

### Operational notes and caveats

- Set `BACKGROUND_JOBS_LEADER_ELECTION=false` only for a deliberately
  single-process local/test run or an external scheduler; all loops then run in
  that process without acquiring a lock.
- **PgBouncer caveat:** session-level advisory locks require a direct database
  connection. Do not point `SQL_*` at a transaction-mode pooler while leader
  election is enabled; the lock would be released/rebound per transaction.
- Health monitor alert state is in-memory (unchanged). After a leadership
  handoff the new leader starts with fresh alert state; a DB outage could
  therefore take up to the failure threshold again to alert. No duplicate alerts
  occur while one leader is stable.
- In-flight work at the moment of leadership loss is not cancelled; loops
  finish their current tick, and most work is claim/unique-constraint based.
- **Sandbox tokens in multi-instance staging/demo:** sandbox session tokens are
  signed with a key that is random per process unless `SANDBOX_SESSION_KEY` is
  set. If `ALLOW_SANDBOX=true` on multiple instances, every instance must share
  the same `SANDBOX_SESSION_KEY` or tokens minted by one instance will return
  401 on another. Production has the sandbox disabled
  (`/api/public/status` → `demoSandboxEnabled:false`), so this does not affect
  production logins.

## Connection budget (production)

Measured on the live database with a read-only Render one-off job on
2026-12-31:

- Render Postgres plan: **`basic_256mb`**; `max_connections = 103`; connection
  pooling (`pgbouncer`): **none**.
- Database instance is shared: **~40 connections** are used by co-located
  Portfolio apps (foundrysignal, shield, orzaryn, mesh, etc.); Tessera alone was
  using 2 at idle.
- Render deploys scaled services **one instance at a time**, so peak app
  instances during a deploy is **N + 1**, not 2N.

With the production settings (`SQL_POOL_MAX=16`, `SQL_POOL_RESERVE=4`,
`numInstances=2`):

| State | Tessera app connections | Plus co-located apps (~40) | Headroom vs 103 |
| --- | --- | --- | --- |
| Steady state (2 instances × 16) | 32 | ~72 | ~31 |
| Rolling deploy peak (3 instances × 16) | 48 | ~88 | ~15 |

Administrative/system connections (`withSystemDb` on the leader, pre-deploy
migrations, one-off jobs, and the leader lock included inside the pool) add a
few temporary connections during deploys; the ~15-connection margin is sized to
absorb them plus normal variance in the other apps. **Do not raise
`SQL_POOL_MAX`, add a third instance, or enable Node clustering without
recalculating this table and confirming current connection usage on the shared
database.** A third instance at 16 would put a 4-instance deploy peak at 64 app
connections; plus the ~40 co-located connections that is already ~104, over the
103 limit. The DB connection ceiling — not CPU — is the binding constraint at
that scale. Enabling Render's PgBouncer could help with ordinary request
connections but is incompatible with the session advisory lock unless leader
election is redesigned as a table lease.

The code fallback when `SQL_POOL_MAX` is unset is 25/5 (safe for a single
instance: 25 + ~40 co-located = ~65 of 103). Production explicitly sets
16/4 in the service environment and in `render.yaml`; keep those in sync.

## Tuning reference

```dotenv
SQL_POOL_MAX=16
SQL_POOL_RESERVE=4
SQL_POOL_CONNECT_TIMEOUT_MS=15000
SQL_POOL_IDLE_TIMEOUT_MS=30000
SQL_REQUEST_WAIT_TIMEOUT_MS=10000
HTTP_KEEP_ALIVE_TIMEOUT_MS=95000
HTTP_HEADERS_TIMEOUT_MS=100000
BACKGROUND_JOBS_LEADER_ELECTION=true
BACKGROUND_LEADER_POLL_INTERVAL_MS=10000
BACKGROUND_LEADER_HEARTBEAT_MS=10000
```

- `SQL_REQUEST_WAIT_TIMEOUT_MS` shortens queue wait for interactive users; too
  short turns normal bursts into 503s, too long makes users wait instead of
  retrying. 10 s is a starting point, not a benchmarked optimum.
- Raising `SQL_POOL_MAX` does **not** create CPU capacity. Production runs
  `2c-4g` per instance (`render.yaml`); the shared managed Postgres has its own
  CPU/RAM limit.
- `BACKGROUND_LEADER_*` values are shown for production; local tests used shorter
  poll/heartbeat values to exercise handoff quickly.

## Load test tooling and measured results

[`scripts/load-test.mjs`](../scripts/load-test.mjs) is a dependency-free
concurrency probe. It refuses non-local targets unless `--allow-live` is passed;
`--xff` (distinct simulated client IPs) is allowed only against localhost and
requires the server to run with `TRUST_PROXY=1`.

```bash
# Local production-mode server with ALLOW_SANDBOX=true (and a shared
# SANDBOX_SESSION_KEY if more than one instance is behind the target URL):
node scripts/load-test.mjs \
  --base=http://127.0.0.1:3000 \
  --path=/api/v1/billing/overview \
  --sandbox --xff --concurrency=30 --duration=8
```

Do not run a high-concurrency probe against production without an explicit
maintenance window and owner approval.

### Earlier single-instance result

Local Windows dev host, app in production mode with the production Postgres
rate-limit store, local PostgreSQL 17 with the full schema, 30 simulated clients
on `/api/v1/billing/overview` for 8 s:

| Metric | Before | After (pool 25 / 20 slots) |
| --- | --- | --- |
| Requests completed | 32 | 128 |
| HTTP 200 | 2 | 128 |
| Client errors/timeouts | 30 | 0 |
| Requests/sec | 2 | 13.9 |
| p50 / p95 latency | 570 / 623 ms | 1983 / 4338 ms |

`/api/health` stayed at 89–283 ms and `/api/version` at 136 ms during the
20-client run. Absolute latency on the shared dev machine is noisy and is not a
production SLO; the before/after difference is the deadlock being removed.

### Multi-instance local verification (2026-12-31)

Setup: local PostgreSQL 17, **two** production-mode app instances on ports
3987/3988, each `SQL_POOL_MAX=16` / `SQL_POOL_RESERVE=4` (12 tenant slots),
`BACKGROUND_JOBS_LEADER_ELECTION=true`, poll 2 s / heartbeat 3 s for fast
handoff, shared `SANDBOX_SESSION_KEY`, and a local round-robin HTTP proxy on
port 3990. `/api/health` was polled on both instances every 200 ms during each
run.

**Leadership and failover**

- Both instances started: instance A reported `isLeader:true`,
  `jobsRunning:true`; instance B reported `isLeader:false`, `jobsRunning:false`.
- `pg_locks` showed exactly **1** advisory lock held by **1** session.
- `service_health_samples` increased by exactly 1 over a 15 s interval (only the
  leader's health monitor/SLO loop was writing).
- Killing the leader (A) caused B to acquire the lock and report
  `isLeader:true`/`jobsRunning:true` within ~2 s (local poll interval); the
  advisory-lock count remained 1. Restarting A brought it back as a follower.
- Across the sampled load runs there were **0 zero-leader polls, 0 multi-leader
  polls and 0 leader changes**.

**48-client load through the two-instance proxy (12 s)**

- 142 total, **142 HTTP 200**, 0 errors, 7.5 req/s, p50 5.10 s, p95 7.28 s.
- Per-instance maxima: `concurrency.active` = 12 on both; queued
  `concurrency.waiting` = 18 (A) / 12 (B); `pool.waiting` = **0**; max
  `pool.total` = 15/14 of 16.
- `/api/health`: 0 errors on both, max latency 503 ms (leader A) / 2218 ms
  (follower B) under the local CPU contention.

**96-client overload through the two-instance proxy (18 s)**

- 237 total: **231 HTTP 200, 6 HTTP 503 (2.5% shed)**, 0 client errors,
  8.9 req/s; p50 10.06 s, p95 12.62 s.
- Per-instance maxima: `concurrency.active` = 12; `concurrency.waiting` = 38
  each; `pool.waiting` = **0**; `pool.total` = 15/14 of 16.
- `/api/health`: 0 errors, max latency 512 ms / 454 ms. One leader throughout.

The 503s are the intended fast-fail path: requests that waited the full 10 s for
a tenant slot got `503` + `Retry-After: 1` instead of stalling the pool or
blocking health probes.

**Matched single-instance comparison (same host, same 16/4 pool)**

| Load | Two instances | One instance (direct) |
| --- | --- | --- |
| 24 clients, 10 s | 99×200, 8.0 req/s, p50 2.51 s, p95 4.54 s | 116×200, 9.5 req/s, p50 2.50 s, p95 2.89 s |
| 48 clients, 12 s | 142×200, 7.5 req/s, p50 5.10 s, p95 7.28 s | 168×200, 10.4 req/s, p50 3.74 s, p95 6.75 s |

**Honest interpretation:** on this 4-core dev host (already ~63% CPU busy with
other work, running `tsx` server processes plus local PostgreSQL and the load
generator), two app instances **did not increase throughput**; the extra process
competed for the same CPU and the single local Postgres, while per-instance
tenant slots dropped from 20 to 12. The multi-instance run did demonstrate
correct single-leader behavior, reserved-pool headroom (`pool.waiting=0`) and
clean 503 shedding under overload. Production runs each instance on its own
dedicated `2c-4g` plan, so two instances add CPU and redundancy there, but the
shared `basic_256mb` Postgres may still be the bottleneck. This local result is
why a real staging benchmark is required before claiming a specific throughput
multiplier.

## Staging benchmark (2026-12-31)

The Render workspace is on Hobby Tier and already had **25/25 services**
(23 web services + `portfolio-db` + `meshwork-kv`), so Render rejected creating
an isolated staging web service and Postgres (`400 Hobby Tier is limited to 25
services`). The temporary empty `Staging` Render environment was removed. With
owner approval, staging was built on the existing UpCloud host instead, fully
isolated from production and from the live apps on that host:

- Dedicated PostgreSQL 18 cluster on `127.0.0.1:55432` with its own data
  directory `/var/lib/tessera-staging/pgdata` and database `tessera_staging`
  (roles `tessera_staging_admin` / `tessera_app`); the live PostgreSQL cluster
  on port 5432 was not touched.
- App copied from committed source `63d38fc` and built under
  `/opt/tessera-staging/app`; systemd units `tessera-staging-postgres`,
  `tessera-staging-a` (port 3100) and `tessera-staging-b` (port 3101), with a
  benchmark-only loopback proxy `tessera-staging-lb` (port 3110, now stopped).
- Staging env mirrors production request settings (`SQL_POOL_MAX=16`,
  `SQL_POOL_RESERVE=4`, leader election enabled, `ALLOW_SANDBOX=true`, shared
  `SANDBOX_SESSION_KEY`), with no Paystack/Resend/Gemini credentials.
- UFW allows only SSH, HTTP and HTTPS; the staging proxy/PG bind loopback and
  ports 3100/3101 are not exposed externally. Production was not modified or
  load-tested.

`scripts/load-test.mjs` was run on the staging host at concurrency 24, 48, 96,
384 and 800 with `--xff` (distinct synthetic client IPs), while
`/api/health` was sampled every 250 ms per instance. Full method, CPU samples
and the complete matrix are in
[STAGING_BENCHMARK_2026-12-31.md](./STAGING_BENCHMARK_2026-12-31.md).

| Clients | 1 inst req/s | 1 inst p50 / p95 | 1 inst 503s | 2 inst req/s | 2 inst p50 / p95 | 2 inst 503s |
| --- | --- | --- | --- | --- | --- | --- |
| 24 | 62.8 | 374 / 429 ms | 0% | 89.5 | 251 / 434 ms | 0% |
| 48 | 68.4 | 697 / 755 ms | 0% | 100.6 | 471 / 575 ms | 0% |
| 96 | 68.0 | 1391 / 1486 ms | 0% | 100.0 | 894 / 1258 ms | 0% |
| 384 | 62.0 | 5939 / 6448 ms | 0% | 94.7 | 3682 / 4523 ms | 0% |
| 800 | 74.5* | 10018 / 10651 ms | **18.31%** (542) | 95.8 | 8014 / 8811 ms | **0%** |

*1-instance 800-client total includes 542 fast 503s; successful 200 throughput
was 80.6 req/s.

Across every run: `pool.waiting = 0`, health-monitor errors = 0, no 429s,
max pool total 14-15 of 16, and exactly one leader (A) / one follower (B) with
0 zero-leader or multi-leader polls. `concurrency.waiting` was the queue under
load: at 800 clients it peaked at 789 (1 instance) vs 409 (2 instances).

CPU samples during 96-client runs show the app Node process as the main
bottleneck: ~120% CPU on one instance (~93-96% per process with two), while all
Postgres backends together used ~50-65% of one core and the shared 4-vCPU host
was ~86% busy with two instances plus the load generator/sampler. **PgBouncer is
not indicated** (connection waits were zero and the leader lock needs a direct
session connection); a DB plan upgrade is not supported by this evidence yet.

**Decision:** production remains at **2 instances**. Two instances cost 2x the
2c-4g web compute but deliver ~42-53% more throughput at 24-384 clients, lower
latency/queueing, and avoid the 18% 503 shedding seen with one instance at 800
clients. If expected peak API concurrency stays below roughly 200-300 clients,
one 2c-4g instance still served every request with 200s; scaling back to one is
an easy cost choice. For higher scale, add app CPU/instances within the
100-connection budget or profile the Node hot path rather than enabling
PgBouncer; revisit the DB plan only if Postgres CPU/latency becomes the binding
constraint.

### HEAD re-verification (2026-12-31, single instance, commit `2ac205f`)

Re-ran the probe against current HEAD code after the day's commercial slices
(connector delivery in the lifecycle tick, credit-note endpoint, Better Auth
landing): one production-mode instance (`tsx server.ts`, `SQL_POOL_MAX=16`,
`SQL_POOL_RESERVE=4` → 12 tenant slots, leader election on) on the local
Windows host against local PostgreSQL 17, `/api/v1/billing/overview` with
`--sandbox --xff`, while `/api/health` was sampled every 250 ms.

| Clients | Requests | HTTP 200 | HTTP 503 | Client errors | Req/s | p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- |
| 24 | 119 | 119 | 0 | 0 | 10.1 | 2273 / 2838 ms |
| 96 | 214 | 214 | 0 | 0 | 10.5 | 8803 / 9243 ms |
| 384 | 637 | 211 | 426 (67% shed) | 0 | 27.8 | 10981 / 11885 ms |

Health sampling across all runs: 139 polls, **0 errors**; `pool.total` peaked at
15 of 16; **`pool.waiting` never rose above 0** (the slot limiter absorbs the
queue before the pool does); `concurrency.active` saturated at the 12-slot
limit while `concurrency.waiting` peaked at 372 under the 384-client run; the
single instance reported `isLeader:true` on every poll. No client timeouts or
hangs at any level — overload degraded to fast 503s with `Retry-After: 1`,
exactly the designed shed path.

Absolute throughput/latency here is **not** comparable to the UpCloud staging
numbers above: this run used an uncompiled `tsx` process sharing a busy 4-core
dev host with PostgreSQL and the load generator itself, whereas staging ran a
built bundle on a dedicated host. The invariant being re-verified at HEAD is
structural — pool never queues, health never fails, shedding is clean, one
leader throughout — and it holds. No tuning change was warranted.

## Operational checks

```bash
# Confirm one leader among the production instances (repeat; Render load-balances):
for i in $(seq 1 20); do
  curl -s https://tessera.aiazimara.com/api/health \
    | jq -c '{commit, pool, concurrency, backgroundJobs}'
done

# Render CLI:
render services instances srv-dciuum8u01pc73alddsg --output json
render logs -r srv-dciuum8u01pc73alddsg --limit 100 | grep background-leader

npm run smoke:prod
```

- `pool.waiting > 0` or `concurrency.waiting` sustained non-zero means saturation;
  `pool.total` approaching `pool.max` on both instances is the signal to slow
  down traffic or scale within the DB connection budget.
- A rising 503 rate while health probes stay fast means the tenant-slot queue is
  doing its job; investigate query latency or add capacity (CPU/DB plan) rather
  than removing the guard.
- `backgroundJobs.jobsRunning` must be `true` on exactly one instance at a time
  (brief handoff windows during deploys/crashes are expected).
