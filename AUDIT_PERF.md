# Performance Audit & Budgets — Tessera (measure only, no code changes)

Date: 2026-12-19. Method: read-only. Local dev server started by me on PORT=3002
(`PORT=3002 DISABLE_HMR=true npm run dev`), curl-sampled, then stopped (port closed after kill;
leftover dev servers on :3000/:3001 from other tasks were left untouched). DB probes ran as a
read-only node script (SELECT/EXPLAIN only, session GUC `app.tenant_id` set like the app does).
No repo file was edited; repo working tree dirtiness pre-exists from other tasks.

Environment caveats: local dev = tsx + Express + Vite dev middleware on Windows/node v26; DB = local
Postgres :5433 `tessera` (demo cluster: 3 users, demo org 2 members / 2 invoices) — plans and ms are
demo-scale, not production-scale. `dist/` was built 10:47 today; `src/` newest mtime 11:37 (after the
build) so chunk numbers may lag late edits.

---

## 1. Initial page rendering

### 1a. Public homepage HTML TTFB, local dev (curl GET /, warm)
n=10 sequential samples after warmup: min 205.4 ms / median 214.1 ms / p95 220.1 ms / max 224.6 ms
(total time ≈ TTFB here; HTML shell 2423 B dev, dist/index.html 2714 B). Cold first sample 239.6 ms.
Includes Express + Vite dev middleware + tenant middleware; excludes external Google Fonts CSS
(preconnect present in index.html) and browser parse/render.

**Budget (local dev, warm, p95): TTFB ≤ 250 ms.** Observed 220 ms p95 → 30 ms headroom.
Cold-start first-request budget: ≤ 400 ms (observed 239–349 ms).

### 1b. Production bundle, gzip (static analysis of existing dist/, no rebuild)
| chunk | raw KB | gzip KB | budget gzip KB |
|---|---|---|---|
| index-*.js (entry) | 777.1 | 158.3 | ≤170 |
| vendor-react-*.js | 453.4 | 137.6 | ≤150 |
| vendor-ui-*.js (recharts/lucide/motion) | 444.5 | 126.2 | ≤140 |
| rolldown-runtime-*.js | 0.8 | 0.4 | ≤10 |
| index-*.css | 64.5 | 11.6 | ≤15 |
| **total JS gzip** | | **422.5** | **≤460** |
| total JS+CSS gzip | | 434.1 | ≤475 |

Budgets = observed + ~8% headroom. Unmeasured in browser (no browser): FCP/LCP, font swap,
route-split code for `/app/*` — placeholder budgets n/a until browser timing exists.

---

## 2. API latency baseline — GET /api/health, 20 samples (local dev)

curl total time, n=20: min 205.2 / median 214.6 / mean 221.4 / p95 234.1 / max 348.8 ms.
First (cold) sample 348.8 ms; warm n=19: median 214.3 / p95 220.5 / max 234.1 ms.
`/api/health` runs one `SELECT 1` per request (lazy DB probe) plus per-request tenant client
checkout; not behind apiLimiter.

**Budget: p95 ≤ 250 ms local dev (observed 220 ms warm). Production target ≤ 120 ms p95
(unmeasured here — no prod endpoint reachable).**

---

## 3. Search response sample — GET /api/v1/search

