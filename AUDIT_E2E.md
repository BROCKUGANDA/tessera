# Browser E2E Smoke Audit — Tessera public unauthenticated flows

Date: 2026-12-19. Tooling: `kane-cli` 0.10.16 (`run "<objective>" --agent`, NDJSON stdout), auth `kane-cli whoami` = oauth, user otemaach, token valid; `KANE_CLI_USER_AGENT=prime-agent`; headless Chrome. Dev server started for the audit: `npm run dev` (tsx server.ts) in repo root, serving http://localhost:3000; killed afterwards (port 3000 freed, bash wrapper exited 1 on terminate).

Environment notes (factual):
- First kane-cli run aborted exit 2: "Google Chrome is required but was not found in Program Files or AppData." Remedied exactly as kane-cli's error suggested: `winget install --id Google.Chrome -e --silent` succeeded; runs re-executed. This was not a token/login failure, so the `kane-cli login` retry was never needed.
- One run aborted at the startup gate exit 1 "No start URL provided" (direct-GET objective named no site); retried adding `--url http://localhost:3000` and passed.

## What ran — all objectives PASSED (exit 0, run_end status passed)

1. Homepage hero h1 + console — objective: go to http://localhost:3000, verify hero h1 "The most valuable relationship is often the one you have not discovered yet." visible, assert no console errors, no uncaught JS exceptions, store console errors as home_errors. PASS (124.8s). h1 verify step (steps/3-0-3) status passed; home_errors = [].
2. Public pages HTTP 200 — direct GETs: /pricing, /trust, /security; assert each response status 200. PASS (74.4s). final_state: pricing_status 200, trust_status 200, security_status 200.
3. /pricing browser — hero title "Straightforward commercial licensing." visible (hero_title_visible true); no console errors (pricing_errors []), no uncaught exceptions, no failed network requests. PASS (66.8s).
4. /trust browser — hero title "Privacy is not a settings toggle. It is the data model." visible true; trust_errors [] ; same console/network asserts. PASS (61.2s).
5. /security browser — hero title "Engineered to verify, never ask for blind faith." visible true; security_errors []; same asserts. PASS (50s).
6. /auth/sign-in — email input present true, password input present true, "Sign in with Email" submit button present true (src/pages/auth/AuthPages.tsx sign-in branch: Work email required type=email, Password required, button "Sign in with Email"). No credentials entered, no sign-in submitted, Google SSO not exercised (credential-gated journeys out of scope — no provider keys, nothing faked). signin_errors = []. PASS (49.4s).

## Console errors found

None on any audited page. Per-run browser console logs (tests/*/logs/0-console.ndjson inside each session's evidence zip under ~/.testmuai/kaneai/sessions/<session>/evidence/*.evidence) contain only `[vite] connecting...` / `[vite] connected.` (debug) and the React DevTools tip (info). Zero error/warning rows across all six runs, so there are no UI-bug file:line entries to report.

Excluded as out of scope: older unrelated ShieldLedger sessions dated 2026-08-25 in the same kane sessions directory show wallet-connector console errors (assets/index-m8b1ynEK.js:62286, "Could not find wallet connector API" / Midnight Lace wallet) — different app and task, not part of this audit's flows.

## Blockers

None. kane-cli authenticated and available; Chrome installed; dev server ran; every objective executed end-to-end with pass results. Credential-gated auth journeys intentionally not tested without provider keys.
