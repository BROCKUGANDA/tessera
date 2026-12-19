# Frontend Audit — Tessera (React 19 + Vite + React Router 7 + Tailwind v4)

Scope: src/App.tsx, src/pages/**, src/components/** (a11y basics limited to src/components/signature and src/components/layout), API call paths vs src/server/routes/*.ts and docs/API_CONTRACTS.md.
Findings are factual observations only — nothing fixed. Severity: high / med / low.

---

## 1. Routes (src/App.tsx) vs pages / links

- **src/App.tsx:167** — stale comment "Public editorial website (17 routes)"; the block actually declares 20 routes. low
- **src/App.tsx:189** — stale comment "Authentication & Onboarding (7 routes)"; the block declares 8 routes. low
- **src/pages/public/SubPages.tsx:601 and :515** — pricing/CTA links go straight to `/org/checkout?...`, bypassing the public `/checkout` route (`CheckoutRedirect`, App.tsx:91-93) which exists only to redirect there; two checkout entry points, redirect route effectively unused by site links. low
- **src/components/layout/CommandPalette.tsx:326** — clicking a *person* search result navigates to `/app/network` (list root) and discards `item.id`; the person-detail route `/app/network/:id` exists but is never used from here, so the result cannot open the person's node/path. med
- **src/components/layout/CommandPalette.tsx:352** — opportunity search results navigate to `/app/opportunities` (list root) ignoring `item.id`; route `/app/opportunities/:id` exists but unused. low
- **src/components/layout/CommandPalette.tsx** ROUTES block — `adminOnly` org entries (`/org/members`, `/org/policies`, …) render through the `/org/*` catch-all; all map to existing `ORG_TABS` in src/pages/org/OrgWorkspacePage.tsx:62-71, so no broken org link found. (no issue)
- **src/App.tsx:222-226** — `/app/intentions/new` and `/app/intentions/:id` both render IntentionsPage; `IntentionsPage.tsx:16` seeds `builderOpen` from `pathname.endsWith('/new')` **once** (useState initializer), so closing the builder leaves the URL at `/app/intentions/new` with the panel closed (stale URL until a save/navigate). low
- **src/pages/auth/AuthPages.tsx:66** — `nextPath` guard accepts any same-origin path; `?next=/auth/sign-in` is possible and the mount effect at :143-149 can navigate back to sign-in repeatedly (redirect loop guard relies on replace + effect deps, no explicit loop breaker). low
- Route coverage cross-check: every page component imported by App.tsx has a route, and every quoted `to=`/`navigate(` route in src resolves to an App.tsx route except `src/pages/app/NotificationsSettingsPage.tsx:353` (`href="/api/v1/openapi.json"`, a real server endpoint, not a SPA route). No page-linked-but-missing routes found.

## 2. API calls vs server routes (src/server/routes/*.ts)

Path+verb cross-check of all 172 apiJson/apiFetch/apiDownload call sites against server routes: all resolve to an existing route with matching verb. Findings below are param/field/flow mismatches.

- **src/pages/app/AgentControlPage.tsx:164** — `runA2A` sends `reuseNonce` to `POST /api/v1/a2a/discover`, but the server schema (src/server/routes/agents.ts, `router.post('/a2a/discover')`) has no `reuseNonce` field (zod strips unknowns) and `dispatchA2ADiscovery` (src/server/services/a2aGateway.ts) takes no nonce param. The UI's replay-409 test branch (`AgentControlPage.tsx:183-184`, expects HTTP 409 on reused nonce) can never trigger. med
- **src/pages/auth/AuthPages.tsx:80-85** — `handleSso` builds connection/organization/provider but never sends a `state` param to `GET /api/v1/auth/workos/authorize`; server workosSso.ts:127-135 reads `state` (optional) and the callback `GET /auth/workos/callback` reads `req.query.state` — stateless SSO start, CSRF `state` round-trip not exercised by frontend. low
- **src/pages/app/CommandPalette.tsx:208** — `GET /api/v1/search?q=…` matches server `GET /api/v1/search` (workspace.ts:20, reads `req.query.q`). Server returns `intents/people/introductions/opportunities/templates`; frontend `SearchResults` matches. no issue
- **src/pages/app/DiscoverPage.tsx:62-70** — sends `mode`, `q`, `industry` to `GET /api/v1/discover`; server discovery.ts:16-22 reads `mode/q/industry/region`. Frontend never sends `region` although a region filter hint exists in UI copy (DiscoverPage.tsx:161) — server-side `req.query.region` dead for this client. low
- **src/pages/app/NetworkPage.tsx:60-62** — sends `mode`, `q` to `GET /api/v1/network`; server discovery.ts:434-438 reads only `mode`,`q`. docs/API_CONTRACTS.md documents `GET /api/v1/network?mode=&depth=&q=` — `depth` is sent by neither client nor server (contract/server mismatch, surfaced from frontend audit). low
- **src/pages/org/OrgWorkspacePage.tsx:123-127** — members tab never loads a member list; no `GET /api/v1/org/members` call exists although docs/API_CONTRACTS.md lists `GET/POST /api/v1/org/members` and nav links to `/org/members` (server only has `PATCH /org/members/:memberId`, enterprise.ts:408). Members tab renders without member rows fetch. med
- **src/pages/app/AgentControlPage.tsx:146** — `DELETE /api/v1/agents/memories/:id`; docs/API_CONTRACTS.md says `GET/DELETE /api/v1/agents/memories/:id` but server agents.ts:140 registers DELETE only — GET documented but absent (client never calls GET; single-memory reload impossible). low (contract/server gap)

## 3. React bugs (keys, hooks, unmount, boundaries)

- **src/hooks/useApi.ts:20** — `useCallback(…, [path])` omits `options`; any caller passing a new object literal per render gets a stale `options` closure. med
- **src/pages/app/ExtensionsPage.tsx:19-21** — `runSearch` awaits `apiJson` with no try/catch: a rejected promise in an onClick handler is an unhandled rejection (no toast, no console). med
- **src/pages/app/ExtensionsPage.tsx:14-16** — three `apiJson(...).then(...).catch(() => {})` fire-and-forget loads in `useEffect`: all failures swallowed, UI stuck on "Loading…" forever with no error state. med
- **src/components/layout/CommandPalette.tsx:200-212** — search effect `catch { setResults(EMPTY_RESULTS); }` swallows the error silently (no console.error/toast) and keeps `searching=false`; also `setResults` may run after the palette unmounts (async setTimeout callback, no mounted guard). low
- **src/pages/auth/AuthPages.tsx:130-139** — invitation-preview `fetch(...).then(setInvitePreview)` without cleanup/abort: setState on unmounted component possible; `:121-126` referral fetch `.catch(() => undefined)` silent. low
- Index keys: static lists keyed by index — src/pages/app/AnalyticsPage.tsx:56, HomeDashboard.tsx:174, IntegrationsPage.tsx:263 & :549, IntroductionsPage.tsx:431 & :569, WorkspaceHubsPage.tsx:247/723/729/1214, PublicExtrasPage.tsx:196, SubPages.tsx:635, src/components/ui/index.tsx:251 (`key={\`${idx}-…\`}`). Acceptable for static lists but brittle under reorder/filter. low
- **src/components/layout/WorkspaceShell.tsx:262** — `<main key={resetVersion} …>` forces a full subtree remount of every page on sandbox reset (workaround for stale state instead of a reset callback). low
- **src/App.tsx:80-88 (AutostartHandler)** — effect deps include `startSandbox`/`navigate` from context; guarded by `triggered` ref so it runs once, but the guard makes a second `?autostart=1` visit in the same session a no-op (intended?) and `cleaned.delete('persona')` drops the persona hint before `startSandbox(persona)` reads it from `params` (works only because `params` is read before delete). low
- setState-after-unmount pattern (no mounted guard / no AbortController) in pages that fire `load()` from `useEffect` and mutate state in `.then`: src/pages/app/AgentControlPage.tsx:102-118 (`Promise.all` + setters), HomeDashboard.tsx:88-104, DiscoverPage.tsx:58-70, IntroductionsPage.tsx loaders, WorkspaceHubsPage.tsx loaders. React 19 tolerates it, but stale setters still run. low (pattern)
- **src/components/ui/index.tsx:705-720 ErrorBoundary** — root-level boundary only; no route/widget-level boundaries, and `componentDidCatch(_error, _info)` is an empty body with comment "Error captured by boundary": render errors are swallowed with no console.error/report, and the fallback UI offers only reload. high (silent error loss)
- **src/pages/app/PrivacyPage.tsx:114** — `URL.revokeObjectURL(url)` runs immediately after `a.click()`/`a.remove()`; the download can be cancelled before the browser starts it (src/lib/firebase.ts apiDownload correctly delays revoke by 2000ms — this inline copy does not). med
- **src/components/ui/index.tsx ToastProvider pushToast** — `[...prev.slice(-2), item]` caps history at 3 visible toasts; rapid failures evict earlier messages before their 4200ms timer. low

## 4. Dead code

- **src/hooks/useApi.ts, useDebounce.ts, useKeyboardShortcut.ts, useLocalStorage.ts, useMediaQuery.ts, usePagination.ts** — all six hook modules are exported/defined but imported by zero files in src. med (dead code, ~6 files)
- **src/components/signature/IntroductionRoom.tsx** (9.2 KB) — component file never imported anywhere (only `IntroductionRoom` interface in src/lib/types.ts:210); dead component. med
- **src/components/signature/{ConsentSeal,PrivacyBoundaryIndicator,MutualMatchCard,RelationshipPathExplorer,TrustProvenancePanel,IntentConstellation,IntroductionProgressRail,AgentActivityChronicle}.tsx** — eight 2-line re-export shims (`export { X } from './index'`); all pages import from the barrel `../../components/signature` (index.tsx), so the shim files are never referenced. low (dead files)
- **src/components/ui/index.tsx:641 Badge, :656 Chip, :672 Progress, :684 Stepper** — exported but never imported anywhere in src. med (dead exports in the one file that also holds live UI)
- **src/lib/assets.ts** — `resolveAsset`, `fallbackImageDataUrl`, `fallbackSurfaceClass` never referenced; the only user of `src/assets/images/*.jpg` (heroSalon/twoDoors/brassToken/atriumLight) is this dead module, so all four images are unreferenced dead assets. med
- **src/lib/firebase.ts** — `googleAuthProvider` exported but unused outside its own module (signInWithGoogle uses the local const). low
- **src/pages/org/OrgEnterpriseTabs.tsx** — `BillingEnterpriseTab`, `DevelopersTab`, `SecuritySsoTab`, `ComplianceTab` are re-exported/defined but the only imports are the four used by OrgWorkspacePage; confirm no orphan tab components (all four used). no issue found

## 5. Swallowed errors / silent failures

- **src/components/ui/index.tsx:715** — `componentDidCatch` empty: no console.error anywhere in frontend src (grep for console.error/warn/log in src excluding server/db: zero hits) — every caught error in pages goes to toast-or-nothing, and boundary crashes vanish entirely. high
- `.catch(() => undefined)` on DELETE/mutations with no user feedback and no refresh-on-failure: src/pages/app/RelationshipsPage.tsx:184, WorkspaceHubsPage.tsx:917 & :1427, OrgEnterpriseTabs.tsx:464/:523/:882, OrgWorkspacePage.tsx:210/:268, CheckoutPage.tsx:282, src/lib/auth.tsx:288 (`logOut().catch(() => undefined)` can leave a half-signed-out session silently). med
- **src/lib/firebase.ts:26,28** — `signUpWithEmail` wraps `updateProfile` and `sendEmailVerification` in `.catch(() => undefined)`: a failed verification email (or displayName) is invisible — account created, user never receives verification link, UI says success. med
- **src/pages/app/ExtensionsPage.tsx:14-16** `.catch(() => {})` (see §3). med
- **src/pages/auth/AuthPages.tsx:126** referral fetch `.catch(() => undefined)`; **src/pages/app/DiscoverPage.tsx:55** `.catch(() => undefined)`. low

## 6. a11y basics (src/components/signature + src/components/layout only)

- No `<img>` elements in signature/layout dirs; TesseraMark is svg+text with aria-hidden icon — no missing-alt findings in scope. (none)
- **src/components/layout/CommandPalette.tsx:259** — palette search `<input>` has placeholder only, no aria-label (dialog is labelled, the field is not). low
- **src/components/layout/CommandPalette.tsx** — `role="dialog"` panels (palette, shortcuts Dialog) have no focus trap / initial focus restore; Escape works, Tab stays in document. low
- **src/components/layout/WorkspaceShell.tsx:426** — unread badge `{me!.unreadNotifications}` inside the notifications Link: non-null assertion, and the bare count span is announced twice (aria-label already includes count). low
- **src/components/layout/WorkspaceShell.tsx:437** — mobile sandbox persona `<select>` omits the `relationship_manager` option that the desktop select (line ~415) offers; persona switching incomplete on mobile. low
- **src/components/signature/RelationshipOrbit.tsx:246** — `focus:outline-none` on interactive `g[role=button]` nodes removes the visible focus ring for keyboard users (tabIndex=0 + keydown handled, but no focus-visible style). low
- **src/components/layout/WorkspaceShell.tsx** mobile drawer `aria-modal="true"` without focus trap / inert background. low
- Buttons read in scope all carry text or aria-label (palette results, orbit zoom/view toggles, shell sign-out/theme/palette/shortcuts) — no accessible-name failures found in signature/layout. (none)

---

### Summary counts (by severity)
high: 2 — silent error loss (ErrorBoundary empty componentDidCatch + zero console.error anywhere in frontend); swallowed `.catch(() => {})`/silent-failure cluster in ExtensionsPage/AuthPages/firebase signUp.
med: ~14 (CommandPalette person-result navigation, reuseNonce broken replay test, org members tab no fetch, useApi stale options, PrivacyPage revokeObjectURL timing, six dead hook files, IntroductionRoom dead component, dead ui exports Badge/Chip/Progress/Stepper, dead assets.ts/images, silent DELETE `.catch(()=>undefined)` cluster, firebase signUp swallowed verification email, ExtensionsPage unhandled rejection).
low: remainder (stale comments, index keys, a11y nits, stale-URL builder, etc.).

Top 3 critical:
1. src/components/ui/index.tsx:715 ErrorBoundary.componentDidCatch empty + no console.error anywhere in src frontend → every render error and every caught failure is invisible in production (high).
2. src/pages/app/ExtensionsPage.tsx:14-16/19-21 + the `.catch(() => undefined)` DELETE cluster → failures silently vanish, UI shows stale success/empty states (high/med).
3. src/pages/app/AgentControlPage.tsx:164 reuseNonce field the server strips → the A2A replay-nonce 409 test can never pass, a documented test path is dead (med, contract mismatch).
