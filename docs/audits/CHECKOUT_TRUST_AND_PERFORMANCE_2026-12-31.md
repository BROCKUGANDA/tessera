# Checkout trust, plan-aware signup, hero performance — 2026-12-31

## Scope

This workstream covers:

- plan selection at sign-up and a direct verified path to a paid checkout;
- a Free path that never enters payment;
- a branded, animated, trust-first checkout that keeps Paystack responsible for card and bank data;
- preserving Tessera's custom organization, membership and RBAC model;
- surfacing the entitlements already enforced by plans;
- fixing the production hydration mismatch, hero flash and slow hero paint;
- Lighthouse before/after measurement without UI/UX regression;
- durable project-scoped Sentinel identify configuration; and
- a real production sign-in check with cleanup.

## Research basis

- Paystack, [Build your first checkout](https://paystack.com/docs/v2/payments/online/quickstart) and [Webhooks](https://paystack.com/docs/payments/webhooks): initialize server-side, open the hosted payment UI, verify on the server, validate webhook signatures over the raw body, never expose a secret key in frontend code.
- Paystack, [Compliance at Paystack](https://paystack.com/compliance): Paystack is audited as a PCI DSS Level 1 Service Provider and holds ISO 27701. Tessera must not claim its own PCI certification.
- OWASP, [Email Validation and Verification](https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html) and [Business Logic Security](https://cheatsheetseries.owasp.org/cheatsheets/Business_Logic_Security_Cheat_Sheet.html): verify mailbox ownership, keep account-existence responses generic, rate-limit email-sending and verification endpoints, and make codes time-limited and single-use.
- web.dev, [Optimize Largest Contentful Paint](https://web.dev/articles/optimize-lcp), [Optimize resource loading with the Fetch Priority API](https://web.dev/articles/fetch-priority) and [Core Web Vitals](https://web.dev/articles/vitals): the LCP image must be discoverable in the initial HTML, must not be lazy-loaded above the fold, should be sized responsively, and should carry a high fetch priority; target LCP ≤ 2.5 s, CLS ≤ 0.1 and TBT ≤ 200 ms.

## Pre-change evidence

Measured against production (`https://tessera.aiazimara.com`, deployed commit `527207f`) before implementation:

- **Lighthouse could not complete.** Lighthouse 13.9.1 (mobile and desktop) and 12.8.2 (mobile) both returned `NO_NAVSTART` on `/` and `/pricing`. Accessibility, best-practices and SEO scores were partially produced for `/pricing` (100 / 96 / 100), but performance and all timing metrics were unavailable. This is recorded as a real defect, not suppressed.
- **React hydration failure.** A browser run on `/` and `/pricing` logged `Minified React error #418` (hydration text mismatch). The SSR entry rendered a different root tree from the client app, and the footer year was computed at render time.
- **Hero loading.** On a cold mobile-width (412 px) browser run, the hero image resource started around 1.43 s and finished around 2.12 s, but the image was still transparent until hydration; it became the LCP element at about 5.27 s. The current mobile layout loads a single 1,376 px-wide, 108,040-byte WebP with no responsive variants or fetch priority. `EditorialImage` starts priority images at `opacity-0` and waits for React state before showing them.
- **Layout shift.** CLS was about 0.21. The largest shift was tied to the hero content container after late Google Fonts loading; the display heading and brand mark also shifted as fonts swapped.
- **Anonymous session noise.** Public pages called `/api/v1/me` without a session and logged a 401.
- **Existing payment/security core already present.** Server-side catalog quoting, idempotent initialization, server verification, raw-body Paystack webhook verification for both `Paystack-Signature` (timestamp + HMAC-SHA512 over `${t}.${rawBody}`) and the legacy `X-Paystack-Signature`, amount/currency checks, and idempotent settlement were already implemented and are reused rather than replaced.
- **No-refund policy is enforced.** Commit `79dcd25` enforced the policy across APIs, checkout and legal pages. This workstream preserves that policy and surfaces it clearly; it does not add refund promises.

## Sentinel identify configuration

Verified live before changes: the browser sends `POST https://kv.better-auth.com/api/v1/projects/<id>/identify`; no default-global Sentinel warning appears. `BETTER_AUTH_IDENTIFY_URL` is present on the Render service and was copied into the ignored local `.env` without printing it.

Durability added in this change:

- declared in `render.yaml` with `sync: false`;
- validated at Vite build time and in production startup configuration (project-scoped HTTPS URL only; no global fallback);
- documented in `.env.example` and README;
- config tests cover missing, global, HTTP and foreign-host values.

## Implementation record

- **Plan-aware signup:** `/auth/sign-up` now offers Free, Pro, Business and Network from the live catalog, with Enterprise linked to a briefing request. The selected plan, cycle and currency are carried as intent only. The account and custom workspace are still created by the existing custom organization/RBAC provisioning; no Better Auth organization plugin was added.
- **Email verification and checkout continuation:** new `email_verification_codes` migration/service issues a 6-digit HMAC-hashed code with a 10-minute TTL, five-attempt limit, single-use consumption, resend invalidation and IP/email rate limits. Signup, resend and code-verification responses are enumeration-safe. A new account receives a code plus the existing signed verification-link fallback. After code verification the browser signs in through Better Auth with the in-memory credentials, then routes paid plans to `/org/checkout?plan=...&cycle=...&currency=...&onboarding=1` and Free plans to onboarding without checkout. Existing unverified accounts receive a fresh code/link; verified existing accounts receive only the sign-in/account-exists email. Invitation continuations no longer lose their token to the onboarding redirect.
- **Checkout:** `/org/checkout` now uses the distraction-free `RequireAuth skipShell` route and a branded three-step flow (Plan; Details; Review & pay) built from new `Checkout*` components and scoped CSS. It imports the same plan/quote/initialize/verify endpoints as before. The trust panel states Paystack's PCI DSS Level 1 provider role, what Tessera never receives or stores, what it stores/sends, server-side price calculation, auto-renewal, cancellation, the existing no-refund policy and its statutory-rights caveat, and the "do not pay twice / Verify now / support" path. Card/bank input fields and third-party payment scripts are absent; payment remains a validated, same-tab redirect to Paystack's hosted page. Internal "secret key required" messages were replaced with generic availability/support copy. Onboarding state is persisted per reference in sessionStorage so the post-payment receipt can continue to `/auth/complete-profile`; the route remains upgrade-exempt and reachable.
- **Plan value:** the public plan API now carries normalized `entitlements`, `bestFor` and `commercialTerms` derived from active plan features/limits. Pricing cards show 6-7 concrete bullets, best-for labels, billing-cycle math, grouped comparison rows, the all-plan baseline and add-ons; Home shows compact live entitlements and signup-first CTAs; Checkout uses live plan highlights; `llms.txt` and SEO structured offers were updated. Prices, limits and the no-refund policy were not changed.
- **Hero, fonts and hydration:** the hero now uses hashed responsive WebP variants through `<picture>`, explicit width/height, eager loading, `fetchpriority="high"`, a single effective preload, and SSR-visible opacity. Self-hosted latin woff2 fonts with metric-adjusted fallbacks replace Google Fonts; font preloads are hashed by Vite. The SSR and client trees now share `AppFrame`; the footer year is a build-time define. Production investigation showed a remaining hydration error (#418) caused by `founderContactEmail()` reading server env at SSR time while the browser used the default address; the public contact address is now a build-time define injected identically into both bundles (corrective commit `57ea76c`). A local production-build hydration check passed with zero errors and the hero at opacity 1.
- **Dev and runtime guards:** Vite 8's `/node_modules/vite/dist/client/` path is now allowlisted for the dev server only, fixing the blank local SPA. `BETTER_AUTH_IDENTIFY_URL` is validated as project-scoped at build/startup and declared in Render. The Sentinel identify timeout is raised to 3s to reduce abort warnings.
- **Bundle and pricing rendering:** non-home marketing pages are now lazy-loaded and the Recharts chunk is kept in the lazy analytics route, removing 425 KB from the homepage entry (initial transfers dropped from about 1.63 MB to 1.15 MB locally; production home total bytes measured 691 KB). `/pricing` now receives the `listPublicPlans` + currency + add-on catalog during SSR through an injected non-executable JSON block and a React context, so the plans and table are present in the initial HTML rather than appearing after a client fetch. Mobile pricing CLS improved from 0.451 to 0.000.
- **Trust/privacy disclosures:** the subprocessor registry now lists Render PostgreSQL, Resend, Better Auth Infrastructure (Sentinel/dash), the existing Gemini and optional OAuth providers, and Paystack's payment role. The Privacy Notice now describes payment data handling, stored payment metadata, and authentication security telemetry. No Tessera PCI certification is claimed, and the existing no-refund policy is unchanged.

## Test and verification evidence so far

- `npm run lint` passes after the final integration edits.
- `npm run build` passes (client and SSR).
- `npm test` after the final integration (lazy routes, pricing SSR, contact-email fix): **341 tests, 276 pass, 65 skipped (DB-gated), 0 fail**. The earlier pre-bundle-split run was 328 tests / 263 pass / 65 skipped / 0 fail.
- `npx tsx --test src/seo/site.test.ts src/server/config.test.ts` after the contact-email fix: **28 pass**.
- Entitlement/SEO/catalog tests: **36 pass**; includes mapping every shown entitlement to enforced features and CTA shape.
- Shared PostgreSQL signup DB tests: **5/5 pass**; full migration ledger applied through `20270127_email_verification_codes.sql`; test accounts cleaned up.
- Playwright local signup E2E: paid sign-up lands on `/org/checkout?plan=professional&cycle=annual&currency=NGN&onboarding=1`; Free lands on `/auth/complete-profile`; 0 leftover `e2e_%` users.
- Playwright local checkout walkthrough: all three steps render, trust panel and disclosures present, no card/bank input fields, pay button available, mobile 390px has no horizontal overflow; only a dev-only HMR WebSocket console error (no production equivalent).
- Production after `57ea76c`: home page returns 200, no React #418 in a browser probe, hero visible at opacity 1 with `loading=eager`, `fetchpriority=high` and a 480w portrait asset on mobile, and Founder-led shows the configured inbox. The anonymous `/api/v1/me` request still logs an expected 401 on the public page.
- After the final deploy (`ac31f10`): `npm run verify:ssr -- --base=https://tessera.aiazimara.com` passed **69/69 checks**; a production browser check of `/pricing` found no page/console errors, no loading placeholder, four plan CTAs and the hydrated plan cards. The unauthenticated `/api/v1/me` 401 remains the only expected console error.

## Lighthouse protocol and results

- **Tooling:** `scripts/lighthouse-audit.mjs` (wired as `npm run perf:lighthouse`) pins Lighthouse 13.9.1 and runs the same mobile and desktop configurations, writing JSON reports outside version control by default and failing on runtime errors or budget misses with `--enforce`.
- **Why production initially could not audit:** Chrome 159 on Windows drops `navigationStart` when `Cross-Origin-Opener-Policy` triggers a renderer swap, producing `NO_NAVSTART` ([Lighthouse issue #15382](https://github.com/GoogleChrome/lighthouse/issues/15382)). A controlled local comparison confirmed that the same app builds audit cleanly without COOP, and both `same-origin` and `same-origin-allow-popups` reproduced the bug; removing COOP would weaken production security, so the production header was retained. The audit script adds Chrome audit-only flags (`--disable-site-isolation-trials --disable-features=SpareRendererForSitePerProcess`) that keep the trace stable; these do not change what visitors receive.
- **Baseline:** no valid Lighthouse performance baseline existed before this change because the live audit failed with `NO_NAVSTART`; the documented pre-change evidence is the Lighthouse failure plus browser-lab LCP ~5.27 s, CLS ~0.21, hero invisible until hydration.
- **Final production mobile runs** (Home and Pricing, mobile emulation, audit-only COOP workaround, commit `ac31f10`):

  | Page | Performance | Accessibility | Best Practices | SEO | LCP | CLS | TBT |
  |---|---|---:|---:|---:|---:|---:|---:|
  | `/` | 53 | 96 | 96 | 100 | 3.287 s | 0.000 | 2,227 ms |
  | `/pricing` | 65 | 100 | 96 | 100 | 1.901 s | 0.000 | 1,589 ms |

  Both major layout shifts are fixed (`/pricing` CLS went from 0.451 before catalog SSR to 0.000). The mobile Performance, LCP-on-Home and TBT budgets are **not** fully met: main-thread script evaluation/hydration (and Lighthouse's own in-page evaluation in this environment) remains expensive. Sequential audits on a shared, busy host also varied substantially between runs, so these are recorded as measured rather than smoothed.
- **Host-contention caveat:** the final performance runs occurred while the shared machine reported roughly 81% CPU load. A performance-only repeat gave LCP 2.3 s and CLS 0 but TBT 3.82 s, including a 2.15 s `_lighthouse-eval.js` task. The LCP/CLS fixes, hydration fix and bundle reduction are confirmed; absolute mobile Performance/TBT values should be treated as provisional and re-run on a quiet host before being used as a release SLO.
- **Desktop:** the local production build (same source, no COOP) measured Performance 97, Accessibility 96, Best Practices 96, SEO 100, LCP 656 ms, CLS 0.000 and TBT 148 ms after the bundle split. A production desktop matrix was not completed before handoff.
- **UI/UX regression checks:** no hydration/page errors on Home or Pricing in production; homepage hero visible from SSR with the mobile portrait crop; paid signup lands on checkout while Free lands on onboarding; checkout plan/details/review and mobile 390×844 render correctly with zero horizontal overflow, a visible trust panel and zero card/bank input fields; the mobile screenshot and plan/contents were manually reviewed. Plan entitlement tests (36) and local signup/checkout browser checks passed. This is evidence of no observed regression, not a pixel-perfect visual-diff proof; no automated overlay diff was added.

## Production verification

- **Account and email verification:** on commit `ac31f10`, a temporary production account was created through the public sign-up UI using a disposable test address. Resend accepted both the verification and welcome sends with HTTP 200, but the verification email's finished delivery state was `failed` for the disposable domain; a separate deliverability probe to a second disposable domain also ended `failed`. The disposable mailbox therefore never surfaced the message. The production verification link embedded in that sent email was recovered from the Resend send log and exercised in a real browser. This verifies production sign-in and session creation, but **not** ordinary inbox delivery; production transactional delivery to a normal mailbox remains a follow-up and needs a test address supplied by the owner.
- **Sign-in path:** clicking the production verification link marked the account verified; signing in at `/auth/sign-in` created a Better Auth session (`__Secure-better-auth.session_token`, HttpOnly, Secure, SameSite=Lax) and landed on `/auth/complete-profile`. The browser's `/api/v1/me` returned 200 with `authSource: better_auth`, custom role `member`, organization `org_usr_c0e32ec247ae15ac058e`, and the existing Professional trial tier (the unchanged 2-day trial). No customer account or password was used.
- **Checkout preflight:** the authenticated test user opened `/org/checkout?plan=professional&cycle=monthly&currency=USD&onboarding=1`; the branded checkout and continuation control rendered, with zero card/bank input fields. No payment was initialized and no Charge/Paystack page was entered.
- **Cleanup:** the test account was signed out and a production deletion request was filed through `/api/v1/privacy/account/deletion-request` (HTTP 200, `pending_deletion`, writes disabled immediately, purge scheduled for `2027-01-30T23:08:34.533Z` under the existing 30-day grace period). It remains in that grace period rather than being fully purged. The test password and verification token were not written to the repository or printed in this report.
- **Residuals:** no live card charge or Paystack test-mode E2E was run in this pass (the account was Free/trial and checkout was intentionally stopped before payment); production email delivery to a normal inbox and the 30-day test-account purge remain to be confirmed; Resend returned 429 for several founder-ops notification emails during the verification window even though user verification email returned 200. The COOP security header is retained and raw production Lighthouse on Windows Chrome still needs the audit-only workaround above. The expected anonymous `/api/v1/me` 401 remains on public pages.
- **Paystack payment verification blocker:** the repository's WP2 preflight found only a live Paystack key and no test-mode key pair; `scripts/paystack-certify.mjs` refuses to run without `sk_test…`. No live checkout was attempted without owner approval. To complete payment verification, an owner must supply test-mode keys and a webhook-reachable staging deployment for the existing harness, or explicitly approve a low-value live purchase completed by a human.
