# Security Architecture and Testing Report

## Architecture
Zero-trust server resolution; per-request tenant GUC `app.tenant_id`; wrapper-only bypass (`bypassScope`/`withSystemDb`) with role detection and forced RESET; RLS policies on 50 tenant + 5 public tables; least-privilege `tessera_app` login role (`rolsuper=false`, `rolbypassrls=false`, `rolcreaterole=false`); non-superuser `platform_admin` NOLOGIN role recognized by policy `current_user` for audited bypass; SHA-256 audit chain; HMAC-SHA256 session JWT; AES-256-GCM envelopes for webhook/OAuth secrets and TOTP seeds (production keys configured); Paystack HMAC-SHA512 raw body; CORS allowlist; HSTS/nosniff/referrer/permissions/CSP headers; JSON escape; Zod validation; 1MB body limit; rate limits; SSRF/DNS guard; no-store API. Gaps: independent pen test/DAST, child-table RLS (25 tables without organization_id — CR-013), shared challenge/limit store, signed releases, live user auth smoke.

## Production verification 2026-12-22
- `npm run lint` PASS; `npm test` **52/52 PASS**; `npm run build` PASS; `npm run security:scan` PASS (294 tracked files).
- Production logical restore drill PASS: 80/80 tables, identical per-table row-count SHA-256, 425s; isolated database dropped; temporary dump destroyed. Provider backup/PITR/offsite restore remains open.
- Production RLS proof PASS (`scripts/verify-rls.mjs`, `2026-12-22T00:11:56Z`): `tessera_app` not superuser/not bypassrls; 80 tables, 55 RLS enabled, 55 policies, 50 tenant tables checked across 2 organizations, zero unscoped/foreign rows visible, scoped counts matched platform_admin baseline.
- Production startup/deploy: commit `67591a3`, deploy `dep-dcks19m7bikc73af6hqg` live at `00:14:02Z`; `/api/health` 200 connected; Render logs show no post-deploy role/key errors.
- `npm run smoke:prod` 7/7 PASS at `00:14:30Z`: health, status, OpenAPI, unsigned webhook 401, unauthenticated platform/SCIM 401, home security headers + CSP.
- Email smoke: Resend domain `aiazimara.com` verified; `RESEND_FROM` corrected from unverified `tessera.aiazimara.com` to verified `contact@aiazimara.com`; live message accepted HTTP 200 (`01a29b18-fe76-7330-81f6-629f4e853c57`).
- Auth provider smoke: WorkOS API 200; authorize endpoint returns live Google OAuth URL; invalid password sign-in returns 401; WorkOS has 0 users / 1 test org, so full live owner sign-up/email verification/passkey remains to be exercised.
- Finance read-only reconciliation: 10 live Paystack transactions all `abandoned`, 0 settled; reconciliation exit 0, 0 mismatches; live paid checkout/subscription not yet executed.
- Lifecycle production run via `tessera_app`: `errors: []`.

## Historical local testing (2026-12-21)
- Local signed Paystack webhook (initial settlement, duplicate replay rejection, subscription link, renewal, amount mismatch rejection).
- Local lifecycle purge safeguard and RLS staging (50 tenant/5 public tables).
- MFA TOTP replay, A2A OAuth/SSRF/cache, retries, consent state machine tests.

## Not executed / open
- Independent penetration test/DAST (CR-006).
- Live login/sign-up/email verification/passkey/TOTP with a real WorkOS account; live SSO/SCIM with a customer IdP.
- Live Paystack paid transaction, recurring renewal, refund/dispute handling, tax configuration (CR-003/CR-014).
- 30-day SLO baseline and external pager/24×7 escalation; provider backup/PITR/offsite DR evidence.
- GitHub-hosted CI execution is currently blocked by GitHub account billing lock (external); local checks pass.
