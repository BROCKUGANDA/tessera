# Rate-limit bucket isolation and bounded storage

**Date:** 2026-12-22
**Status:** Implemented and locally validated; deployment behavior remains unverified
**Scope:** Per-policy rate-limit state, stable mount scoping, and bounded bucket storage.

## Changes and rationale

- `src/server/middleware/rateLimit.ts` now allocates a bucket map inside each `rateLimit` middleware instance. Separate policies no longer consume or reset one another's token budgets.
- Keys use the proxy-aware client IP and Express `req.baseUrl` mount prefix, rather than request method, route pattern, or path. Requests to different endpoints under the same mounted limiter share one budget, preventing path variation from creating fresh buckets.
- Each policy is bounded to 20,000 buckets. At capacity, a prune scan runs at most once per second and reclaims only buckets whose token budget has naturally refilled; if the map remains full, new keys receive a rate-limit response instead of evicting an active client's bucket. The cadence avoids a full-map scan for every repeated unknown-client request.
- `src/server/middleware/rateLimit.test.ts` covers independent policies, path variation, configured refill, and capacity behavior. The tests use synthetic addresses and a controlled clock; no production traffic or customer data was used.

## Verification

- Targeted `rateLimit.test.ts` — **4/4 passed** after the change. The tests cover the original cross-policy state, per-path bucket, and active-budget eviction risks. A pre-change executable baseline was not captured in this worktree.
- `npm test` — **90/90 passed**, including all four limiter regressions.
- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed; Vite transformed 2,322 modules.
- `npm run security:scan` — passed; 291 file contents scanned from 322 tracked/non-ignored untracked paths.
- IDE project rebuild — passed with no reported problems.

## Limitations and follow-up

- Buckets are process-local and in-memory. Multiple application instances do not share counters, and all counters reset on process restart; this is not a distributed rate limiter or a production-wide quota guarantee.
- When a policy reaches 20,000 non-refilled client/mount keys, unseen keys are denied until existing buckets naturally refill and can be reclaimed. Monitor for capacity exhaustion and evaluate shared storage before relying on aggregate limits across horizontally scaled instances.
