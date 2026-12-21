# Integrations, Deployment, Release Management and Infrastructure Inventory

## Integrations
WorkOS auth/SSO + inbound webhook (signature verified; deprovision reconciliation gap); Firebase Auth fallback; Paystack checkout/recurring plans/webhook (live status configured, local signed webhook integration verified; live money transaction pending); Resend email (configured; production domain delivery pending); Gemini server-side AI (`store=false` status; provider terms pending); SCIM 2.0 inbound provisioning; customer OAuth adapters; signed outbound webhooks; A2A/MCP remote agents with signature/nonce/SSRF controls.

## Deployment / release
Production Render service via GitHub `main`; build `npm ci --legacy-peer-deps && npm run build`; start `npm start`; health `/api/health`. CI: secret scan, tsc, tests, build, `npm audit --audit-level=high`, production SBOM (`npm run sbom`). Rollback: Render previous deploy; no destructive DB migrations executed; forward-only migration and restore gate pending. Local verification: lint PASS; tests 50/50 PASS; build PASS; security scan PASS; RLS script local staging PASS; purge test PASS; signed webhook integration PASS.

## Infrastructure inventory
Render web service (frankfurt, starter; observed WEB_CONCURRENCY=2); managed PostgreSQL; Cloudflare DNS/TLS; GitHub repo/CI; Render secrets (not in repo); in-process metrics/health; external APM/alerting not configured/verified; single region.
