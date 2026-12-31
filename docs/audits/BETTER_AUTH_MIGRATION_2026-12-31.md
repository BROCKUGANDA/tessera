# Better Auth migration — 2026-12-31

## Scope

Email/password sign-in and interactive sessions now run through Better Auth at `/api/auth`. Existing Tessera user IDs, organizations, memberships, roles, MFA step-up, passkeys, SAML SSO, sandbox previews, API keys, and domain tables are unchanged and remain app-owned.

## Architecture

- **Identity bridge:** Better Auth's `user` model maps to existing `public.users` (`user.modelName = "users"`, `name -> displayName`), so all existing `usr_*` IDs and domain foreign keys remain valid.
- **Better Auth-owned state:** new tables `better_auth_account`, `better_auth_session`, and `better_auth_verification` via migration `20270124_better_auth_core.sql`. They intentionally have no `organization_id`, so pre-auth session lookup is not blocked by tenant RLS.
- **Credentials:** existing scrypt hashes remain valid. `better_auth_account.password` stores `scrypt-v1$16384$8$1$<salt>$<hash>`; `src/server/services/betterAuthPassword.ts` implements Better Auth's custom password verify/hash bridge. Existing password users are backfilled; new sign-ups and password resets write both legacy columns and the Better Auth account row.
- **Server:** `src/server/betterAuth.ts` configures `drizzleAdapter(db, …)`, `emailAndPassword` (sign-up disabled, email verification required, custom password bridge), `dash({ apiKey: BETTER_AUTH_API_KEY })`, and gates:
  - Better Auth verifies the credential and email verification.
  - A `session.create.before` database hook enforces account status, active workspace membership (unless platform admin), and TOTP MFA (`x-mfa-code` header) before a session can exist. It provisions a missing workspace exactly like the legacy route.
  - Request hooks enforce the existing per-email lockout pre-check and failure accounting for `/sign-in/email`.
- **Mount:** `server.ts` mounts Better Auth before `express.json` (so Better Auth parses raw bodies), leaves `/api/auth/saml/*` for the existing SAML router, normalizes repeated slashes in `/api/auth`, and makes both `/api/auth` and `/api/auth/ok` (and their `//api/auth` spellings) reachable for ownership checks.
- **Session reading:** `requireAuth` accepts Better Auth cookies through `auth.api.getSession` (with `disableCookieCache`), forwards refreshed Set-Cookie headers, applies the existing Origin/CSRF check for unsafe cookie requests, and resolves user/org/role/membership from the authoritative application tables. API keys, sandbox tokens, and explicit legacy Bearer/cookie JWTs remain supported during the transition.
- **React:** `src/lib/auth.tsx` signs in via `authClient.signIn.email` from `src/lib/betterAuthClient.ts` (which includes `sentinelClient()`); MFA codes travel in `x-mfa-code`. Sign-out calls Better Auth sign-out and the legacy logout endpoint. Sign-up, verification, password reset, passkeys, and SAML remain on the existing endpoints; sign-up is disabled on Better Auth itself to preserve the enumeration-safe 202 flow and workspace provisioning.
- **Session consumers:** `/api/v1/me` supports Better Auth session metadata, `/api/v1/auth/logout` revokes Better Auth or legacy sessions and clears both cookie families, `/me/sessions` lists both session stores, and account deletion revokes Better Auth sessions while preserving the current parallel session.

## Local verification (fresh PostgreSQL 17+ RLS-enforced app role)

- `npm run db:migrate` applied 43 migrations including `20270124_better_auth_core.sql`; `db:apply-rls` with `APP_DB_USER=tessera_app` completed.
- Custom sign-up returned `202` and created `users` + `better_auth_account` credential row + workspace/membership.
- `GET /api/auth/ok` returned `200`; `GET //api/auth/ok` with `--path-as-is` returned `200`; `GET /api/auth` returned `200 {"ok":true}`.
- `POST /api/auth/sign-in/email` returned `200` and set `better-auth.session_token`; `GET /api/v1/me` resolved `authSource: "better_auth"`, correct org/role, and session metadata.
- `POST /api/v1/auth/logout` returned `{"ok":true}` and the next `/api/v1/me` returned `401`.
- Unverified email attempt returned `403 EMAIL_NOT_VERIFIED`; Better Auth sign-up endpoint returned `400 EMAIL_PASSWORD_SIGN_UP_DISABLED`; MFA-enabled sign-in without code returned `401 MFA_REQUIRED`, invalid code returned `401 INVALID_MFA_CODE`, and a valid TOTP code returned `200` with a session cookie.
- Legacy `POST /api/public/auth/sign-in` still returned `200` with the legacy cookies; `/api/v1/me` accepted them with `authSource: "cookie"`.
- `npm run lint`, `npm run build`, auth/config/cookie/adminGate unit tests (22 passing), and migration baseline tests (2 passing) passed.

## Environment

- `BETTER_AUTH_API_KEY` is stored in ignored `.env` and `.env.render`, declared `sync: false` in `render.yaml`, and set on Render service `srv-dciuum8u01pc73alddsg` (`tessera`).
- `BETTER_AUTH_URL` is optional; production defaults to `APP_URL`. `BETTER_AUTH_SECRET` is optional and falls back to `SESSION_SECRET`; a dedicated 32+ character secret can be set later for rotation isolation.

## Residual transition work

- Existing legacy JWT sessions remain valid until their 7-day TTL; passkeys and SAML still mint legacy sessions and are dual-read. Retiring legacy sessions requires migrating those issuers and removing the dual-read path.
- The legacy `/api/public/auth/sign-in` route remains for compatibility/tests/API clients; the React UI uses Better Auth.
- Better Auth's fixed 7-day session plus 24h `updateAge`; no Better Auth plugin for passkeys/two-factor/SAML was installed because those systems remain application-owned during this cutover.
