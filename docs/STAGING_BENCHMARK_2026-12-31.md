# Staging Benchmark - 2026-12-31

## Objective and environment

Run a matched 1-instance vs 2-instance load test of the Tessera API on an
isolated staging stack before deciding whether two production instances are
cost-effective or whether a DB-plan/PgBouncer path is needed.

Render staging was blocked by the workspace's Hobby Tier 25-service limit
(23 web services + `portfolio-db` + `meshwork-kv`; the create call returned
`400 Hobby Tier is limited to 25 services`). The temporary empty Render
`Staging` environment was deleted. With owner approval the benchmark ran on the
existing UpCloud host (`ubuntu-4cpu-8gb-de-fra1`, 4 vCPU / 8 GB, Ubuntu, Node
22.22.1, PostgreSQL 18.7) instead, isolated from production and the live apps:

- App source: committed `63d38fc` (same application code as production
  `f260c22`), extracted to `/opt/tessera-staging/app`, built with
  `npm ci --legacy-peer-deps --include=dev && npm run build`.
- Database: dedicated PostgreSQL 18 cluster on `127.0.0.1:55432`, data
  directory `/var/lib/tessera-staging/pgdata`, database `tessera_staging`.
  The live PostgreSQL 18 cluster on `127.0.0.1:5432` was not touched. All 40
  migrations, RLS apply and demo seed completed against the staging cluster;
  staging `max_connections` is 100.
- Instances: `tessera-staging-a` on port 3100 and `tessera-staging-b` on port
  3101, run by systemd as the unprivileged `tessera-staging` user. Both share
  `SQL_POOL_MAX=16`, `SQL_POOL_RESERVE=4` (12 tenant slots each),
  `BACKGROUND_JOBS_LEADER_ELECTION=true`, `ALLOW_SANDBOX=true` and a shared
  `SANDBOX_SESSION_KEY`. No Paystack/Resend/Gemini credentials are configured.
- Traffic: a loopback round-robin proxy (`tessera-staging-lb`, port 3110) over
  3100/3101 was used for the 2-instance runs; the 1-instance runs went directly
  to port 3100. The proxy was stopped after the benchmark.
- Exposure: UFW allows only SSH, HTTP and HTTPS. Postgres and the proxy bind
  loopback only; ports 3100/3101 are blocked externally. Staging is reachable
  only via SSH on the host.

## Method

`scripts/load-test.mjs` (the committed probe, executed from the app checkout)
was launched against `GET /api/v1/billing/overview` with `--sandbox`, `--xff`
(one synthetic client IP per worker; allowed because the target is localhost),
a pre-created sandbox `org_admin` token (`LOAD_TEST_TOKEN`), and
`--timeout-ms=20000`. Each run sampled `GET /api/health` on the active instance
port(s) every 250 ms for the duration, recording leader/follower/jobs state,
`pool.waiting`, `concurrency.waiting`, active slots, pool totals and health
errors. The health sampler adds ~4 requests/s per instance of minor load.

A 12-client, 5 s warm-up on instance A was discarded. Runs were:

| Label | Instances | Concurrency | Duration |
| --- | --- | --- | --- |
| 1inst-c24 / 2inst-c24 | 1 / 2 | 24 | 20 s |
| 1inst-c48 / 2inst-c48 | 1 / 2 | 48 | 20 s |
| 1inst-c96 / 2inst-c96 | 1 / 2 | 96 | 20 s |
| 1inst-c384 / 2inst-c384 | 1 / 2 | 384 | 25 s |
| 1inst-c800 / 2inst-c800 | 1 / 2 | 800 | 30 s |

The load generator and health sampler ran on the same 4-vCPU staging host as
the app instances and staging Postgres. Absolute numbers are therefore not a
production SLO; the matched relative comparison is the useful result, and the
CPU competition makes the 2-instance gain conservative for production where
each instance has dedicated 2c-4g CPU.

## Results

| Clients | Config | Total | 200 | 503 | Req/s | p50 | p95 | Max conc. waiting | Max pool waiting | Max pool total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 24 | 1 inst | 1273 | 1273 | 0 | 62.8 | 374 ms | 429 ms | 13 | 0 | 14 |
| 24 | 2 inst | 1805 | 1805 | 0 | 89.5 | 251 ms | 434 ms | 11 | 0 | 14 |
| 48 | 1 inst | 1410 | 1410 | 0 | 68.4 | 697 ms | 755 ms | 37 | 0 | 14 |
| 48 | 2 inst | 2048 | 2048 | 0 | 100.6 | 471 ms | 575 ms | 18 | 0 | 14 |
| 96 | 1 inst | 1447 | 1447 | 0 | 68.0 | 1391 ms | 1486 ms | 85 | 0 | 14 |
| 96 | 2 inst | 2089 | 2089 | 0 | 100.0 | 894 ms | 1258 ms | 50 | 0 | 14 |
| 384 | 1 inst | 1914 | 1914 | 0 | 62.0 | 5939 ms | 6448 ms | 373 | 0 | 15 |
| 384 | 2 inst | 2716 | 2716 | 0 | 94.7 | 3682 ms | 4523 ms | 207 | 0 | 15 |
| 800 | 1 inst | 2960 | 2418 | 542 (18.31%) | 74.5* | 10018 ms | 10651 ms | 789 | 0 | 14 |
| 800 | 2 inst | 3621 | 3621 | 0 | 95.8 | 8014 ms | 8811 ms | 409 | 0 | 15 |

