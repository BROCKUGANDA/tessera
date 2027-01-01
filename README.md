# Tessera — Agentic Relationship Intelligence

**By AI Azimara** · Discover privately. Evaluate intelligently. Request permission. Connect mutually.

Tessera is a full-stack, mutual-consent relationship intelligence platform: structured intentions and offers, explainable matching, an 18-state consent protocol for introductions, relationship/orbit graphs, supervised agents, enterprise governance (SSO/SCIM, audit ledger, retention, billing), and an isolated synthetic sandbox for instant evaluation.

## Stack

- **Frontend:** React 19, Vite, React Router 7, Tailwind CSS v4, Recharts, lucide-react
- **Backend:** Express (TypeScript, run with `tsx`), Zod validation, Drizzle ORM on PostgreSQL
- **Auth:** First-party email/password registration, email verification, password recovery and app-owned role-based workspace access (`member`, `relationship_manager`, `org_admin`, `platform_admin`). Better Auth handles interactive React sign-in and browser sessions; existing HS256 bearer sessions remain supported for API clients and bridge flows during the transition. No external identity provider is required.
- **Better Auth:** Email/password sign-in and browser sessions are served by Better Auth at `/api/auth` (`src/server/betterAuth.ts`), using the shared `users` table plus dedicated `better_auth_account`, `better_auth_session` and `better_auth_verification` tables. The React `AuthProvider` signs in through `authClient.signIn.email` (`src/lib/betterAuthClient.ts`, with `sentinelClient()`), while the `dash()` plugin is configured with `BETTER_AUTH_API_KEY`. Existing roles, organizations, active-workspace resolution, TOTP step-up, passkeys and SAML remain app-owned.
- **Integrations:** Gemini (server-side AI orchestration), Resend (branded transactional email — every inquiry, demo, compliance, support, billing and account event routes to `founder@aiazimara.com` and a matching user confirmation), Paystack (billing), SCIM 2.0, outbound webhooks, A2A/MCP
- **Data protection:** Per-request PostgreSQL tenant client + row-level security (RLS) policies, encrypted secrets at rest, hash-chained audit ledger

## Quick start

**Prerequisites:** Node.js 22+ and PostgreSQL 15+.

```bash
npm install
cp .env.example .env        # fill in SQL_*, SESSION_SECRET, and provider keys as needed
npm run dev                 # http://localhost:3000
```

The app runs without optional AI/email/billing keys — those features report "not configured" instead of failing. Sign up for the **two-day free trial** (Professional-plan-equivalent entitlements); after it expires, the workspace falls back to Free entitlements, while a paid plan retains its expanded limits and features. The demonstration sandbox preview is off by default; operators re-enable it with `ALLOW_SANDBOX=true`.

### Database / RLS

Apply the schema for local development with Drizzle Kit using the admin credentials in `.env` (dev only; it drops RLS policies, so re-run RLS afterwards):

```bash
npx drizzle-kit push --config=src/db/drizzle.config.ts
```

Production schema changes use the forward-only, idempotent SQL migrations in `scripts/migrations/` with the `schema_migrations` ledger:

```bash
npm run db:migrate               # apply pending SQL migrations (SQL_ADMIN_* preferred)
npm run db:apply-rls            # apply tenant RLS policies + platform_admin/tessera_app grants
npm run db:verify-rls           # prove tenant isolation as the runtime role
```

On Render, `preDeployCommand: node scripts/db-pre-deploy.mjs` runs migrations and RLS before every deploy. Production runtime uses the least-privilege `tessera_app` role (non-superuser, no BYPASSRLS); tenant policies scope by `app.tenant_id` and `platform_admin` bypass is wrapper-only (`SET ROLE platform_admin`, always reset). The documented RLS exceptions disclosure is available privately to reviewers on request.

### Secret rotation

Encryption keys and `SESSION_SECRET` support overlap rotation via `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`, `WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS` and `SESSION_SECRET_PREVIOUS`; re-encrypt stored envelopes with `npm run secrets:reencrypt -- --apply` (and `backfill-at-rest-encryption.ts --apply` for general data fields). The full rotation runbook is available privately to reviewers on request.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Express + Vite middleware in development |
| `npm start` | Start the server (`NODE_ENV=production` serves built `dist/`) |
| `npm run build` | Build the client bundle into `dist/` |
| `npm run lint` | TypeScript type check (`tsc --noEmit`) |
| `npm test` | Run unit/prevention tests (domain, adversarial privacy, secret rotation, edge cases, retry policy, A2A OAuth) |
| `npm run check` | lint + test + build |
| `npm run db:migrate` / `db:apply-rls` / `db:verify-rls` | Forward-only migrations, RLS policies/grants, production isolation proof |
| `npm run secrets:reencrypt` | Dry-run/`--apply` re-encryption of stored envelopes after a key rotation |
| `npm run verify:dsar-e2e` | Local end-to-end DSAR/privacy verification (`-- --base=http://127.0.0.1:3300`; refuses non-local targets) |
| `npm run smoke:prod` | Live production smoke checks (health, status, OpenAPI, webhook/SCIM/platform rejection, headers) |
| `npm run security:scan` | Secret scanning over tracked files |

