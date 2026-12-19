# System Architecture — Tessera

## 1. Topology (Modular Monolith)
Tessera runs as a single, cleanly partitioned TypeScript modular monolith designed for independent service extraction as volume scales:
- **Client SPA (`src/`)**: React 19, Vite 8, React Router 7, Tailwind CSS v4, Motion, Recharts. Communicates exclusively with `/api/*` using short-lived `Authorization: Bearer` tokens (Firebase ID tokens for real accounts; in-memory HMAC-signed sandbox token strictly for the isolated synthetic demo tenant).
- **HTTP & Middleware Entry (`server.ts`)**: Express 4 bound to `0.0.0.0:3000`. Mounts security headers (no `X-Frame-Options` for iframe previews), JSON body limit (`1mb`), per-IP/per-tenant rate limiter, `/api/health`, `/api/public/*`, `/api/sandbox/*`, `/api/a2a/*`, and `/api/v1/*` before mounting `vite.middlewares` (dev) or static `dist/` + SPA fallback (prod).
- **Pure Domain Core (`src/domain/`)**: Zero-I/O, deterministic modules (`introductionStateMachine.ts`, `policyEngine.ts`, `matchEngine.ts`, `intentValidator.ts`, `securityGuards.ts`) verified directly with `node:test`.
- **Application Services (`src/server/services/`)**: `audit.ts`, `ai.ts`, `discovery.ts`, `introductions.ts`, `a2aGateway.ts`, `mcpLayer.ts`, `openapi.ts`.
- **Persistence Layer (`src/db/`)**: Cloud SQL for PostgreSQL accessed lazily via Drizzle ORM and `pg.Pool` Object Method (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`). No startup probes or reconnect loops.

## 2. Multi-Tenancy & Isolation
- Every tenant-root table includes an explicit `organization_id` (or `user_id` for personal private data) foreign key and index; child tables reach their tenant through the parent FK chain (org-resolvable server-side, never trusted from client input), and every query filters by the server-resolved tenant.
- Tenant context is always resolved **server-side** from the verified bearer token and `organization_members` / `sessions` lookup—never trusted from client headers or body alone.
- Sandbox preview sessions are hard-pinned to `organization_id = 'org_demo_meridian'` (`is_demo = true`) and cannot query or mutate non-demo tenants.

## 3. Data Flow & Transactional Integrity
- Mutual-consent identity reveals execute inside a PostgreSQL transaction (`db.transaction`) that verifies all required participant and connector approvals against the **current proposal version** and expiration window before atomically transitioning to `introduction_active`, creating the `introduction_rooms` row, and appending hash-chained `audit_events`.
- Raw database errors are caught in query/service layers, logged internally without private PII, and surfaced to clients as sanitized generic HTTP 500 JSON responses.

## 4. Observability & Health
- `GET /api/health` returns process uptime, timestamp, database readiness (lazy query on explicit probe), and Gemini configuration availability (boolean only—never keys).
- Every sensitive route attaches a `correlationId` (`X-Correlation-Id`) echoed into `audit_events` and response headers.
