# WorkOS SSO state and callback hardening

**Date:** 2026-12-22
**Status:** Implemented and locally verified; authorized WorkOS staging verification remains open
**Scope:** Browser-bound OAuth state, callback validation, and safe post-login navigation.

## Finding and impact

The public WorkOS callback previously accepted an authorization code without proving that the browser had initiated the corresponding sign-in. An unsolicited callback could therefore cause login-CSRF or account-confusion behavior. The callback also needed a safe, browser-correlated way to retain the requested post-login path.

## Changes

- `src/server/services/ssoState.ts` creates a state value with a cryptographically random 256-bit nonce, issue time, and validated return path. Return paths are limited to a single-slash, allowlisted internal path; invalid paths fall back to `/app/home`.
- `src/server/routes/workosSso.ts` places the state in the WorkOS authorization request and a host-only `HttpOnly`, `SameSite=Lax` cookie scoped to the callback path. The cookie expires after ten minutes and is `Secure` when `NODE_ENV=production`.
- The callback consumes and clears the cookie before validating the returned state, exchanging the authorization code, or creating a session. Missing, malformed, mismatched, expired, and replayed-without-cookie state is rejected; a callback with a valid state but no code also consumes the cookie and performs no provider exchange.
- `src/pages/auth/AuthPages.tsx` continues to use the validated return path for in-app navigation after session completion. The existing frontend authorization interface is unchanged: its `state` input remains the requested next path, not the provider state value.
- `src/server/services/ssoState.test.ts` exercises the router over HTTP with stubbed provider/session dependencies and synthetic state; it does not create external accounts or use customer data.

## Verification

- `npm test` — **103/103 passed**, including ten SSO state/callback cases.
- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed; Vite transformed 2,322 modules.
- `npm run security:scan` — passed; 298 file contents scanned from 329 tracked/non-ignored untracked paths, including this evidence record.
- IDE project rebuild — passed with no reported problems.
- No live WorkOS provider, production cookie/TLS path, external IdP, or real customer account was used. Authorized staging verification is required before release.

## Limitations and follow-up

- Cookie clearing prevents normal browser reuse and each new authorization attempt replaces the browser's pending state. There is no shared server-side replay ledger; this change does not claim replay resistance if an attacker can capture and restore both the callback state and its cookie.
- `SameSite=Lax` assumes the configured WorkOS redirect returns to the application as a top-level GET. Confirm that behavior for each supported provider/connection in staging.
- CR-022 remains open for external verification. This local implementation does not complete the broader WorkOS lifecycle reconciliation or live SSO/SCIM verification tracked separately under CR-005 and CR-019.
