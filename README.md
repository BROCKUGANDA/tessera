# Tessera — Agentic Relationship Intelligence

**By AI Azimara** · Discover privately. Evaluate intelligently. Request permission. Connect mutually.

Tessera is a full-stack, mutual-consent relationship intelligence platform: structured intentions and offers, explainable matching, an 18-state consent protocol for introductions, relationship/orbit graphs, supervised agents, enterprise governance (SSO/SCIM, audit ledger, retention, billing), and an isolated synthetic sandbox for instant evaluation.

## Stack

- **Frontend:** React 19, Vite, React Router 7, Tailwind CSS v4, Recharts, lucide-react
- **Backend:** Express (TypeScript, run with `tsx`), Zod validation, Drizzle ORM on PostgreSQL
- **Auth:** WorkOS User Management (email/password + Google OAuth) as primary; Firebase Auth ID tokens as fallback; signed session JWTs; TOTP MFA and WebAuthn passkey APIs; isolated sandbox persona tokens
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

Apply the schema with Drizzle Kit using the admin credentials in `.env`:

```bash
npx drizzle-kit push --config=src/db/drizzle.config.ts
```

Production should additionally apply the tenant RLS policies and least-privilege roles documented in `AUDIT_RLS.md` / `AUDIT_RLS_LEASTPRIV.md`. The runtime connection role must not own the tables and must be able to `SET ROLE platform_admin` only through the server wrapper.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Express + Vite middleware in development |
| `npm start` | Start the server (`NODE_ENV=production` serves built `dist/`) |
| `npm run build` | Build the client bundle into `dist/` |
| `npm run lint` | TypeScript type check (`tsc --noEmit`) |
| `npm test` | Run unit/prevention tests (domain, edge cases, retry policy, A2A OAuth) |
| `npm run check` | lint + test + build |

## Environment

See [`.env.example`](./.env.example) for the full annotated list. Minimum for a usable local instance:

- `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_SSL`
- `SESSION_SECRET` (32+ random characters) — required for SSO/passkey session JWTs
- `WORKOS_API_KEY` + `WORKOS_CLIENT_ID` — primary email/password and Google sign-in; absent → email sign-in returns 503 and the client falls back to Firebase where configured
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
- Additional audit records and remediation notes live in the `AUDIT_*.md` files and `docs/` (e.g. `docs/OPERATIONS_RUNBOOK.md`, `docs/SECURITY_THREAT_MODEL.md`).

## Troubleshooting

- **`Port 3000 is already in use`** — set `PORT` to a free port before `npm run dev`.
- **Vite websocket warning in dev** — another Vite dev server on the machine may hold the default HMR port; set `DISABLE_HMR=true` or use a production build (`npm run build && NODE_ENV=production npm start`) for clean console verification.
- **`/api/health` returns 503** — verify PostgreSQL connectivity and `SQL_*` values.
- **AI/email/billing features return 503/optional_unconfigured** — expected until the corresponding provider keys are set.

## License

See [LICENSE](./LICENSE).
