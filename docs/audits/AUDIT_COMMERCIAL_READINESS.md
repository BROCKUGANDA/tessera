# AUDIT_COMMERCIAL_READINESS.md — Full-stack audit, hardening & polish pass

Scope: end-to-end review of authentication/session lifecycle, authorization and tenant isolation, billing and entitlements, API robustness/rate limiting, frontend error handling/accessibility/UX, and deployment/developer hygiene. This pass fixes blocking usability issues and closes security/abuse gaps found during the audit; it does not add new product surfaces beyond finishing MFA enforcement/management.

## 1. Blocking usability fixes

| Area | Finding | Fix |
|---|---|---|
| Session restore | Refreshing a tab with a valid WorkOS SSO session token skipped `/api/v1/me`, bouncing the user to sign-in while still holding a valid token (`AuthProvider` early-return). | Initial auth effect now restores SSO/sandbox/Firebase sessions via `refreshMe()` before finishing loading. Stale 401 sessions clear both bearer stores. |
| Session expiry | A token expiring mid-use produced repeated errors on every action with no redirect. | `apiJson` emits a `tessera:session-expired` event on 401 (excluding `/auth/*`); AuthProvider clears tokens/state and route guards return to sign-in. |
| Password reset | `/auth/recover` and Settings called Firebase reset even when WorkOS is the primary provider. | New `POST /api/v1/auth/workos/password/reset` (generic response, no account enumeration, timeout) with Firebase fallback only on 503. |
| Invitations | Invitation acceptance under SSO kept the old JWT org claim; wrong-email accounts could accept; no invitation email was sent; invitation failed under least-privilege RLS. | Session JWT auth now honours live `activeOrganizationId`; accept re-scopes the tenant client, requires email match, audits acceptance, and org admins send branded invitation emails. |
| Invitation/password UX | `Completing secure sign-in???` mojibake; recovery/resend buttons had no pending state; verify page was a no-op for WorkOS sessions. | Text fixed; reset/resend/verify handlers set loading state; WorkOS sessions get accurate verified state and return-to-workspace action. |
| Autostart sandbox | `?autostart=1` failure left an infinite loading screen. | Route guard renders the error with Retry sandbox / Sign in instead actions. |
| Silent UI failures | Intentions pause/delete, notification mark-read, feature-flag toggles, A2A/MCP test buttons, webhook toggle, block deletion and clipboard copy could fail silently or claim false success. | Added try/catch feedback, copy success checks, consistent pending states, and logging. |
| Cross-surface mismatches | Meeting follow-up AI drafting sent `context` instead of `recipientContext`; deep links to a specific opportunity/match did not open/select it; introduction composer drafts leaked between rooms; queue clicks refetched the list. | Payload aligned; deep links open the drawer/select filter; composer resets per room; list loader no longer depends on selected id. |
| Extensions page | Load errors were swallowed and the page could remain stuck on "Loading…" forever; search had no error feedback or label. | Added error alert with retry, loading skeletons, search pending/empty states, labelled input, and toast on failure. |
| Mobile/a11y | Mobile persona select omitted Relationship manager; unread badge double-announced; several inputs lacked accessible names; `Field` labels broke when a control was wrapped in layout markup. | Mobile options aligned; badge aria-hidden; labels added; `Field` now propagates `id`/`aria-invalid`/`aria-describedby` to Input/Select/Textarea through a context (fixes wrapped password and all hint/error descriptions). |

## 2. Security & backend hardening

