# Production Verification — 2026-12-22

Service: https://tessera.aiazimara.com (Render `srv-dciuum8u01pc73alddsg`, Frankfurt).

## Independent re-verification via in-network Render jobs (02:12–02:15 UTC, deploy `d97215a` live 01:32:54Z)

- **In-network job execution:** Render one-off jobs (`render jobs create srv-dciuum8u01pc73alddsg --start-command …`) run inside the service network with the production env, which is the supported way to run read-only production checks without exposing the database to the internet. Temporary external IP allowlist entries were cleared (`ipAllowList: []`).
- **Production least-privilege proof (CR-001) re-run:** `node scripts/verify-rls.mjs` as job `job-dcktq2ifngtc739bfe1g` at `2026-12-22T02:14:52.325Z`:
  `databaseUser: tessera_app`, `superuser: false`, `bypassRls: false`, `createRole: false`, `tables: 84`, `rlsEnabled: 74`, `policies: 74`, `tenantTablesChecked: 51`, `childTablesChecked: 18`, `organizationsTested: 2`, `passed: true`, `failures: []`.
- **Production data state check:** 84 public tables; 3 users (all demo); 2 organizations (all demo); 0 sessions; 0 WebAuthn credentials; 0 users with MFA secrets; 0 encrypted webhook/remote-agent rows; 111 persisted SLO health samples from `2026-12-22T00:34:11Z` to `2026-12-22T02:13:52Z`; `schema_migrations` has both migrations (`20261222_webauthn_challenges.sql`, `20261222_billing_adjustments_health_samples.sql`, applied `2026-12-22T00:51:19Z`/`00:51:21Z`).
- **Live health at check:** `GET https://tessera.aiazimara.com/api/health` 200 `{status:"ok", database:"connected", aiConfigured:true}`.

## Payment webhook verification fix (2026-12-22, requires deploy)

- **Defect found:** `createPaystackWebhookHandler()` (`src/server/routes/billing.ts`) verified both the new `Paystack-Signature` header and the deprecated `X-Paystack-Signature` header with a single secret (`PAYSTACK_WEBHOOK_SECRET || PAYSTACK_SECRET_KEY`). Per Paystack's official documentation (Webhooks → Verify webhook signatures; API Keys → Key types), `Paystack-Signature` is HMAC-SHA512 over `${t}.${rawBody}` keyed with the `whsec_…` **webhook signing secret**, while the deprecated `X-Paystack-Signature` is HMAC-SHA512 over the raw body keyed with the `sk_…` **secret key**. With both values configured in production, a legacy-format webhook was therefore rejected with 401.
- **Fix:** added `verifyPaystackWebhookRequest()` in `src/domain/securityGuards.ts`, which chooses the secret by header scheme, treats `Paystack-Signature` as authoritative when present (never downgrades to legacy), and never verifies one header with the other scheme's secret. `getPaystackWebhookSecret()` now returns only `PAYSTACK_WEBHOOK_SECRET`. Added unit test in `src/domain/domain.test.ts`.
- **Local live integration verification (2026-12-22, server on 127.0.0.1:3300 with local test secrets (`PAYSTACK_WEBHOOK_SECRET` = local synthetic `whsec_local_test_…`, `PAYSTACK_SECRET_KEY` = local synthetic `sk_test_…` key)):** 15-step script:
  1. `POST /api/v1/billing/checkout/initialize` → 201 sandbox mode, amount 9500 minor units;
  2. unsigned webhook → 401;
  3. `charge.success` with timestamped `Paystack-Signature` signed with `whsec` → 200 `{received:true}`;
  4. duplicate `charge.success` → 200 `{received:true,duplicate:true}`;
  5. `subscription.create` → 200;
  6. renewal `charge.success` (new reference) → 200;
  7. wrong-amount renewal → 200 `{received:true,rejected:true}`;
  8. legacy `X-Paystack-Signature` signed with `sk` → 200 (was 401 before the fix);
  9. legacy header signed with `whsec` → 401 (no scheme mixing);
  10. `subscription.not_renew` → 200;
  11. resume API → `cancelAtPeriodEnd:false`;
  12. cancel API → `cancelAtPeriodEnd:true`;
  13. `refund.processed` → 200, `billing_adjustments` row inserted, transaction `refunded`, invoice `void`;
  14. billing overview shows 5 invoices (`paid`/`void`) and 5 transactions (`success`/`refunded`);
  15. sandbox reset → 200.
  The sandbox demo data was reset afterwards and test webhook rows were removed from the local DB.
- **Live Paystack account status (read-only, 2026-12-22):** `GET /transaction?perPage=100` → 10 transactions, **all `abandoned`**; `GET /transaction?perPage=100&status=success` → **0**; `GET /subscription?perPage=50` → **0**; 8 customers; no paid transaction exists, so the live money flow (CR-003/CR-020) remains open until an approved real payment is made.
- **Deploy status:** fixed in commit `1abba67`, deployed as `dep-dckulqu7bikc73aijup0` — `live` at `2026-12-22T03:14:36Z`. Post-deploy verification:
  - `GET /api/health` → 200 `{status:"ok", database:"connected", aiConfigured:true}` (uptime 15s, new instance).
  - `npm run smoke:prod` → **7/7 PASS** (health, public status, OpenAPI, unsigned webhook 401, unauthenticated platform 401, unauthenticated SCIM 401, home/security headers).
  - unsigned Paystack webhook → 401; legacy `X-Paystack-Signature` with a bogus 128-hex value → 401.
  - Render logs: `Tessera server listening on http://0.0.0.0:3000` → `Your service is live`, no errors/warnings.
  - `node scripts/verify-rls.mjs` as in-network Render job `job-dckumd59fdbs73bae60g` at `2026-12-22T03:15:16.815Z`: `databaseUser: tessera_app`, `superuser:false`, `bypassRls:false`, `createRole:false`, `tables:84`, `rlsEnabled:74`, `policies:74`, `tenantTablesChecked:51`, `childTablesChecked:18`, `organizationsTested:2`, `passed:true`, `failures:[]`.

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

- `npm run lint` PASS; `npm test` **74/74 PASS** as of 2026-12-22 (53 earlier + 17 adversarial/privacy + 3 secret rotation + 1 Paystack scheme-aware webhook); `npm run build` PASS; `npm run security:scan` PASS (307 tracked files at the 2026-12-22 re-run).
- GitHub-hosted CI remains blocked by external account billing lock (`The job was not started because your account is locked due to a billing issue`); self-hosted Deploy workflow queued. Render auto-deploy is active.
- Live paid Paystack checkout/renewal, WorkOS owner sign-in, legal review, independent pen test, SOC2/ISO examination, and rest of 30-day SLO window remain external blockers as recorded in `CRITICAL_RISK_REGISTER.md`.
