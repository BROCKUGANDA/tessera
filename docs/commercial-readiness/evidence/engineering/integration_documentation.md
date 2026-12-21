# Integration Documentation

| Integration | Direction | Configuration | Verification state |
|---|---|---|---|
| WorkOS User Management/SSO | OAuth/SSO outbound + webhook inbound | `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_WEBHOOK_SECRET` | Code paths + existing tests; live enterprise IdP flow not exercised this pass |
| Firebase Auth | ID-token verification fallback | `FIREBASE_PROJECT_ID`, client email, private key | Code path; production credential verification pending |
| Paystack | Checkout/plan/subscription REST + webhook | `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_WEBHOOK_SECRET` | Live status reports configured; local signed webhook simulation passed; live money transaction pending |
| Resend | Transactional email outbound | `RESEND_API_KEY`, `RESEND_FROM`, `RESEND_REPLY_TO` | Configured; production delivery/domain verification pending |
| Gemini | Server-side AI text operations | `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_STORE` | Public status live configured; provider terms/token budget verification pending |
| SCIM 2.0 | Inbound provisioning | `SCIM_BEARER_TOKEN` or signed JWT env | Endpoints + seat gates; enterprise IdP live test pending |
| Customer OAuth integrations | Outbound per-provider | Provider client IDs/secrets | Configured metadata/adapters; live sync depends on customer credentials |
| Outbound webhooks | Outbound signed webhooks | Per-org endpoint + encrypted secret when key set | Idempotent delivery route/test controls; retries/outbox pending |
| A2A / MCP | Remote agent/disc overs + tool execution | Remote agent registration + OAuth; MCP catalog | Signed requests, nonce/SSRF guards; adversarial external test pending |

# Deployment and Release Management

- Production: Render service `srv-dciuum8u01pc73alddsg`, `render.yaml` (build `npm ci --legacy-peer-deps && npm run build`, start `npm start`, health `/api/health`).
- CI: `.github/workflows/ci.yml` — lint/test/build, tracked-file secret scan, `npm audit --audit-level=high`, production-dependency CycloneDX SBOM generation.
- Release checks executed locally after final edits: `npm run lint`, `npm test` (50 pass), `npm run build`, `npm run security:scan`, `npm run db:apply-rls` local staging, lifecycle purge test, local Paystack signed webhook integration.
- Rollback: Render previous deploy rollback available; database schema changes must follow forward-only migration/rollback plan (not yet formalized). No destructive migrations executed.
- Change management: PR/CI gate planned; production updates require owner review and rollback note.

# Infrastructure Inventory

| Component | Provider / location | Plan / configuration | Notes |
|---|---|---|---|
| Web/API runtime | Render, frankfurt | starter Node web service | Single instance; custom domain tessera.aiazimara.com |
| Database | Managed PostgreSQL via `SQL_*` env | External provider env; local staging 5433 | Runtime role verification pending (CR-001) |
| DNS/TLS | Cloudflare proxy | CNAME to Render; TLS edge | HSTS set by app in production |
| Outbound AI | Google Gemini API | Server-side key | `store=false` status |
| Payments | Paystack | Live keys configured | Recurring plan API + webhooks |
| Email | Resend | API key configured | Sender domain verification pending |
| Auth | WorkOS + Firebase fallback | Keys configured per environment | Production smoke pending |
| Source control | GitHub `BROCKUGANDA/tessera` | Main branch | CI workflow |
| Secrets | Render env / local `.env` | Not in source control | Rotation policy pending SG-05 |
| Observability | `/api/health`, `/api/public/status`, `/api/v1/platform/metrics` | In-process counters | External APM/alerting not yet verified |
