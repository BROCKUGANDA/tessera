# Production Verification — 2026-12-22

Service: https://tessera.aiazimara.com (Render `srv-dciuum8u01pc73alddsg`, Frankfurt).

## Final migration + verification (01:00 UTC, commit `a8a0804`)

- **Defect found:** production logs `2026-12-22 00:22:28` showed `Passkey challenge store write failed: Failed query: insert into "webauthn_challenges" …` — the deployed passkey code required `webauthn_challenges`, absent from the production DB (local/production drift: local had `webauthn_challenges` only; production had `billing_adjustments`/`service_health_samples` only).
- **Fix:** added `scripts/migrations/20261222_webauthn_challenges.sql` and an idempotent forward-only runner `scripts/migrate.mjs` (ledger `public.schema_migrations`), wired into `scripts/db-pre-deploy.mjs` before RLS and exposed as `npm run db:migrate`. Stray tracked files `tb.txt`/`tp.json` removed (commit `a8a0804`).
- **Applied to production** via a temporary, audited Render Postgres IP allowlist entry (`cidr=<operator-ip>/32, description=temp-webauthn-migration-20261222`), then cleared: `ipAllowList=[]`.
  - `20261222_webauthn_challenges.sql` and `20261222_billing_adjustments_health_samples.sql` recorded in `schema_migrations`.
  - Production now **84 tables** = 83 schema tables + `schema_migrations`; **zero drift** vs local schema (tables and columns compared programmatically).
  - Grants: `tessera_app` has SELECT/INSERT/UPDATE/DELETE; `platform_admin` all privileges; RLS remains disabled on this global pre-auth table (documented exception).
- **Live verification:**
  - `POST /api/v1/auth/passkeys/options` → HTTP 200, challenge row written to `webauthn_challenges` (`login:elena.vance@meridian.example`, `not_expired:true`); test row deleted afterwards (0 rows remain).
  - `scripts/verify-rls.mjs` against production as `tessera_app`, `2026-12-22T00:57:17Z`: `passed:true`, `superuser:false`, `bypassRls:false`, `createRole:false`, **84 tables**, **74 RLS enabled / 74 policies**, 51 tenant + 18 child tables checked across 2 organizations, `failures:[]`.
  - Deploy `dep-dcksmvp42hec739117ng` at `a8a0804291` — `live` `2026-12-22T01:00:33Z`; `/api/health` 200 connected; Render logs clean; `npm run smoke:prod` 7/7 PASS.

## Latest deployment (prior pass)

- **Commit:** `48be8614829e75538a428b98ad56690d935f6754` (code), deployed as `dep-dcksakqjnfac73bhfjog` — `live` at `2026-12-22T00:34:04Z`.
- Earlier verified code deploy: `dep-dcks19m7bikc73af6hqg` at commit `67591a3c9f`.
- Health after cutover: `/api/health` 200, `database:connected`, `aiConfigured:true`, uptime reset to new instance (39s at `00:34:39Z`).
- Final smoke at `2026-12-22T00:34:37Z`: **7/7 PASS** — health, public status, OpenAPI 3.1.0 (44 paths), unsigned Paystack webhook 401, unauthenticated platform API 401, unauthenticated SCIM 401, home security headers (HSTS, nosniff, referrer, permissions, CSP).
- Render logs after deploy: no errors/role warnings; service live.

## Database least privilege, RLS, and child-table closure

- Migration `scripts/migrations/20261222_billing_adjustments_health_samples.sql` applied to production: `billing_adjustments` (organization-scoped) and `service_health_samples` (global ops) created; 82 public tables now.
- `scripts/apply-rls.mjs` production result: `{"ok":true,"tenantTables":51,"childTables":18,"publicTables":5,"appRole":"tessera_app"}`.
- `scripts/verify-rls.mjs` with least-privilege `tessera_app` at `2026-12-22T00:30:31.136Z`:
  - `databaseUser=tessera_app`, `superuser=false`, `bypassRls=false`, `createRole=false`
  - tables 82, rlsEnabled 74, policies 74, tenantTablesChecked 51, childTablesChecked 18, organizationsTested 2
  - `passed:true`, `failures:[]`.
