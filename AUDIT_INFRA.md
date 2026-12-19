# AUDIT_INFRA.md — infrastructure availability: Redis / Temporal / pgvector (staging Postgres)

Scope: read-only availability check (2026-12-19) of Redis, Temporal port 7233, and pgvector in the staging Postgres.
Method: bash/curl/redis-cli probes; pgvector checked via a node script (repo `pg@8.23.1` through createRequire on package.json)
after exporting `.env` SQL_USER/SQL_PASSWORD (plus SQL_HOST/SQL_PORT/SQL_DB_NAME/SQL_SSL) into os.environ first.
Result: nothing installed, started, scaffolded, or modified; report only. AUDIT_INFRA.md is the only file written.

## Redis — PRESENT (localhost, IPv4 loopback only)
- `redis-server.exe` PID 22468 LISTENING on 127.0.0.1:6379 (IPv4 only; no [::1]:6379 listener). TCP connect open via bash /dev/tcp and curl 127.0.0.1:6379 ("Established connection"); `redis-cli ping` -> PONG.
  Note: `curl telnet://localhost:6379` fails exit 7 because `localhost` resolves IPv6 first; use 127.0.0.1.
- INFO server: redis_version 8.2.2 (os MSYS_NT-10.0); requirepass empty (CONFIG GET requirepass -> blank, no AUTH locally); aof_enabled 0, rdb_last_bgsave_status ok; DBSIZE 85 keys in DB0.
- No REDIS_* variables in .env / .env.render; repo has no redis/bullmq deps today (AUDIT_PERF.md already notes no broker queue).

Adapter work would need: npm client dep (redis or ioredis; bullmq for queueing) + REDIS_URL-style env convention. Services/credentials: service already reachable at 127.0.0.1:6379 with no credentials locally; production needs AUTH/TLS credentials and a hosted Redis (Render Redis/Upstash) because the loopback binding is unreachable from the render.yaml deploy (envVars sync:false). Risks: shared instance already holds 85 keys -> namespace prefix or logical-DB separation to avoid collisions; AOF off (RDB last save ok) -> restart data-loss window unless persistence configured; IPv4-loopback-only binding today.

## Temporal — ABSENT
- Port 7233: connection refused on 127.0.0.1 and localhost (curl exit 7; bash /dev/tcp refused); netstat shows no :7233 listener on any interface. `temporal` CLI not on PATH; no TEMPORAL_* variables in .env/.env.render; repo has no temporal references (grep hits are "redispatch" false positives).

Adapter work would need: the Temporal service itself is missing entirely - local Windows server (docker/temporalite binary) or Temporal Cloud / self-hosted cluster, plus TEMPORAL_ADDRESS + namespace + API credentials (and TLS certs for Cloud), npm @temporalio/client + worker packages, and rewriting the current DB-staging-table retry consumer (src/server/services/agentTaskRetry.ts, agent_task_retries) onto workflows. Risks: whole new service dependency and credential surface; migration/dual-write semantics from the existing lease-claim retry path; heavy local Windows footprint if self-hosted.

## pgvector — ABSENT in staging Postgres
- Staging Postgres = local cluster from .env: postgres.exe PID 24412 on 127.0.0.1:5433, PostgreSQL 17.11 (Windows msvc build), database `tessera`, connected as .env SQL_USER=tessera / SQL_PASSWORD via os.environ-exported node script (pg@8.23.1, ssl false per SQL_SSL=false). No separate staging service exists in render.yaml; APP_ENV=development local cluster.
- pg_available_extensions: 61 extensions total; query name ILIKE '%vector%' -> zero rows (no pgvector `vector`, no pgvectorscale). pg_extension in `tessera`: only plpgsql 1.0. Closest available text/fuzzy option: pg_trgm@1.6 (not embeddings).

Adapter work would need: pgvector binaries matching this PostgreSQL 17.11 msvc Windows build (or Docker postgres:17-pgvector), CREATE EXTENSION vector as superuser, drizzle-orm pgvector driver package plus migration ADD COLUMN vector(n) for embedding dims. Services/credentials: same SQL_USER/SQL_PASSWORD already in .env suffice locally; superuser/ADMIN creds (SQL_ADMIN_USER/PASSWORD) for CREATE EXTENSION. Risks: Windows msvc binary compatibility with PG 17.11 (compile or prebuilt matching build), service restart after install, migration lock on large tables, RLS policies must cover new vector columns (see AUDIT_RLS), and Render's managed Postgres pgvector availability is unverifiable from this environment (different host) - production adapter plan must re-check there.

## Bottom line
Redis reachable now (no creds, IPv4 loopback); Temporal entirely absent (service + CLI + env); pgvector absent from staging Postgres 17.11 (61 extensions, no vector). Per GOAL nothing was installed or scaffolded; adapter work above is what each integration would need (services/credentials) plus risks.
