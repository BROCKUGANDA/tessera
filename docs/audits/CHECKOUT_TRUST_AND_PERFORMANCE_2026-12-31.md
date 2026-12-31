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

_This section is completed after the four implementation workstreams are integrated and tested._

## Lighthouse protocol and results

_This section is completed with the post-change runs and the exact before/after commands._

## Production verification

_This section is completed with the real test-account sign-in, checkout preflight and cleanup evidence._
