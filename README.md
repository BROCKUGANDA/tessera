# Tessera — Agentic Relationship Intelligence

**By AI Azimara** · Discover privately. Evaluate intelligently. Request permission. Connect mutually.

Tessera is a full-stack, mutual-consent relationship intelligence platform: structured intentions and offers, explainable matching, an 18-state consent protocol for introductions, relationship/orbit graphs, supervised agents, enterprise governance (SSO/SCIM, audit ledger, retention, billing), and an isolated synthetic sandbox for instant evaluation.

## Stack

- **Frontend:** React 19, Vite, React Router 7, Tailwind CSS v4, Recharts, lucide-react
- **Backend:** Express (TypeScript, run with `tsx`), Zod validation, Drizzle ORM on PostgreSQL
- **Auth:** Auth0 Universal Login (OIDC) for primary web sign-in; Firebase ID tokens remain as a legacy API compatibility path; Tessera TOTP MFA, WebAuthn passkeys, and isolated sandbox persona tokens
- **Integrations:** Gemini (server-side AI orchestration), Resend (transactional email), Paystack (billing), SCIM 2.0, outbound webhooks, A2A/MCP
- **Data protection:** Per-request PostgreSQL tenant client + row-level security (RLS) policies, encrypted secrets at rest, hash-chained audit ledger

## Quick start

**Prerequisites:** Node.js 22+ and PostgreSQL 15+.

```bash
npm install
cp .env.example .env        # fill in SQL_*, SESSION_SECRET, and provider keys as needed
npm run dev                 # http://localhost:3000
```

The app runs without optional AI/email/billing keys — those features report "not configured" instead of failing. To explore immediately, open `/auth/sign-in` and choose **Explore Sandbox** (synthetic demo data, isolated from live tenants), or click **Explore Live Sandbox** on the landing page.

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

On Render, `preDeployCommand: node scripts/db-pre-deploy.mjs` runs migrations and RLS before every deploy. Production runtime uses the least-privilege `tessera_app` role (non-superuser, no BYPASSRLS); tenant policies scope by `app.tenant_id` and `platform_admin` bypass is wrapper-only (`SET ROLE platform_admin`, always reset). Documented RLS exceptions are in `docs/commercial-readiness/evidence/security/RLS_EXCEPTIONS_DISCLOSURE.md`.

### Secret rotation

Encryption keys and `SESSION_SECRET` support overlap rotation via `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`, `WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS` and `SESSION_SECRET_PREVIOUS`; re-encrypt stored envelopes with `npm run secrets:reencrypt -- --apply`. Full procedure: `docs/commercial-readiness/evidence/operations/secret_rotation_runbook.md`.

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
- `SESSION_SECRET` (32+ random characters) — required for SSO/passkey session JWTs
- `APP_BASE_URL`, `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, and `AUTH0_SECRET` — configure together to enable Auth0 Universal Login; leave unset for the local sandbox
- `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` — Firebase ID token fallback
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
    routes/                  Versioned API routers (core, discovery, introductions, agents, admin, billing, enterprise, workspace, extensions, collaboration, MFA, passkeys, WorkOS SSO)
    services/                AI, audit ledger, email, entitlements, Paystack, WorkOS, A2A gateway, MCP, retry consumer, encryption
  pages/                     Public site, auth/onboarding, workbench (/app), enterprise admin (/org), platform ops (/platform)
  components/                Layout shells, command palette, UI kit, signature visualizations
```

## Key behaviours

- **Consent protocol:** Introduction proposals move through explicit states; approvals are version-locked, amendments bump the version and invalidate prior approvals, declined/withdrawn proposals never reveal identities, and a connector gate can require intermediary approval.
- **Tenant isolation:** Every `/api` request checks out a dedicated PostgreSQL client scoped to `app.tenant_id`; API responses are `no-store`; suspended or pending-deletion tenants keep read/export access but write endpoints return `423 TENANT_LOCKED`.
- **Auth sessions:** WorkOS email/password and SSO issue a signed HS256 session JWT stored in `sessionStorage` for the browser tab; refreshing restores the session via `/api/v1/me`. Admin access requires a verified email.
- **Sandbox:** `POST /api/sandbox/session` seeds an isolated synthetic workspace pinned to the demo tenant; persona switching is limited to sandbox sessions and the in-memory token clears on refresh/sign-out.
- **Billing:** Paystack initialization, verification, webhook settlement (HMAC-SHA512 over raw bytes, idempotent activation), invoices, receipts, and plan/seat feature gates. Sandbox checkout completion is restricted to sandbox sessions.
- **Directory & integrations:** SCIM 2.0 with hashed bearer tokens or signed JWT bearer auth; API keys are read-only and stored hashed; outbound webhooks and remote-agent OAuth secrets are encrypted at rest when `WEBHOOK_SECRET_ENCRYPTION_KEY` is set.

## Testing & verification

```bash
npm run lint
npm test
npm run build
```

For an end-to-end API smoke check against a local server:

```bash
curl -s http://localhost:3000/api/health
curl -s -X POST http://localhost:3000/api/sandbox/session \
  -H "Content-Type: application/json" -d '{"persona":"org_admin"}'
```

Then call `/api/v1/me`, `/api/v1/home`, `/api/v1/org/overview` with `Authorization: Bearer <token>`. OpenAPI is served at `/api/v1/openapi.json`.

## Deployment

- **Render:** `render.yaml` defines a Node web service with health check `/api/health` and generated `SESSION_SECRET`/`JWT_SECRET`/`HMAC_SECRET`. Set the `sync: false` secrets in the Render dashboard.
- **Self-hosted:** GitHub Actions (`.github/workflows/ci.yml`) runs lint, tests, and build; `deploy.yml` restarts the `tessera` systemd service on a self-hosted runner. Run production behind TLS with `NODE_ENV=production` and `SQL_SSL=require` (or `verify-full` with `SQL_SSL_CA`).
- **Webhooks:** register `https://<host>/api/webhooks/paystack` (HMAC-SHA512) and `https://<host>/api/webhooks/workos` (WorkOS-Signature).

## Security notes

- Never commit `.env`, provider keys, or `firebase-app-key` secrets. `firebase-applet-config.json` contains only the public Firebase web config.
- Run with a least-privilege database role; keep `SQL_ADMIN_*` out of production runtime secrets.
- Rotate `SESSION_SECRET` to invalidate all active sessions; rotate API keys/invitations from their admin screens.
- Historical audit reports are indexed in [`docs/audits/`](./docs/audits/README.md); current commercial-readiness evidence lives in [`docs/commercial-readiness/`](./docs/commercial-readiness/).

## Troubleshooting

- **`Port 3000 is already in use`** — set `PORT` to a free port before `npm run dev`.
- **Vite websocket warning in dev** — another Vite dev server on the machine may hold the default HMR port; set `DISABLE_HMR=true` or use a production build (`npm run build && NODE_ENV=production npm start`) for clean console verification.
- **`/api/health` returns 503** — verify PostgreSQL connectivity and `SQL_*` values.
- **AI/email/billing features return 503/optional_unconfigured** — expected until the corresponding provider keys are set.

## License

See [LICENSE](./LICENSE).