- Unauthenticated (auth reject, n=6): 401 in median 215.3 ms / p95 216.5 ms → auth-rejection floor ≈ 215 ms.
- Sandbox-authenticated (`Bearer sbx.*` org_admin minted via POST /api/sandbox/session — the app's own demo path, which seeds isolated demo-workspace synthetic rows in the demo org only), q=mer, n=10:
  min 261.5 / median 286.9 / p95 298.9 / max 312.1 ms, all HTTP 200 with results.
- Short-circuit q=x (no 5-table selects, sandbox bootstrap still runs), n=5: median 270.4 ms
  → sandbox per-request demo-seed/bootstrap floor ≈ 270 ms; the 5 parallel org-scoped selects add
  ≈ +16 ms median at demo scale.

**Budgets: sandbox search p95 ≤ 350 ms (observed 299 ms). Real-tenant search p95 ≤ 250 ms**
(evidence: 401 floor 215 ms + selects ≈ +17 ms demo scale + SSO-JWT verify unmeasured; auth path has
no per-request seed). Sustained call rate must respect apiLimiter: capacity 240 / refill 8 per s per
IP+baseUrl on /api/v1 → **≤ 8 req/s per IP or 429**; default rateLimit 120 cap / 3 per s.

---

## 4. Database hot queries — org members / invoices (read-only node script, EXPLAIN)

RLS: `tenant_isolation` permissive policies exist on `organization_members` and `invoices`
(rows scoped by `app.tenant_id` GUC, set session-only in the probe).

Q1 org members by org (`SELECT * FROM organization_members WHERE organization_id=$1`, /org/overview):
Bitmap Index Scan on unique `uq_org_member(organization_id, user_id)`; EXPLAIN ANALYZE actual total
0.075 ms (heap 0.075, bitmap index 0.035), planning 3.672 ms first, execution 0.112 ms, rows=2 demo.
Indexes: pkey(id), uq_org_member(org,user) unique, idx_org_members_user(user_id).
**Budget: p95 query exec ≤ 5 ms; planning ≤ 10 ms.**

Q2 users by member ids (`id = ANY($1)`, inArray in /org/overview): Bitmap Index Scan users_pkey,
plan rows 2 cost 9.5. **Budget p95 exec ≤ 5 ms.**

Q3 invoices by org newest-first (`... WHERE organization_id=$1 ORDER BY issued_at DESC LIMIT 30`,
billing overview): demo plan Seq Scan + Sort (quicksort, memory 25 KB), execution 0.141 ms,
planning 4.421 ms first, rows=2 demo. `idx_invoices_organizationId(organization_id)` exists but does
not cover `issued_at DESC` → sort stays; LIMIT 30 bounds it. **Budget p95 exec ≤ 10 ms at scale;
keep sort in memory (work_mem) — alert if Sort Method becomes external.**

Q4 invoice by id+org (`WHERE id=$1 AND organization_id=$2`, /billing/invoices/:id): demo plan Seq
Scan filter, execution 0.052 ms, planning cached 0.165 ms; at scale invoices_pkey(id) expected.
**Budget p95 exec ≤ 5 ms.**

pg_stat_user_tables since cluster start (demo DB, n_live_tup tiny): invoices seq_scan=572 /
idx_scan=8 (heavily seq-scanned historically), organization_members seq_scan=15 / idx_scan=591,
organizations seq_scan=13 / idx_scan=1118, users seq_scan=16 / idx_scan=357.
**Budget (measurable): invoices seq_scan share of scans < 10% at production scale** (currently ~99%
on demo data); hot org_members/users queries stay index-driven (idx_scan dominant, already true).

Caveat: demo cardinality (2 rows) makes planner pick Seq Scan; budgets assume production indexes
above exist and are used.

---

## 5. Queue throughput — n/a (no queue)

No broker queue found: no redis/bullmq/amqp deps (grep hits are false positives inside
"redispatch"). Only `startRetryConsumer` (src/server/services/agentTaskRetry.ts): DB staging-table
poll, interval 15 s default (`AGENT_TASK_RETRY_POLL_INTERVAL_MS`), batch 20 rows/pass
(`AGENT_TASK_RETRY_BATCH`), atomic UPDATE claim, cap attempts → dead_letter. **Queue throughput
budget: n/a.** Redelivery cadence budget if tracked: ≤ 20 rows/pass per consumer at 15 s poll
(observed config only, not load-tested).

---

## 6. Graph rendering — cannot browser

No browser in this environment; relationship graph (src/pages/app/NetworkPage.tsx) and chart renders
unmeasured. Static only: charts via recharts inside vendor-ui chunk 126.2 KB gz. **Budgets deferred
(n/a) until browser timing is available**; do not set numbers from static analysis alone.

---

## Budget summary

| area | metric | observed (local dev) | budget |
|---|---|---|---|
| homepage HTML TTFB | p95 curl GET / | 220 ms | ≤250 ms dev; cold ≤400 ms |
| bundle | total JS gzip | 422.5 KB | ≤460 KB gz (per-chunk table in 1b) |
| API health | p95 /api/health | 220 ms warm | ≤250 ms dev; ≤120 ms prod target (unmeasured) |
| search | p95 /api/v1/search sandbox | 299 ms | ≤350 ms sandbox; ≤250 ms real-tenant |
| auth reject | median 401 /api/v1/search | 215 ms | floor reference |
| DB org members | p95 exec EXPLAIN ANALYZE | 0.112 ms demo | ≤5 ms; planning ≤10 ms |
| DB invoices list | p95 exec | 0.141 ms demo | ≤10 ms; in-memory sort |
| DB invoice by id+org | p95 exec | 0.052 ms demo | ≤5 ms |
| DB scan mix | invoices seq_scan share | ~99% demo | <10% at prod scale |
| API rate | /api/v1 refill | config 8/s per IP | ≤8 req/s per IP sustained (429 beyond) |
| queue | throughput | no broker | n/a; retry ≤20 rows/15 s per consumer |
| graph render | browser FCP | not measurable here | deferred n/a |
