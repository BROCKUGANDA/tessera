# AUDIT_MFA.md — Tessera MFA / passkeys batch (staging gate record)

Scope: self-contained TOTP MFA for users + WebAuthn passkey registration/login, tenant-scoped.
Staging DB: localhost:5433/tessera. Gates: `npm test` green (24 pass / 0 fail) before and after;
`npm run lint` (`tsc --noEmit`) clean before and after; dev server smoke via sandbox token.
Honest scoping (per batch item): Fire/WorkOS provider MFA stays provider-console config and is NOT
implemented here — login flows are provider-gated and untested, exactly as instructed. TOTP enroll /
verify / disable are self-contained behind auth; nothing fakes a provider.

## 1. What landed (schema, staging push)

`src/db/schema.ts` users columns (pushed to staging with `npx drizzle-kit push --config src/db/drizzle.config.ts`):
- `mfa_enabled` boolean default false, `mfa_secret` text (AES-256-GCM envelope of the enabled seed),
  `mfa_pending_secret` text (envelope of the seed awaiting `/verify`).
New tenant-root table `webauthn_credentials` (id, organization_id, user_id, credential_id unique,
public_key base64url COSE, counter, transports jsonb, device_type, backed_up, aaguid, device_label,
last_used_at, is_demo) pushed the same way; indexes on user_id / organization_id.
RLS: `ALTER TABLE public.webauthn_credentials ENABLE ROW LEVEL SECURITY` +
`CREATE POLICY tenant_isolation ... USING (organization_id = current_setting('app.tenant_id', true)::text)`
— same policy shape as AUDIT_RLS tenant-root tables, so credential rows are tenant-scoped.
**Observed twice:** `drizzle-kit push` DROPs every existing RLS policy before applying schema changes
(baseline re-run and this push both did it). After each push all 49 tenant-root `tenant_isolation`
policies + 5 global `public_access` policies were re-applied verbatim (AUDIT_RLS §2 shape) plus the new
table's policy: pg_policies count 55, verified. No table rollback needed.

## 2. TOTP MFA (self-contained, no external dep)

`src/domain/mfaTotp.ts`: RFC 6238 HMAC-SHA1 in `node:crypto`, dynamic truncation, 6 digits / 30 s
period; base32 (RFC 4648) encode+decode handwritten; `otpauthUri` key-URI. Verified against RFC 6238
Appendix B SHA1 vectors (T=59→94287082, 1111111109→07081804, 1111111111→14050471, 1234567890→89005924,
2000000000→69279037, 20000000000→65353130, 8-digit all OK) via scratch tsx run (not committed).
Verify window ±1 time step (clock skew); same-window replay is therefore possible by design — noted in
§5. Code comparison is `crypto.timingSafeEqual` on equal-length strings.
Secrets at rest: `src/server/services/mfaSecrets.ts` AES-256-GCM envelope (`mfav1:iv||tag||ct` base64),
key = sha256(MFA_SECRET_ENCRYPTION_KEY). **Fail closed:** enroll/verify/disable return
503 `{configured:false}` when the key is unset — no raw seed at rest, unlike legacy webhook back-compat.
Staging smoke set a throwaway key in gitignored `.env`; `.env.example` documents
`MFA_SECRET_ENCRYPTION_KEY` (rotate per deployment).

Endpoints behind auth (`createMfaRouter`, mounted `/api/v1` with requireAuthScoped like the other routers):
- `GET /api/v1/me/mfa/status` → `{mfaEnabled, pendingEnrollment, issuer}` (no secret material).
- `POST /api/v1/me/mfa/enroll` → creates pending enrollment, returns `{secret(base32), otpauthUri, mfaEnabled:false, note}` exactly once; 409 when already enabled; re-enroll replaces a pending enrollment.
- `POST /api/v1/me/mfa/verify {code}` → pending code enables (`mfa_enabled=true`, secret moved from pending, pending cleared); with MFA already on it re-checks the active code `{valid:true}`; 400 invalid/denied with audit `mfa.verify_denied` outcome denied; 400 when neither pending nor enabled.
- `POST /api/v1/me/mfa/disable {code}` → requires MFA on AND the active code (stolen session cannot silently drop the second factor); clears secret+pending, audit `mfa.disabled`; 400 wrong code.
- `POST /api/v1/me/mfa/enroll/cancel` → abandons pending enrollment.
Audit events appended per repo convention (`appendAuditEvent` actions `mfa.enabled/disabled/verify_denied/disable_denied`).
`/api/v1/auth/mfa challenge` intentionally NOT built: TOTP is time-based (no server challenge to issue),
and login flows stay provider-gated/untested per scope — a challenge endpoint would fake a login gate that
does not exist. Honest gap recorded in §5.

Smoke (sandbox token, org_admin persona, demo user): status 200; enroll 200 secret+URI once; wrong code
verify 400 denied; correct code (independent Python TOTP implementation, base32 interop) verify 200
`{mfaEnabled:true,enabled:true}`; status true; disable wrong code 400; correct code disable 200
`{mfaEnabled:false,disabled:true}`; enroll while enabled 409; cancel 200; verify-without-pending 400.
Re-enroll after disable 200. All as designed; staging demo users reset to mfa_enabled=false afterwards.