- 18 child tables now have parent-join tenant policies (`agent_*`, `consent_revocations`, `integration_scopes`/`sync_runs`, `intent_constraints`/`exclusions`, `introduction_approvals/events/messages/participants`, `match_explanations/feedback`, `relationship_evidence`, `salon_event_rsvps`).
- **Documented exclusions (8 tables without tenant RLS):** `organizations`, `users`, `user_profiles`, `notification_preferences`, `expertise_records`, `skills`, `a2a_nonces`, `service_health_samples` — root/identity/user-global/static/global-ops tables filtered by application logic; not child tenant records. This is the remaining CR-013 limitation.
- Production lifecycle manual run with `tessera_app`: `errors:[]` at `00:14:06Z`; health samples begin inserting at `00:34:11Z`.

## Provider PITR restore drill

- Render Postgres recovery API: `recoveryStatus=AVAILABLE`, `startsAt=2026-12-19T05:03:58Z`.
- Created isolated recovery DB `dpg-dcks5rm1egvs73bk2l10-a` at `00:23:10Z` from restore time `2026-12-22T00:12:30Z`; observed available `00:26:38Z` (~3m28s).
- 80/80 tables and key counts matched; per-table difference only `webhook_events` (prod 9 vs snapshot 4, smoke-test inserts after restore point). Applied migration+child RLS on isolated instance; verify passed at `00:28:40Z`; deleted recovery DB (`HTTP 204`).
- Temporary production DB IP allowlist entries were removed after verification (`ipAllowList=[]`).

## Monitoring and SLO baseline

- Render health check `/api/health`; owner failure notifications `emailEnabled=true`, `notificationsToSend=failure`.
- In-process health monitor deployed (`ENABLE_HEALTH_ALERTS=true`) + persisted samples enabled (`ENABLE_SLO_SAMPLES=true`).
- First persisted health sample stored `2026-12-22T00:34:11Z` (DB UTC), second `00:35:01Z`; 2/2 healthy; 2 ms latency; baseline window 30 days completes **2027-01-21**.
- `slo-report.mjs` updated to emit UTC timestamps explicitly; baseline is **not complete** (0 covered days, expected).

## Provider smoke and remaining auth gap

- WorkOS API read-only: 200; users 0, organizations 1 (`Test Organization`/example.com); Google OAuth authorize URL 200; invalid password sign-in 401.
- Attempted live WorkOS Magic Auth for platform owner `otemaach@gmail.com`: HTTP 400 `{"error":"authentication_method_not_allowed","error_description":"Magic Auth is disabled."}`. No user was fabricated; full owner sign-in/email verification requires enabling Magic Auth or password sign-up + email verification in WorkOS dashboard and completing the owner flow. **CR-019 remains open.**
- Resend: verified domains aiazimara.com, securevoiceai.me, svalley.tech; sender corrected to `contact@aiazimara.com`; live smoke accepted HTTP 200 (`01a29b18-fe76-7330-81f6-629f4e853c57`).

## Paystack / finance

- Live account read-only: 10 transactions, all `abandoned`, 0 settled; no successful payment yet.
- Current code supports both new `Paystack-Signature` timestamped header (300s replay window) and legacy `X-Paystack-Signature`; unit tests pass.
- Refund/dispute webhooks now record `billing_adjustments` (pending/processed/failed refunds; dispute create/remind/resolve), void invoices and audit/security events on adverse outcomes.
- Reconciliation run `2026-12-22T00:32:11Z`: localRows 0, remoteRows 10, localSettled 0, remoteSettled 0, matched 0, adjustments `[]`, mismatches `[]`, `reconciled:true`.
- Finance export summary `2026-12-22T00:32:24Z`: rows 0 (demo excluded), tax ID/country columns included for finance processing; tax rates/filings remain finance/legal configuration.

## Local verification and CI status

- `npm run lint` PASS; `npm test` **53/53 PASS**; `npm run build` PASS; `npm run security:scan` PASS (303 tracked files at time of run; re-run after docs).
- GitHub-hosted CI remains blocked by external account billing lock (`The job was not started because your account is locked due to a billing issue`); self-hosted Deploy workflow queued. Render auto-deploy is active.
- Live paid Paystack checkout/renewal, WorkOS owner sign-in, legal review, independent pen test, SOC2/ISO examination, and rest of 30-day SLO window remain external blockers as recorded in `CRITICAL_RISK_REGISTER.md`.
