# Security Architecture and Testing Report

## Architecture
Zero-trust server resolution; per-request tenant GUC `app.tenant_id`; wrapper-only bypass (`bypassScope`/`withSystemDb`) with role detection and forced RESET; RLS policies on **74 tables** (51 tenant + 18 parent-join child + 5 public; 8 global/identity/ops exceptions documented); least-privilege `tessera_app` login role (`rolsuper=false`, `rolbypassrls=false`, `rolcreaterole=false`); non-superuser `platform_admin` NOLOGIN role recognized by policy `current_user` for audited bypass; SHA-256 audit chain; HMAC-SHA256 session JWT; AES-256-GCM envelopes for webhook/OAuth secrets and TOTP seeds (production keys configured); Paystack `Paystack-Signature` timestamped HMAC-SHA512 (300s replay window) + legacy `X-Paystack-Signature`; CORS allowlist; HSTS/nosniff/referrer/permissions/CSP headers; JSON escape; Zod validation; 1MB body limit; rate limits; SSRF/DNS guard; no-store API. Gaps: independent pen test/DAST, 8 global/identity/ops tables outside tenant RLS, shared challenge/limit store, signed releases, live user auth verification (WorkOS Magic Auth disabled).

## Production verification 2026-12-22
- Local `npm run lint` PASS; `npm test` **74/74 PASS** (includes 17 adversarial/privacy tests and 3 secret-rotation tests added 2026-12-22); `npm run build` PASS; `npm run security:scan` PASS.
- **Independent in-network production re-verification (2026-12-22T02:14:52Z, Render job `job-dcktq2ifngtc739bfe1g`):** `verify-rls.mjs` as `tessera_app` → `superuser:false`, `bypassRls:false`, `createRole:false`, 84 tables, 74 RLS/74 policies, 51 tenant + 18 child × 2 orgs, `passed:true`, `failures:[]`. Production data check: 84 tables, 3 demo users, 2 demo orgs, 0 sessions, 0 WebAuthn credentials, 111 SLO samples (00:34:11Z → 02:13:52Z).
- **Paystack webhook verification hardened:** new `verifyPaystackWebhookRequest()` selects the secret by header scheme (whsec for `Paystack-Signature`, sk for legacy `X-Paystack-Signature`; new header authoritative, never downgraded). Local 15-step signed-webhook integration PASS on 127.0.0.1:3300.
- **Secret rotation seams:** previous-key support for MFA/webhook encryption and session JWTs + `scripts/reencrypt-secrets.ts` + `evidence/operations/secret_rotation_runbook.md` (production rotation not yet executed).
- **DSAR E2E:** `scripts/verify-dsar-e2e.ts` 12/12 PASS (`2026-12-22T03:09:42Z`), output in `evidence/operations/dsar_e2e_verification_2026-12-22.json`.
- **Production RLS proof PASS** (`scripts/verify-rls.mjs`, `2026-12-22T00:57:17Z`, after the `webauthn_challenges` migration): `tessera_app` not superuser/not bypassrls/not createrole; **84 tables**, **74 RLS enabled / 74 policies**, **51 tenant + 18 child tables** checked across 2 organizations, failures `[]`.
- **Migration runner (commit `a8a0804`):** `scripts/migrate.mjs` applies idempotent SQL in `scripts/migrations/` with a `schema_migrations` ledger; wired into `scripts/db-pre-deploy.mjs` before RLS. Applied `20261222_webauthn_challenges.sql` to production after logs showed `Passkey challenge store write failed: Failed query: insert into "webauthn_challenges"` (table missing); verified `POST /api/v1/auth/passkeys/options` → 200 and challenge row persisted; local/production schemas now match (84 tables, zero drift). Temporary DB IP allowlist entry cleared afterwards (`ipAllowList=[]`).
- **Logical restore drill:** 80/80 tables, exact per-table row-count SHA-256 match, 425s; isolated DB dropped, temporary dump destroyed.
- **Provider PITR restore:** Render recovery status `AVAILABLE` (`startsAt=2026-12-19T05:03:58Z`); `restoreTime=2026-12-22T00:12:30Z` → isolated DB created `00:23:10Z`, available `00:26:38Z` (~3m28s); 80/80 tables/key counts matched (only post-snapshot `webhook_events` smoke rows differed); migration+child RLS verify passed on isolated DB at `00:28:40Z`; recovery DB deleted (`HTTP 204`); temporary production DB IP allowlist cleared.
- **Paystack webhook security:** timestamped `Paystack-Signature` freshness/replay/tamper tests + legacy HMAC tests pass; refund/dispute adjustment ledger (`billing_adjustments`), voided invoices on adverse outcomes, finance export with tax ID/country.
- **Finance runs:** reconciliation `2026-12-22T00:32:11Z`: 10 live transactions all `abandoned`, 0 settled, adjustments `[]`, mismatches `[]`, `reconciled:true`; export summary rows 0 (demo excluded).
- **Auth provider:** WorkOS API 200; authorize URL 200; invalid password 401; **Magic Auth disabled** (`authentication_method_not_allowed`); 0 users / 1 test org; no fake user created.
- **Deploy:** code `48be861` (`dep-dcksakqjnfac73bhfjog`, live `00:34:04Z`); `/api/health` 200 connected; `smoke:prod` 7/7 at `00:34:37Z`; persisted SLO samples started `00:34:11Z`; logs clean.
- **Email smoke:** Resend verified domains include `aiazimara.com`; sender corrected to `contact@aiazimara.com`; live message accepted HTTP 200 (`01a29b18-fe76-7330-81f6-629f4e853c57`).
- **Lifecycle production run:** `errors:[]` via `tessera_app`.

## Historical local testing (2026-12-21)
- Local signed Paystack webhook (initial settlement, duplicate replay rejection, subscription link, renewal, amount mismatch rejection).
- Local lifecycle purge safeguard and RLS staging (50 tenant/5 public tables).
- MFA TOTP replay, A2A OAuth/SSRF/cache, retries, consent state machine tests.

## Not executed / open
- Independent penetration test/DAST (CR-006).
- Live login/sign-up/email verification/passkey/TOTP with a real WorkOS account (Magic Auth must be enabled or password signup verified); live SSO/SCIM with customer IdP.
- Live approved Paystack paid checkout, recurring renewal/cancel, live refund/dispute settlement; tax rates/filings and payout statements (CR-003/CR-014/CR-020).
- 30-day SLO baseline (ends 2027-01-21), external pager/24×7 escalation, cross-region/offsite backups (CR-007/CR-008).
- GitHub-hosted CI blocked by GitHub account billing lock (CR-018); local checks pass.
