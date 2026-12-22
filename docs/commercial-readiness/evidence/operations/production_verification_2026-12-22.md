# Production Verification — 2026-12-22

Service: https://tessera.aiazimara.com (Render `srv-dciuum8u01pc73alddsg`, Frankfurt).
Live deployment: `dep-dcks19m7bikc73af6hqg`, commit `67591a3c9f3404b4096f7de59a4623537f9a8fa2`, finished `2026-12-22T00:14:02Z`.

## Database least privilege and RLS proof

- `scripts/apply-rls.mjs` executed against production database `tessera_l312` using admin role `tessera` (CREATEROLE, non-superuser). Result: `{"ok":true,"tenantTables":50,"publicTables":5,"appRole":"tessera_app"}`.
- `platform_admin` created as NOLOGIN (non-superuser Render role cannot create BYPASSRLS roles); RLS policies explicitly allow `current_user = 'platform_admin'` for the app's audited bypassScope path. `tessera_app` granted membership and table privileges.
- `scripts/verify-rls.mjs` executed with `tessera_app` at `2026-12-22T00:11:56.993Z`:
  - databaseUser `tessera_app`, superuser `false`, bypassRls `false`, createRole `false`
  - tables 80, rlsEnabled 55, policies 55, tenantTablesChecked 50, organizationsTested 2
  - `passed: true`, `failures: []` (scoped counts matched platform_admin baseline, zero foreign/unscoped rows visible).
- Render env switched from owner role `tessera` to `tessera_app` with a rotated password; encryption keys `MFA_SECRET_ENCRYPTION_KEY` and `WEBHOOK_SECRET_ENCRYPTION_KEY` set; `WEBAUTHN_RP_ID=tessera.aiazimara.com`, `WEBAUTHN_ORIGIN=https://tessera.aiazimara.com`.
- Production app deployed; live `/api/health` returned `database: connected`; Render logs after `00:14:00` show no `platform_admin`/auth errors or key warnings.
- Manual production lifecycle run with `tessera_app` credentials returned `errors: []` (`2026-12-22T00:14:06.447Z`).
- **Residual:** 25 of 80 tables have no `organization_id` (child/join/global tables) and are not covered by tenant row policies — tracked as CR-013 (P2) and must be addressed before unrestricted enterprise GA.

## Live application smoke

`npm run smoke:prod` at `2026-12-22T00:14:30.979Z`: **7/7 passed**

- `/api/health` 200, status ok, database connected, AI configured; latency 1480 ms first probe.
- `/api/public/status` operational; components: Core API, PostgreSQL (Render · Frankfurt), Gemini (`store=false`), Paystack (live), A2A/SCIM.
- `/api/v1/openapi.json` 200, OpenAPI 3.1.0, 44 paths.
- Unsigned Paystack webhook → 401.
- Unauthenticated `/api/v1/platform/overview` → 401; unauthenticated `/api/scim/v2/Users` → 401.
- Home 200 with HSTS, X-Content-Type-Options, Referrer-Policy, Permissions-Policy; live headers also include CSP `default-src 'self' ... frame-ancestors 'self' https://aistudio.google.com`.
- WorkOS authorize endpoint returned a live Google OAuth authorize URL (200 with client/redirect URI).
- Invalid live password sign-in returned 401 with generic error.
- WorkOS provider read-only check: API reachable (HTTP 200); user list 0, organization list 1 (`Test Organization`, example.com). Full live user registration/sign-in remains unverified until the owner completes first sign-up/verification.
- Resend domains verified: `aiazimara.com`, `securevoiceai.me`, `svalley.tech`. `tessera.aiazimara.com` is not a separately verified Resend sending domain; production `RESEND_FROM` was corrected to the verified domain `Tessera by AI Azimara <contact@aiazimara.com>`. Live test email accepted by Resend HTTP 200, ID `01a29b18-fe76-7330-81f6-629f4e853c57`, sent to platform admin.
- Paystack live account read-only: 10 transactions, all `abandoned`, 0 settled; finance reconciliation returned `reconciled: true` with 0 local settled / 0 remote settled / 0 mismatches. Live paid transaction and recurring subscription cycle remain unverified.

## Deployment and CI notes

- Render auto-deploy from `main` is active; health check path updated to `/api/health`; max shutdown delay update reported no field in CLI output (not yet independently confirmed).
- GitHub Actions CI jobs for the pushed commits were not started because GitHub reported: `The job was not started because your account is locked due to a billing issue.` Self-hosted `Deploy` workflow remains queued (Render auto-deploy is the working production path). Local verification on commit `67591a3c9f`:
  - `npm run lint` PASS
  - `npm test` 52/52 PASS
  - `npm run build` PASS
  - `npm run security:scan` PASS (294 tracked files)
- Git push succeeded; `origin/main` includes `67591a3c9f3404b4096f7de59a4623537f9a8fa2`.