| Area | Fix |
|---|---|
| Rate limiting | Fixed double-token consumption caused by mounting `apiLimiter` on every `/api/v1` router (up to 11 tokens per request) and fixed bucket-key collisions (`req.baseUrl` made global API, auth, and MFA limiters share one bucket). Buckets are now per route/IP/method, include `Retry-After`/limit headers, and prune idle entries instead of clearing the map. |
| Request hardening | Central JSON error handler (malformed JSON → 400, oversized body → 413, unexpected errors → 500 with correlation id); `json escape` enabled; `Cache-Control: no-store` on all `/api` responses; graceful SIGTERM/SIGINT shutdown; friendly `EADDRINUSE` handling. |
| WorkOS authentication | Uses WorkOS `email_verified` for admin grant decisions (unverified email can no longer auto-grant platform_admin); outbound WorkOS/Resend calls have timeouts; sign-in/session-establishment handlers catch errors; deactivated users are refused. |
| MFA enforcement | TOTP enrollment previously did not gate login. Password/SSO/magic-auth sign-ins now return a short-lived signed MFA challenge for MFA-enabled accounts; `POST /api/auth/mfa/verify` verifies TOTP, prevents challenge replay and same-step code replay, re-validates live membership, audits `auth.mfa_verified`, and mints the normal session JWT. Settings now has full TOTP setup/confirm/disable UI; new `/auth/mfa` completes the SSO/MFA challenge step. |
| Membership lifecycle | Suspended members and deactivated accounts are rejected in both SSO and Firebase paths; last active org admin cannot be demoted/suspended; member support cases are reachable again (prefix gate exception for `POST /org/support`). |
| Billing integrity | `POST /org/billing/plan` previously let any org admin switch to Enterprise for free; direct plan switching is now restricted to synthetic sandbox sessions or platform operators (live changes go through Paystack checkout/webhooks). Added billing receipt email and idempotent webhook JSON parse-before-signature ordering. |
| Tenant enforcement | Added global tenant write gate: suspended / pending-deletion tenants retain read/export access but writes return `423 TENANT_LOCKED`. Auth lookups and invitation previews are explicitly scoped for RLS. |
| Extensions/Collab endpoints | Wrapped all handlers with a promise-aware safe router so async throws reach the JSON error path; restricted email-test and global feature-flag endpoints to platform admins; fixed notification prefs endpoint (schema columns & upsert), notification digest unread count, real audit-chain verification, cross-tenant match-feedback leak, and cross-tenant relationship/notification scoping. |
| Concurrency/perf | Per-request Postgres client queries are serialized (removes pg@8.23 overlapping-query deprecation and pg@9 breakage); sandbox demo seeding is cached per process instead of re-running idempotent seed/mark writes on every sandbox API request. |
| Email | Resend failures are logged (status/message only, no content), links honour `APP_URL`, and admin/org invitation/receipt flows are wired. |

## 3. Verification

- `npm run lint` (`tsc --noEmit`): clean.
- `npm test`: **47 pass / 0 fail** (includes new MFA TOTP/challenge tests and the previously-unwired A2A OAuth suite).
- `npm run build`: Vite production build succeeds (2322 modules).
- API flow smoke (sandbox org_admin/member/platform_admin): all core create/list/update/delete flows passed — profile, intents, offers, discovery run, matches/feedback, network/path, introductions create/approve/decline/withdraw, opportunities, relationship notes, templates, meetings/ICS, tasks, events/RSVP/create-intent, endorsements, referrals/public click, saved views, notifications, privacy blocks/export, extensions, org teams/invites/preview/revoke/suppressions/policies/audit verify/support, billing quote, platform overview/metrics.
- Browser sweep (production build, headless Chromium): all 19 public routes + 28 `/app`/`/org` routes loaded with **0 console errors, 0 page errors, 0 API 4xx/5xx**; SCIM upsell no longer triggers a 403 request on non-Enterprise plans. 404 route renders correctly. Sign-in labels/field associations resolved; login form accessible names present; 390px mobile home has no horizontal overflow and persona selector includes all four roles.
- Auth/MFA browser checks: SSO session survives reload; invalid token redirects to sign-in with `next`; TOTP setup → confirm → disable round-trips through the Settings UI; MFA challenge login verify issues a valid session, rejects reused challenge tokens, reused TOTP steps, and wrong codes.

## 4. Residual operational prerequisites (not code defects)

1. Production requires real provider secrets (`SQL_*`, `SESSION_SECRET`, WorkOS, Firebase Admin, optional Resend/Paystack/MFA encryption keys) and a TLS-terminating proxy.
2. Apply the RLS policies and least-privilege runtime DB role from [the RLS audit](./AUDIT_RLS.md) and [the least-privilege review](./AUDIT_RLS_LEASTPRIV.md) after schema pushes (Drizzle Kit drops policies when pushing).
3. MFA challenge/passkey challenge stores are single-process in-memory maps; move to Redis/DB before multi-instance deployment.
4. Local TOTP gating covers WorkOS password/SSO/magic sign-in and the passkey path is already possession-based; legacy Firebase ID-token fallback remains provider-controlled.
5. Passkey registration/login APIs exist and are tested at the server level, but no browser passkey management UI is included in this pass.