## 3. Passkeys WebAuthn (tenant-scoped registration/login)

Dependency gate: `@simplewebauthn/server` was NOT installed. Network install succeeded
(`npm view` 200; scratch `npm install @simplewebauthn/server@latest` OK; in-project
`npm install @simplewebauthn/server@14.2.1 --save` added to package.json dependencies + lock) →
implemented per instruction; nothing faked, no STOP/blocker reported.
Registration (authenticated; actor org written into every credential row; RLS `tenant_isolation` covers
the table; dupe check per credential_id):
- `POST /api/v1/me/passkeys/register/options` → SimpleWebAuthn `generateRegistrationOptions`
  (rpName Tessera / rpID WEBAUTHN_RP_ID default localhost, attestation none, residentKey/userVerification
  preferred, excludeCredentials from the actor's existing credentials); challenge held server-side
  keyed `reg:<userId>` 5 min TTL.
- `POST /api/v1/me/passkeys/register/verify` → `verifyRegistrationResponse` (expectedOrigin
  WEBAUTHN_ORIGIN default http://localhost:3000, comma-list supported; expectedRPID rpID) then inserts the
  credential row with counter/transports/deviceType/backedUp/aaguid; audit `passkey.registered`;
  409 duplicate credential_id; failure returns `{verified:false, error}` never a fake success.
Login (public, mounted before requireAuth like WorkOS SSO):
- `POST /api/v1/auth/passkeys/options {email}` → resolves the user, scopes the request client's tenant
  GUC to the user's org (`scopeRequestTenant`) BEFORE the credential lookup, then lists only that org's
  credentials (app filter userId+organizationId on top of RLS). Unknown email returns options with empty
  allowCredentials (no user enumeration) and `hasPasskeys:false`.
- `POST /api/v1/auth/passkeys/verify {email, assertion}` → one-shot challenge (consumed; 400 expired/
  missing), tenant-scoped credential fetch, `verifyAuthenticationResponse` with stored counter, replay
  guard (`newCounter !== 0 && newCounter <= stored counter` → 401), counter+lastUsedAt persisted, role
  from live membership, then `mintSessionJwt` tessera-sso session JWT (requireAuth Path3 re-validates
  membership live; SESSION_SECRET unset → 503 `configured:false`). Audit `auth.passkey_login`.
Cross-tenant proof (staging): synthetic meridian credential visible to
elena.vance@meridian.example options (`allowCredentials:[{id:"probe-cred-id"...}]`, hasPasskeys true)
while amara.diallo@helios.example got `hasPasskeys:false` and no allowCredentials; probe row deleted after.
Unauthenticated registration options 401; garbage attestation 400 `{verified:false, error}` (library
parse error surfaced, not faked); login verify without/with challenge on unknown credential 401
"Passkey not recognized"; fresh email without options call 400 challenge missing.

## 4. Gates

- `npm test` 24 pass / 0 fail before and after (unchanged test files; npm test script untouched).
- `npm run lint` clean before and after (`tsc --noEmit`).
- Dev server smoke: sandbox session mint 200; `/api/v1/me` 200 baseline; MFA + passkeys endpoints as §2/§3.
- `openapi.json` paths extended with the 8 new endpoints (live check 200).
- Startup warns when MFA_SECRET_ENCRYPTION_KEY unset (mirrors webhook warning).

## 5. Remaining risk / honest gaps

1. **Provider MFA not implemented**: Fire/WorkOS MFA lives in provider consoles; login flows unchanged,
   provider-gated, untested. TOTP enrollment does NOT gate any login today — `mfa_enabled` is a stored
   flag + self-service endpoints only. Wiring it into Firebase/WorkOS sign-in needs provider config this
   batch cannot complete.
2. **WebAuthn round-trip untested headless**: registration/login verify paths were exercised through
   error branches (options 200 shapes, 400/401 rejections, tenant-scoped allowCredentials); a real
   attestation/assertion round-trip needs a browser authenticator (Chrome virtual authenticator not
   driven here). Library v14.2.1 verification itself is trusted; the storage/tenant wiring is what was
   smoke-tested.
3. **In-memory challenge store**: single-process Express; restart drops pending flows (fail closed with
   a new options call). Multi-instance deployments need a shared store before passkey login works
   across workers.
4. **TOTP same-window replay**: ±1 step window accepts a code replayed within the window; production
   should consume codes per step or narrow the window after provider login gates exist.
5. **RLS runtime bypass**: runtime role `tessera` remains superuser (AUDIT_RLS §5 risk 1 unchanged), so
   the new table's policy is enforced only for non-superuser roles; app-level tenant filters carry
   isolation today. Least-privilege role switch still blocked by the known pre-actor membership lookups.
6. **Secret rotation**: MFA_SECRET_ENCRYPTION_KEY rotation invalidates stored envelopes (verify/disable
   503 configured:false until re-enroll); document key as deployment-stable.
7. **Passkey login vs Firebase SSO**: passkey login mints the tessera-sso session JWT accepted by
   requireAuth Path3; it does not mint Firebase tokens, so Firebase-gated client flows keep their own
   provider sign-in.