## Environment

See [`.env.example`](./.env.example) for the full annotated list. Minimum for a usable local instance:

- `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_SSL`
- `SESSION_SECRET` (32+ random characters) — signs session and password-reset tokens (required)
- `BETTER_AUTH_API_KEY` — Better Auth Infrastructure key for the `dash()` / `sentinelClient()` integration (stored in ignored `.env`; also set on the Render service)
- `BETTER_AUTH_IDENTIFY_URL` — project-scoped Sentinel ingestion URL from the Better Auth Infrastructure dashboard (`https://kv.better-auth.com/api/v1/projects/<id>`). Required in production; compiled into the browser bundle by Vite and never carries the API key.
- `GEMINI_API_KEY`, `RESEND_API_KEY`, `PAYSTACK_*` — optional feature modules

## Project layout

```
server.ts                    Express app: security headers, CORS, raw webhooks, public + v1 routes, static/SPA hosting, graceful shutdown
src/
  App.tsx                    Route map, auth/role guards, autostart handler
  db/                        Drizzle schema, per-request tenant client/RLS wrapper, demo seed
  domain/                    Pure domain logic + tests (consent state machine, policy, matching, entitlements, retry)
  server/
    middleware/              Auth (sandbox/SSO/Firebase/API keys), rate limiting, metrics, tenant status
    routes/                  Versioned API routers (core, discovery, introductions, agents, admin, billing, enterprise, workspace, extensions, collaboration, MFA, passkeys)
    services/                AI, audit ledger, email, entitlements, Paystack, localAuth, sessionJwt, A2A gateway, MCP, retry consumer, encryption
  pages/                     Public site, auth/onboarding, workbench (/app), enterprise admin (/org), platform ops (/platform)
  components/                Layout shells, command palette, UI kit, signature visualizations
```

## Key behaviours

- **Consent protocol:** Introduction proposals move through explicit states; approvals are version-locked, amendments bump the version and invalidate prior approvals, declined/withdrawn proposals never reveal identities, and a connector gate can require intermediary approval.
- **Tenant isolation:** Every `/api` request checks out a dedicated PostgreSQL client scoped to `app.tenant_id`; API responses are `no-store`; suspended or pending-deletion tenants keep read/export access but write endpoints return `423 TENANT_LOCKED`.
- **Auth sessions:** Email/password registration, email verification and password recovery use `/api/public/auth/*`; interactive React sign-in uses Better Auth browser-session cookies. New accounts receive a private workspace and a two-day Pro-equivalent trial. After verification, Free sign-ups continue to onboarding; paid plan selections continue to `/org/checkout` and return to profile setup after server-verified payment. Passwords are scrypt-hashed, reset tokens are HMAC-signed and expire after one hour, and server-side RBAC remains enforced on every request. Legacy bearer JWTs continue to support API clients and bridge flows.
- **Sandbox:** `POST /api/sandbox/session` seeds an isolated synthetic workspace pinned to the demo tenant; persona switching is limited to sandbox sessions and the in-memory token clears on refresh/sign-out.
- **Billing:** Paystack initialization, verification, webhook settlement (HMAC-SHA512 over raw bytes, idempotent activation), invoices, receipts, and plan/seat feature gates. Sandbox checkout completion is restricted to sandbox sessions. Usage allowances (active agents, discovery runs, mutual introductions, A2A requests and AI tasks) are defined per plan, enforced server-side with atomic metering, and re-synchronised whenever a subscription activates or changes plan.
- **Commercial operations:** DB-backed add-ons, pricing rules, tax, coupons, payment methods, credit packages/wallets/budgets, partner referral attribution/commissions and marketplace orders are managed from the org and platform consoles. **All payments are final and non-refundable** (see `/refund-policy`); credit notes remain non-cash accounting adjustments and no app-initiated refunds are issued. Purchased credits fund metered over-allowance usage for AI tasks, discovery runs, mutual introductions and A2A requests, debited atomically with the usage event. Active member/team credit budgets cap credit-funded overage in the same transaction, including both personal and team limits when both apply; usage refunds release the corresponding budget consumption. Legacy unresolved provider-refund reservations use a two-person, MFA-stepped-up finance reconciliation workflow. Marketplace listings are one-time purchases with explicit manual fulfilment or automatic grant of a known plan feature; automatic grants happen once on verified settlement and are disabled when a recorded provider refund moves the purchase to refunded. Optional credit auto top-up requires explicit admin consent, an active reusable saved card, package/threshold settings and monthly attempt/spend limits; its worker is disabled unless `BILLING_AUTO_TOPUP_ENABLED=true`, and unknown charges grant nothing and block further automatic charging. Every platform commercial mutation requires a current TOTP `x-mfa-step-up` code, and sandbox platform personas are read-only. Verify one-off payments through the dedicated credit/marketplace settlement paths; never treat an unknown plan key as a subscription.
- **Email & SEO:** Branded Tessera email templates (aubergine, champagne and ivory, responsive + dark-mode aware) cover user confirmations and founder notifications fire-and-forget. Public pages receive server-rendered per-route titles, descriptions, canonical URLs, Open Graph/Twitter tags and JSON-LD (Organization, WebSite, SoftwareApplication, FAQPage, Product offers), plus `/sitemap.xml`, `/robots.txt` and `/llms.txt` for search and answer engines.
- **Directory & integrations:** SCIM 2.0 with hashed bearer tokens or signed JWT bearer auth; API keys are read-only and stored hashed; outbound webhooks and remote-agent OAuth secrets are encrypted at rest when `WEBHOOK_SECRET_ENCRYPTION_KEY` is set.

