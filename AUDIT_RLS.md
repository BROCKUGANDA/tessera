# AUDIT_RLS.md — Tessera Row-Level Security rollout (staging gate record)

Scope: PostgreSQL RLS as defense-in-depth for tenant-root tables + per-request tenant-scoped client wrapper.
Staging DB: localhost:5433/tessera (SQL_USER=tessera). `npm test` green before wrapper rollout and final (24 pass / 0 fail); `npx tsc --noEmit` clean before and after.

## 1. Wrapper design (src/db/index.ts + src/db/tenant.ts + server.ts wiring)

The app pool reuses clients, so a bare `SET app.tenant_id` would leak the previous request's tenant into the next borrower. Implemented per-request tenant-scoped client wrapper:

- `tenantScope()` middleware (mounted globally before every `/api*` route) checks out **one exclusive `pg.Client` per request** via `pool.connect()`, binds the request's drizzle `db` to it inside an `AsyncLocalStorage` context, applies tenant GUCs, and **releases the client with every tenant GUC reset (`RESET ROLE`, `RESET app.tenant_id`) when the response closes** (`close`/`finish`, double-release guarded).
- `src/db/index.ts` exports `db` as a Proxy that resolves to the request's checked-out client's drizzle instance inside a request (fallback: shared pool drizzle outside request contexts, tenant GUC never set there → fail closed). **Every existing query site (`db.select()...` in 18 route/service files) automatically runs on the request's exclusive client** — no per-site rewiring.
- After `requireAuth` resolves the actor, `requireAuthScoped` (server.ts) runs `applyTenant`: sets `app.tenant_id = actor.organizationId`; `platform_admin` actors get `SET ROLE platform_admin` (explicit BYPASSRLS role) — the **only** platform-wide bypass, never derived from the tenant GUC.
- Unauthenticated/public requests: tenant GUC reset (fail closed). `/api/sandbox/*` pins `org_demo_meridian` (demo sandbox org).
- Wrapper **proven before RLS was enabled** (harness: concurrent + sequential requests through the real middleware): per-request tenant var correct (`orgA`/`orgB` isolated), sequential reuse of the same pooled client showed **no leak** (borrower saw its own tenant, not the previous request's), `platform_admin` actor saw `current_user=platform_admin`, null-tenant request fail-closed empty. Isolation re-proven after RLS enable as non-superuser `rls_proof` role (below).

## 2. Policy SQL applied (node pg script, env SQL_USER/SQL_PASSWORD exported; `apply_rls.cjs`)

Tenant-root tables = every table with an `organization_id` column (**49**, incl. nullable-org `compliance_requests`, `security_events`, `sessions`, `webhook_events`):

```
ALTER TABLE public."<t>" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public."<t>"
  USING (organization_id = current_setting('app.tenant_id', true)::text);
```

- `current_setting` unset → NULL → zero rows (fail closed); proven.
- Policy acts as WITH CHECK for INSERT/UPDATE: insert without/with mismatched tenant var rejected; matching-tenant insert allowed; cross-tenant insert blocked.
- **Global tables public path** (no org column): `roles`, `permissions`, `promo_codes`, `feature_flags`, `contact_requests` → `ENABLE ROW LEVEL SECURITY` + `CREATE POLICY public_access USING (true) WITH CHECK (true)` (public read/insert works unauthenticated; contact form smoke 201).
- **platform_admin bypass only via explicit role**: role `platform_admin` created `BYPASSRLS NOLOGIN`, granted `ALL ON ALL TABLES` (+sequences) so `SET ROLE platform_admin` (wrapper, platform_admin actors only) bypasses RLS platform-wide. Tenant-var forgery gives nothing: forged `app.tenant_id='org_fake'` → zero rows; `SET ROLE platform_admin` → all rows visible. No bypass clause inside the tenant policy.
- Roles created for verification/least-privilege: `platform_admin` (BYPASSRLS), `rls_proof` (non-superuser, NOBYPASSRLS test role). Runtime connection role unchanged (`tessera`).

Schema-code changes for this task: none (wrapper is runtime code only), so `npx drizzle-kit push --force` was **skipped** per mandate (push only for schema code changes); all RLS ALTERs ran through the node pg script with `SQL_USER`/`SQL_PASSWORD` exported from .env.

## 3. Staging gate results (per tenant)

Tenants: `org_demo_meridian`, `org_demo_helios`.

- Before enable: snapshot counts per tenant/table (baseline) — tenant-root totals **meridian 188 rows / helios 6 rows**; `npm test` green; `tsc --noEmit` clean; dev server up; sandbox session minted; smoke `/api/v1/me`, `/api/v1/home`, `/api/v1/discover`, `/api/v1/org/overview` all **200** with sandbox token (org_admin).
- Enable order: **one table first (`teams`)** → RLS fail-closed proof as `rls_proof` (unset 0 rows; meridian var → 3 meridian rows only, helios 0; helios var → 1; forged var → 0; `SET ROLE platform_admin` → 4) → smoke re-run green → **batched** the remaining 48 tenant-root tables in 4 batches of 12 + the 5 global public-path tables, **smoke re-run after every batch: all 200** (me/home/discover/org-overview), personas member / relationship_manager / org_admin / platform_admin all green.
- Cross-tenant SQL gate as `rls_proof`: unset tenant tables zero rows; meridian sees only meridian rows in `organization_members` (2), helios tenant invisible; public-path tables readable unset (`contact_requests` 53, `roles` 5).
- After enable: per-tenant counts snapshot identical to baseline (meridian 188 / helios 6, per-table diffs none) → no data drift from RLS rollout.

## 4. Failures rolled back

**None.** No table's smoke broke at any batch step, so no `ALTER TABLE ... DISABLE ROW LEVEL SECURITY` rollback was needed. One gate failure was **not** a table rollback: `platform_admin`-persona sandbox requests 500'd ("Failed to initialize demonstration workspace", insert `roles` permission denied) because the wrapper's `SET ROLE platform_admin` dropped the superuser's table grants; fixed by granting `ALL ON ALL TABLES` (+ sequences usage) to the `platform_admin` role — platform_admin persona then 200 on `/api/v1/platform/overview`, `/api/v1/org/overview`, `/api/v1/me`. Recorded here as corrected, not rolled back.

## 5. Remaining risk

1. **Runtime role `tessera` is superuser** (`rolsuper`), and superusers bypass RLS even with FORCE — policies proven enforced only for non-superuser roles (`rls_proof`). Before this is real defense-in-depth for app traffic, switch runtime to a least-privilege role (e.g. `tessera_app`, grants staged) and re-run the gate.
2. Under such a downgrade, unauthenticated tenant-table reads fail closed by design: public invitation preview (`workspace_invitations` by tokenHash) and public referral tracker (`referral_links` by code) would 404/empty until per-route public policies; `compliance_requests` public intake inserts `organization_id: null` (nullable-org table) and would need a public path policy; `/api/sandbox/session` first-run seeds `org_demo_helios` rows under the meridian pin.
3. Tables without an `organization_id` column (child tables e.g. `agent_versions`, `introduction_messages`, `a2a_nonces`, plus `organizations`/`users`) are **not** RLS-covered by this rollout per spec; tenant isolation there still relies on app-level filters (known gaps in AUDIT_DBLAYER.md §1.4).
4. `platform_admin` BYPASSRLS role bypasses RLS platform-wide for platform_admin actors by design; any future least-privilege runtime must keep `SET ROLE platform_admin` wrapper-only.
5. Background `startRetryConsumer()` ticks run outside request contexts on the fallback shared-pool drizzle with tenant GUC unset → fail closed under a downgrade; wrap ticks with the platform_admin role or per-tenant context before downgrading.
6. Detached post-response promises (e.g. contact confirmation email) may outlive the request client's release and fall back to the shared pool (unset tenant, fail closed; superuser-bypassed today).


---

## 6. Addendum — least-privilege runtime role switch test (follow-up), rolled back

Tested switching the runtime pool from `tessera` (superuser) to `tessera_app` (created `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`, granted `ALL ON ALL TABLES`, sequence usage, schema usage, default privileges for owner `tessera`, membership `platform_admin` so the wrapper's `SET ROLE platform_admin` bypass keeps working; drizzle push admin creds `SQL_ADMIN_USER=tessera` kept separate, `.env SQL_USER` left `tessera`, switch tested via env override `SQL_USER=tessera_app SQL_PASSWORD=tessera_app_staging` at dev-server start).

Wrapper changes needed for the switch (kept, safe under `tessera` too):
- `requireAuthScoped` skips re-running `requireAuth`/`applyTenant` when `req.actor` is already set (stacked `/api/v1` mounts used to re-run sandbox bootstrap + tenant re-scoping; double seed re-ran under the tenant-scoped role and broke null-org seed rows).
- `tenantScope` pre-resolves verified sandbox (`sbx.`) tokens to `org_demo_meridian` with bootstrap bypass (`SET ROLE platform_admin`) before auth; `/api/sandbox/*` bootstraps role-bypassed; `applyTenant` re-scopes per actor afterwards.
- `platform_admin` role granted `ALL ON ALL TABLES` + sequence usage (bootstrap inserts under `SET ROLE platform_admin`).

Gate under `tessera_app` (env override): sandbox smoke **green** — session mint 200, `/api/v1/me|home|discover|org/overview` 200 org_admin; personas member/relationship_manager 200/200/200/403(role gate, expected), org_admin & platform_admin all 200 incl. `/api/v1/platform/overview` 200; public `/api/public/status` 200, contact 201, invitation 404(expected). RLS proofs as `tessera_app`: unset zero rows; meridian var → 3 meridian teams, helios blocked 0; matching-tenant insert allowed; cross-tenant insert blocked; helios var → 1, meridian blocked; unset again zero; `SET ROLE platform_admin` sees all tenants. `npm test` 24 pass / 0 fail; `tsc --noEmit` clean.

**Breakage found → rolled back to `tessera`**: SSO session auth (`Bearer <minted tessera-sso JWT>` → `/api/v1/me`) returns **401 "SSO session is no longer valid for this organization"** under `tessera_app` because `requireAuth` Path3 queries `organization_members` **before** any tenant GUC is applied (pre-actor chicken-and-egg: RLS fail-closed zero rows). Same class of breakage expected for Firebase Path2 (membership lookup before actor org) and API-key Path0 (`api_keys` lookup by hash before org known). After rolling the dev server back to default `tessera` env, SSO me 200 and full smoke green again.

Remediation before re-switching (not done, needs auth.ts pre-scoping): inside `requireAuth`, apply the tenant GUC from `sessionClaims.org` (Path3) / resolved `orgId` (Path2) / key-row org after a bypass-scoped lookup (Path0) **before** the membership/lookup queries, then let `applyTenant` re-apply per actor. Until then runtime stays `tessera`; RLS policies remain enforced for non-superuser roles (proven above) but bypassed for the superuser app connection (see §5 risk 1).