*At 800 clients the 1-instance total includes 542 fast 503s (the 10 s tenant
slot wait timeout); its successful 200 rate was 80.6 req/s.

No 429 rate-limit responses occurred; 503s came only from the tenant request
slot queue timing out. Every run reported `pool.waiting = 0` and 0 health
errors. Across all sampled health polls there were **0 zero-leader polls, 0
multi-leader polls and 0 leader changes**: instance A stayed leader
(`jobsRunning=true`) and instance B stayed follower (`jobsRunning=false`).
Exactly one advisory lock was held on the staging cluster throughout.

### CPU samples (96 clients, instantaneous `top`)

| Metric | 1 instance | 2 instances |
| --- | --- | --- |
| App Node process(es) | 119.8% CPU | 96.0% + 93.1% CPU |
| All Postgres backends | ~50-60% CPU total | ~60-65% CPU total |
| Load generator + sampler | ~13% CPU | ~22% CPU |
| Host CPU (us / sy / idle) | 44.0 / 11.3 / 40.2% | 71.5 / 15.0 / 10.5% |
| Observed throughput | 62.1 req/s | 96.6 req/s |

The Node app process - not the Postgres connection pool - is the primary
bottleneck. With two instances plus the load generator and Postgres on one
4-vCPU host, the host is nearly CPU-saturated (~86% busy), explaining why
throughput scales ~1.5x rather than 2x.

## Decision and recommendations

1. **Keep 2 production instances for now.** Two instances deliver ~42-53% more
   throughput at 24-384 clients, lower p50 latency (about 32-38% lower) and
   roughly half the queue depth, and eliminate the 18.31% 503 shedding observed
   with one instance at 800 clients. Production currently runs 2 instances at
   `f260c22`; this benchmark did not change production.
2. **Cost trade-off:** two 2c-4g instances cost 2x the web compute. At 24-96
   clients one instance already returned 100% 200s with p50 0.37-1.39 s; if
   expected peak concurrency is comfortably below roughly 200-300, scaling back
   to one instance is a straightforward cost saving. If 800-client bursts are
   plausible, one instance sheds ~18% of requests.
3. **PgBouncer is not indicated.** `pool.waiting` was 0 in every run and max
   pool usage was 15/16; queueing was the app's tenant-slot limit, not
   connection acquisition. The leader election also uses a session advisory
   lock, which transaction-mode PgBouncer would break.
4. **DB plan upgrade is not yet indicated.** Postgres used far less CPU than
   Node; the connection count is well inside the 100 limit. Revisit the managed
   Postgres plan only if production Postgres CPU/query latency becomes the
   binding constraint. For higher throughput, first profile/optimize the Node
   request path (including the `tsx` runtime) or add app instances within the
   production DB connection budget; a third 2c-4g instance at pool 16 would
   exceed the production connection budget during rollout.

## Staging operations

The isolated staging stack remains installed on the UpCloud host:

- `systemctl status tessera-staging-postgres tessera-staging-a tessera-staging-b`
- `tessera-staging-lb` is installed but stopped/disabled (benchmark only).
- App: `/opt/tessera-staging/app`; env: `/opt/tessera-staging/staging.env`
  (mode 600, staging-only secrets); results: `/opt/tessera-staging/results/`;
  helper scripts: `/opt/tessera-staging/tools/`; Postgres data:
  `/var/lib/tessera-staging/pgdata` on port 55432.
- To rerun the benchmark: start `tessera-staging-lb`, then run
  `bash /opt/tessera-staging/tools/run-bench.sh --base=http://127.0.0.1:3110
  --label=... --concurrency=... --duration=... --ports=3100,3101` as root on
  the host. Stop the proxy afterwards.
- The host's existing live services were verified active after the tests
  (cashweave, cashweave-worker, PostgreSQL 18, seriesight, shadowline, Caddy,
  Redis, GitHub Actions runner). Host load peaked at ~9.5 during the 800-client
  tests and returned to normal; staging remains loopback-only.