## Testing & verification

```bash
npm run lint
npm test
npm run build
```

Database-backed tests are skipped by default. To run them locally against a disposable PostgreSQL database, set `TESSERA_DB_TESTS=1` and the `SQL_*` variables (the suite is serialized because test cleanup locks the immutable-ledger triggers). CI runs the same suite against a throwaway PostgreSQL instance.

For an end-to-end API smoke check against a local server:

```bash
curl -s http://localhost:3000/api/health
curl -s -X POST http://localhost:3000/api/sandbox/session \
  -H "Content-Type: application/json" -d '{"persona":"org_admin"}'
```

Then call `/api/v1/me`, `/api/v1/home`, `/api/v1/org/overview` with `Authorization: Bearer <token>`. OpenAPI is served at `/api/v1/openapi.json`.

## Deployment

- **Render:** `render.yaml` defines the Node web service at `https://tessera.aiazimara.com` with health check `/api/health`. Render auto-deploys `main`; there is no active self-hosted deploy workflow.
- **Build output:** `npm run build` produces `dist/client` (static assets and hydrated client bundle) and `dist/server` (SSR bundle). `npm start` serves SSR for public marketing routes and the CSR shell for auth/app/org/platform/checkout routes.
- **CI:** `.github/workflows/ci.yml` runs the secret scan, TypeScript, tests, and build. Run production behind TLS with `NODE_ENV=production` and `SQL_SSL=require` (or `verify-full` with `SQL_SSL_CA`).
- **Concurrency & capacity:** `render.yaml` configures the database pool and request-slot budget; background jobs use single-leader election. Internal capacity documentation is maintained privately.
- **Webhooks:** register `https://<host>/api/webhooks/paystack` (HMAC-SHA512).

## Security notes

- Never commit `.env`, provider keys, or `firebase-app-key` secrets. `firebase-applet-config.json` contains only the public Firebase web config.
- Run with a least-privilege database role; keep `SQL_ADMIN_*` out of production runtime secrets.
- Rotate `SESSION_SECRET` to invalidate all active sessions; rotate API keys/invitations from their admin screens.
- Security audits, commercial-readiness evidence, launch notes and internal operations documentation are maintained privately and are not published in this repository. Report vulnerabilities privately to `founder@aiazimara.com`.

## Troubleshooting

- **`Port 3000 is already in use`** — set `PORT` to a free port before `npm run dev`.
- **Vite websocket warning in dev** — another Vite dev server on the machine may hold the default HMR port; set `DISABLE_HMR=true` or use a production build (`npm run build && NODE_ENV=production npm start`) for clean console verification.
- **`/api/health` returns 503** — verify PostgreSQL connectivity and `SQL_*` values.
- **AI/email/billing features return 503/optional_unconfigured** — expected until the corresponding provider keys are set.

## License

Tessera is proprietary software licensed under the [Tessera Commercial License](./LICENSE). Commercial use, reproduction, modification, distribution or sublicensing requires a valid commercial agreement with AI Azimara or express written authorization; contact licensing@ai-azimara.com for licensing and enterprise@ai-azimara.com for enterprise agreements. Third-party components listed in `package.json` remain governed by their own licenses.
