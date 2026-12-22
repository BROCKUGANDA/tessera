# AUDIT_RLS_LEASTPRIV.md — least-privilege runtime role switch (staging gate record)

Follow-up to AUDIT_RLS.md §5 risk #1 (runtime role `tessera` is superuser ⇒ RLS bypassed for app
traffic) and §6 (first switch test rolled back: SSO auth 401 under `tessera_app` because pre-actor
membership lookups fail closed before any tenant GUC). This gate implements the recorded remediation
(pre-scope tenant before actor lookups) and re-runs the switch.

Staging DB: localhost:5433/tessera. `npm test` 24 pass / 0 fail; `npx tsc --noEmit` clean before and after.

## 1. Role + grants (staged, re-verified idempotently via node pg psql-like GRANT script)

- `tessera_app`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` (rolsuper=false,
  rolbypassrls=false) — RLS is enforced for every app connection using it.
- Re-applied idempotent grants (superuser admin `SQL_ADMIN_USER=tessera` unchanged, kept separate
  from runtime creds): `GRANT USAGE ON SCHEMA public`, `GRANT ALL PRIVILEGES ON ALL TABLES/SEQUENCES
  IN SCHEMA public`, database `CONNECT` only (`CREATE` revoked after staging check; `TEMPORARY`
  left at PUBLIC default), `ALTER DEFAULT PRIVILEGES FOR ROLE tessera ... TO tessera_app`
  (tables ALL incl. MAINTAIN, sequences USAGE) so future drizzle-push tables stay readable.
- **Superuser-only catalogs untouched**: 0 grants outside schema `public` (information_schema /
  pg_catalog never granted); `CREATE` on public schema false.
- `SQL_ADMIN_USER`/`SQL_ADMIN_PASSWORD` remain `tessera` (drizzle-kit push admin path only).
- Membership `tessera_app → platform_admin` (non-admin, granted by postgres) kept so the wrapper's
  `SET ROLE platform_admin` bypass keeps working for platform_admin actors under the downgrade
  (see §5 risk #4; wrapper-only discipline).

## 2. Remediation code (kept; safe under `tessera` too — rollback parity re-verified green)

Pre-actor lookups now scope the tenant GUC before RLS-covered queries, exactly per AUDIT_RLS.md §6:

- `src/db/index.ts`: `scopeRequestTenant(orgId)` (set/reset `app.tenant_id` on the request client)
  and `bypassScope(fn)` (`SET ROLE platform_admin` … `RESET ROLE` always, wrapper-only, for rows
  whose org is unknown until read).
- `src/server/middleware/auth.ts` requireAuth: Path0 API key hash lookup bypass-scoped → org from
  `keyRow.organizationId` pre-scoped before `lastUsedAt`/actor; Path3 SSO pre-scopes
  `sessionClaims.org` right after JWT verify (membership re-validation still gates admission —
  revoked/cross-tenant/unknown-user 401s re-proven); Path2 Firebase pre-scopes resolved org
  (`activeOrganizationId ?? org_<userId>`) before provisioning/membership; token-verification-failed
  security event inserted bypass-scoped.
- `src/server/routes/workosSso.ts` establishSession: pre-scope resolved org before provision +
  membership lookup (same chicken-and-egg class).
- `src/server/routes/enterprise.ts` authScim: JWT path pre-scopes `SCIM_JWT_TENANT_ID`; hash path
  bypass-scoped lookup → org pre-scoped before `lastUsedAt`/downstream queries.
- `src/server/services/agentTaskRetry.ts` (AUDIT_RLS.md §5 risk #5 precondition): every
  `startRetryConsumer()` tick now runs on its own checked-out client under `SET ROLE platform_admin`
  (dedicated drizzle instance, audit/notify injected onto it), `RESET ROLE` + release in `finally`
  so no pooled borrower inherits the bypass role. Startup tick + 15s ticks clean under the switch
  (zero `pass failed` in server log).
- System webhook / public-intake paths fail-closed under the downgrade (null-org inserts rejected by
  the tenant policy with the GUC unset) — wrapped wrapper-only bypass after signature/zod validation:
  WorkOS webhook insert (server.ts), Paystack handler invalid-sig insert + post-signature processing
  (billing.ts), public compliance intake insert (server.ts). `appendAuditEvent(params, dbInstance?)`
  and `pushNotification(..., dbInstance?)` gained optional instance params for the tick bypass.

## 3. Switch test (env override only — `.env` secrets untouched)

Started the dev server with `SQL_USER=tessera_app SQL_PASSWORD=tessera_app_staging` (inline env /
REPL `os.environ` before `bash npm start`; `.env` still `SQL_USER=tessera`, `SQL_ADMIN_USER=tessera`;
nothing committed). Pool connected as `tessera_app` (pg_stat_activity verified).

Gate under `tessera_app` — **all green**:
- sandbox session mint 200; `/api/v1/me|home|discover|org/overview` 200 org_admin sandbox token.
- personas member / relationship_manager 200/200/200/403(role gate, expected); org_admin 200s +
  platform 403(expected); platform_admin all 200 incl. `/api/v1/platform/overview` 200 (`SET ROLE
  platform_admin` bypass works under the downgrade).
- SSO session JWT (minted tessera-sso): `/api/v1/me` **200** (the §6 breakage — fixed by Path3
  pre-scope); cross-tenant claim (marcus→helios) 401 "no longer valid"; unknown user 401; valid
  helios member 200. Fail-closed negatives preserved.
- API-key Path0 proof rows (deleted after): meridian key → 200 actor org_demo_meridian; helios key →
  200 org_demo_helios; POST 403 read-only; bogus key 401.
- public `/api/public/status` 200, contact 201 (proof row deleted), compliance intake **201**,
  WorkOS webhook valid signature **200** (proof row deleted; pre-fix it 500'd — corrected below).
- RLS proofs as `tessera_app` directly (node pg): unset tenant → 0 rows (teams 0, helios-filter 0);
  meridian var → 3 meridian teams only, helios invisible (cross-tenant blocked 0); helios var → 1,
  meridian blocked 0; unset again 0; forged `org_fake` → 0; `organization_members` meridian 2;
  `SET ROLE platform_admin` → all 4 teams (wrapper-only bypass intact); after `RESET ROLE` unset → 0.
  Insert proofs: matching-tenant insert allowed; cross-tenant insert blocked (RLS violation);
  unset insert blocked (fail closed). All scratch inserts rolled back.
- `npm test` 24/0; `tsc --noEmit` clean; server log zero retry-consumer errors.

Rollback parity: dev server restarted with default `tessera` env — smoke 200s, SSO me 200,
activity `tessera` only. My changes regress nothing on the superuser runtime.

## 4. Failures found — corrected, not rolled back

1. WorkOS webhook valid-signature 500 under `tessera_app` (null-org `webhook_events` insert rejected
   fail-closed with GUC unset; superuser-bypassed today) → wrapper-only bypass after signature verify;
   re-verified 200. Paystack same class wrapped. Public compliance intake 500 → 201 re-verified.
2. Auth-failure security events lost under downgrade (null-org insert) → bypass-scoped insert; row
   landed, 401 responses unchanged.

No table rollback was needed; no RLS policy changed in this gate.

## 5. Remaining risk (carried from AUDIT_RLS.md §5 unless noted)

- Public tenant-table reads fail closed by design under the downgrade until per-route public
  policies: invitation preview / referral tracker 404/empty (expected, sibling gate parity); §5 risk #2
  unchanged.
- Detached post-response promises falling back to the shared pool (unset tenant) still fail closed
  (§5 risk #6) — unaddressed here; superuser runtime hides it today.
- `tessera_app → platform_admin` membership is required for the wrapper's `SET ROLE platform_admin`;
  it is also an injection-escalation surface — wrapper-only discipline enforced in code (bypassScope
  always RESET ROLE), documented per §5 risk #4.
- Firebase Path2 pre-scope code-reviewed but not exercised live (no mintable Firebase ID token in
  staging); SCIM JWT path not exercised (`SCIM_JWT_SECRET` unset in staging env).
- Runtime default remains `tessera` until staging/deploy flips `SQL_USER=tessera_app` (+ password via
  secret store, never committed); with this remediation the flip is gate-green.
