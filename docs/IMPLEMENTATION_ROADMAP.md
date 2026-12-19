# Tessera — Master Implementation Plan & Engineering To-Do List

**Parent Company:** AI Azimara  
**Product:** Tessera (standalone venture, codename *Project Introduction*)  
**Category:** Enterprise Agentic Relationship Intelligence & Mutual-Consent Introduction Infrastructure  
**Defining Principle:** *Discover privately. Evaluate intelligently. Request permission. Connect mutually. Build relationships that compound.*

> **Brand Rationale:** In antiquity, a *tessera hospitalis* was a shared token parted cleanly into two independent halves. Neither party could claim the bond alone; trust was proved only when both halves were willingly presented together. That physical metaphor directly anchors Tessera's blind mutual-consent protocol and dual-arc aperture mark.

---

## Stack & Architectural Adaptation Matrix

The repository starts as a React 19 + Vite 8 + Express 4 + Tailwind CSS v4 + TypeScript 7 application hosted on port `3000` with Cloud SQL for PostgreSQL (provisioned via AI Studio in `europe-west2`) and Firebase Authentication. To honor the directive *"Do not replace the existing application stack without understanding why"*, we implement the full modular enterprise architecture directly on this runtime:

| Directive Layer | Reference Example | Implemented Architecture | Rationale |
|---|---|---|---|
| Frontend | Next.js + React + TS + Tailwind + Motion | React 19 + Vite 8 + React Router 7 + TypeScript + Tailwind v4 + Motion + Recharts + Zod | Preserves existing workspace runner & fast build; implements every single route in §10 with role-aware route guards. |
| Backend | NestJS modular monolith | Express 4 modular domain monolith (`server.ts` + `src/server/{middleware,services,routes}`) + `tsx` | Explicit domain boundaries across identity, tenancy, profiles, intents, discovery, matching, graph, agents, A2A, MCP, consent, introductions, integrations, governance, billing, and analytics. |
| Database | PostgreSQL (relational, no giant JSON graph) | Cloud SQL for PostgreSQL + Drizzle ORM (`drizzle-orm/pg-core`, `pg.Pool` Object Method) | Real managed PostgreSQL with all 52 normalized core entities, foreign keys, indexes, uniqueness rules, and cascade behaviors. |
| Auth & SSO | OIDC/SAML/MFA/Email | Firebase Authentication (Google Sign-In via `signInWithPopup` + server `adminAuth.verifyIdToken`) + enterprise SSO/OIDC/SAML/SCIM configuration surfaces (honestly flagged as requiring IdP credentials) + isolated synthetic Sandbox Preview token (in-memory HMAC only, never touching real tenants) | Meets platform cryptographic auth requirement with zero hardcoded credentials while allowing full interactive exploration & automated testing. |
| AI Orchestration | Provider-agnostic structured outputs | Server-side provider-agnostic wrapper (`src/server/services/ai.ts`) backed by `@google/genai` Interactions API (`gemini-helium`, `store: false`, JSON schema `response_format`) | Never touches browser bundle; returns honest error states when unavailable; never grants authorization. |
| Interoperability | A2A gateway + MCP tool layer | Real A2A gateway (`/api/v1/a2a/*`) + independent local test remote agent (`/api/a2a/remote-test-agent`) with Agent Card, HMAC signature, nonce replay guard, SSRF validation, timeout & audit logging + separate MCP tool registry/execution layer (`/api/v1/mcp/*`) | Strict separation of remote agent communication and internal tool invocation. |
| Testing | Unit + Integration + E2E + Security | `node:test` (`npx --yes tsx --test`) covering state machine, policy engine, scoring, intent conflicts, SSRF/replay, and live API contracts + headless Chromium `playwright-cli` verification | Fast deterministic verification on every critical invariant. |

---

## Phase 0 — Existing Repository Audit (Inventory)

- [x] Inspect full directory tree (`/`, `src/`, `public/`, `package.json`, `tsconfig.json`, `vite.config.ts`, `metadata.json`, `index.html`).
- [x] Record framework versions: React `19.0.1`, Vite `8.3.0`, Express `4.21.2`, Tailwind CSS `4.3.3`, TypeScript `7.0.2`, `@google/genai` `^2.4.0`, `lucide-react` `^0.546.0`, `tsx` `^4.21.0`.
- [x] Audit existing routes/pages: none (empty `src/App.tsx`).
- [x] Audit database schema: none.
- [x] Audit authentication: none.
- [x] Audit backend services: none (`server.ts` absent; `package.json` `dev` script runs plain Vite).
- [x] Audit existing UI components: none.
- [x] Audit integrations: none.
- [x] Audit visual attachments: inspected burgundy/plum/champagne/ivory editorial reference (`/public/assets/aistudio/162978_c31f80ab.jpg`) and full master directive.
- [x] Identify missing infrastructure: PostgreSQL instance, Firebase Auth config, Express backend, Drizzle schema, domain services, router, design system, AI service, A2A/MCP gateways, tests, docs.
- [x] Provision Cloud SQL for PostgreSQL (`europe-west2`, instance `ai-studio-40c0b0f3`) after user consent.
- [x] Provision Firebase Auth (`firebase-applet-config.json`).
- [x] Install single batched dependency set (`firebase`, `firebase-admin`, `drizzle-orm`, `drizzle-kit`, `pg`, `@types/pg`, `zod`, `react-router-dom`, `motion`, `recharts`, `clsx`).

---

## Phase 1 — Product Architecture & Design Specification

- [x] Create `metadata.json`, synced `index.html` (with `Playfair Display`, `Plus Jakarta Sans`, `IBM Plex Mono`), `public/favicon.svg`, and `.env.example`.
- [x] Create `docs/IMPLEMENTATION_ROADMAP.md` (this master plan & granular checklist).
- [x] Create `DESIGN_SYSTEM.md` (including Phase 2 comparison of Direction A *Private Salon*, Direction B *Network Atelier*, and Direction C *Institutional Intelligence*, selected tokens, typography, logo geometry/spacing/misuse, spacing/radii, motion, accessibility).
- [x] Create `docs/PRODUCT_REQUIREMENTS.md` (vision, personas A–F, non-goals, 12 modules, success metrics).
- [x] Create `docs/SYSTEM_ARCHITECTURE.md` (modular monolith topology, data flow, multi-tenancy, caching/rate limiting, observability).
- [x] Create `docs/DATA_MODEL.md` (all 52 normalized PostgreSQL tables, FKs, indexes, provenance, 6-tier AI memory separation).
- [x] Create `docs/CONSENT_PROTOCOL.md` (18-state introduction machine, blind mutual-consent protocol, atomic coordinated reveal, version locking, intermediary approval, revocation, replay prevention).
- [x] Create `docs/AGENT_ARCHITECTURE.md` (8 specialized agents, autonomy levels 0–3, orchestration safeguards, A2A vs MCP boundary).
- [x] Create `docs/SECURITY_THREAT_MODEL.md` (tenant isolation, RBAC/ABAC, prompt injection defense, SSRF, replay, suppression, tamper-evident audit chain).
- [x] Create `docs/API_CONTRACTS.md` (versioned `/api/v1/*` contracts + live `/api/v1/openapi.json`).
- [x] Create `docs/INTEGRATIONS.md` (provider catalog, least-privilege scopes, metadata-first default, honest unconfigured setup flows, webhook verification).
- [x] Create `docs/OPERATIONS_RUNBOOK.md` (deployment, Cloud SQL migrations, backups, health probes, incident escalation, edge-case matrix for §14).

---

## Phase 2 & 3 — Visual Exploration & Design System Implementation (EPIC 01)

- [x] Generate 4 bespoke art-directed editorial photographs in one parallel batch (no stock photos, no external URLs):
  - Private salon dusk study (`hero_private_salon`)
  - Two arched recessed thresholds (`editorial_two_doors`)
  - Split brushed champagne-brass tessera token on wine archival paper (`editorial_brass_token`)
  - European institutional library atrium (`editorial_atrium_light`)
- [ ] Configure `src/index.css` with Tailwind v4 `@import "tailwindcss";`, `@custom-variant dark (&:where(.dark, .dark *));`, full semantic CSS custom properties for Light & Dark modes, `@theme` font mappings, subtle architectural grain texture utility, tabular numeral defaults, `text-wrap: balance`, focus rings, and `prefers-reduced-motion`.
- [ ] Create `src/lib/theme.tsx` (ThemeProvider supporting `light` and `dark`, persisted preference in `localStorage`, cleanly toggling `.dark` on `document.documentElement`).
- [ ] Create `src/lib/assets.ts` (centralized client-only image URL constants + reusable graceful CSS/SVG fallback helper).
- [ ] Build `src/components/brand/TesseraMark.tsx` (primary lockup, compact icon, monochrome, light/dark variants — two independent curved arcs forming an aperture, zero chain clip art).
- [ ] Build `src/components/ui/*` reusable custom component library (Button, IconButton, Input, Textarea, Select, Field, Card/Surface, Tabs, SegmentedControl, Dialog, Drawer, Table, EmptyState, Skeleton, Alert, ToastProvider, Tooltip, Breadcrumbs, AvatarMonogram, Pagination, ErrorBoundary, StatusText — **zero static pill sandwiches, zero thick left accent borders, zero decorative pulsing dots, zero color-only status!**).
- [ ] Build signature visual components (`src/components/signature/*`):
  - `PrivacyBoundaryIndicator` (persistent contextual scope strip: Private / Org-Shared / Introduction-Authorized / Never-Match)
  - `ConsentSeal` (visual approval seal with scope, version, timestamp, expiration, and explicit disclaimer that it is a UI representation of a server-verified record)
  - `IntroductionProgressRail` (visual lifecycle rail across all key stages)
  - `MutualMatchCard` (refined anonymized opportunity card with explainable signal summary, provenance labels, and decision actions)
  - `TrustProvenancePanel` (origin, discovery method, verification status, confidence, freshness, permission scope)
  - `AgentActivityChronicle` (human-readable timeline with actor, source, purpose, authorization check)
  - `RelationshipOrbit` (interactive SVG/Canvas orbit + zoom + 6 viewing modes + accessible table view!)
  - `IntentConstellation` (interactive visual map of active requirements, offers, industries, and regions)
  - `RelationshipPathExplorer` (step-by-step approved intermediary path with authorization status per hop)
  - `IntroductionRoom` (calm, coordinated workspace after mutual reveal with separate contact-sharing consent toggle, brief, scheduling options, messages, activity log, feedback)
- [ ] Build responsive shells:
  - `src/components/layout/PublicShell.tsx` (strict 3-zone single-line Top Bar Contract: `Tessera` | `Product`, `How It Works`, `Trust`, `Pricing` | `Enter Workspace`, plus mobile drawer and quiet editorial footer linking all 17 public routes).
  - `src/components/layout/WorkspaceShell.tsx` (collapsible 248px aubergine desktop sidebar with role-aware navigation for Individual / Enterprise Admin / Platform Ops, workspace/mode indicator, compact top bar with breadcrumbs, global search trigger, theme toggle, notifications button, account menu, mobile drawer, and persistent `PrivacyBoundaryIndicator`).

---

## Phase 4 — Core Platform Foundation & Relational Data Layer (EPIC 02, 03, 04)

- [ ] Update `package.json` scripts (`dev`, `start`, `test`).
- [ ] Create `src/db/drizzle.config.ts` (`SQL_HOST`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`, `dialect: "postgresql"`, `ssl: false`).
- [ ] Create `src/db/index.ts` (`pg.Pool` Object Method using `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`; lazy connection; no startup probes; no retry loops).
- [ ] Create `src/db/schema.ts` implementing **all 52 normalized PostgreSQL tables** with foreign keys, indexes, uniqueness constraints, and deletion behavior:
  - Identity & Tenancy (8): `users`, `user_profiles`, `organizations`, `organization_members`, `teams`, `roles`, `permissions`, `sessions`
  - Agents & Interop (6): `agents`, `agent_versions`, `agent_capabilities`, `agent_authorizations`, `agent_tasks`, `agent_tool_calls`
  - Intents & Capabilities (7): `intents`, `intent_constraints`, `intent_exclusions`, `offers`, `skills`, `expertise_records`, `opportunities`
  - Graph & Provenance (5): `people`, `companies`, `relationships`, `relationship_evidence`, `relationship_paths`
  - Discovery & Matching (4): `discovery_runs`, `match_candidates`, `match_explanations`, `match_feedback`
  - Introductions & Consent (8): `introduction_proposals`, `introduction_participants`, `introduction_approvals`, `introduction_rooms`, `introduction_messages`, `introduction_events`, `consent_records`, `consent_revocations`
  - Safety & Suppression (2): `blocks`, `suppression_rules`
  - Integrations (4): `connected_integrations`, `integration_scopes`, `sync_runs`, `webhook_events`
  - Governance & Audit (2): `audit_events` (with tamper-evident SHA-256 `prev_hash` / `event_hash` chain!), `security_events`
  - Commercial & Ops (6): `usage_records`, `subscriptions`, `invoices`, `support_cases`, `feature_flags`, `notification_preferences`
  - Plus `agent_memories` (explicit 6-tier separated memory), `notifications`, `remote_agents` (A2A registry), `a2a_nonces` (replay prevention), `contact_requests` (public demo/contact forms).
- [ ] Push schema via `rpc_action` (`cloudsql.UpdateSchema`) and verify every table & column against `information_schema.columns` via `cloudsql.ExecuteSql`.
- [ ] Create `src/db/seed.ts` (idempotent realistic enterprise synthetic dataset — **strictly tagged `isDemo = true`** under isolated tenant `Meridian Capital Partners` + secondary tenant `Helios Research Institute` for cross-tenant isolation testing, 24+ people, 12+ companies, 30+ provenance-tagged relationships, 6+ active intents & offers, 8+ explainable matches, 6 introductions across distinct lifecycle states including blind pending, connector-pending, mutually active room, completed, declined, and expired, 8 specialized agents, integration catalog entries, policies, consent records, tamper-evident audit chain, billing plan & invoices, support cases, and feature flags).
- [ ] Create `src/lib/firebase.ts` (static import of `firebase-applet-config.json`, `signInWithPopup`, `logOut`, `authFetch` sending short-lived ID token).
- [ ] Create `src/lib/firebase-admin.ts` (static import of `firebase-applet-config.json`, `adminAuth.verifyIdToken`).
- [ ] Create `src/server/middleware/auth.ts` (`requireAuth` verifying Firebase ID tokens on real tenants + separate `sandbox` HMAC-SHA256 bearer verifier strictly scoped to `tenant_demo_meridian` `is_demo = true` with zero ability to access any real user/tenant; atomic user & personal workspace upsert on first Google sign-in; `otemaach@gmail.com` automatically elevated to Platform Ops + Org Admin; `requireRole` middleware).
- [ ] Create `src/server/middleware/rateLimit.ts` (per-IP & per-tenant token bucket rate limiter + security headers omitting `X-Frame-Options` for iframe compatibility).

---

## Phase 5, 6 & 7 — Pure Domain Logic, Intelligence, Agents & Mutual Consent (EPIC 05–09)

- [ ] Create pure decoupled domain modules (strictly unit-tested with `node:test`!):
  - `src/domain/introductionStateMachine.ts` — All 18 explicit states (`draft`, `candidate_detected`, `policy_check`, `eligible`, `proposal_created`, `awaiting_participant_approvals`, `awaiting_connector_approval`, `mutually_approved`, `identity_release_pending`, `introduction_active`, `meeting_scheduled`, `completed`, `declined`, `expired`, `withdrawn`, `blocked`, `cancelled`, `failed`), valid transition graph, proposal version check, expiration check, coordinated simultaneous reveal validator, blind redaction projection (guarantees zero identity leak before `introduction_active` or after `declined`/`withdrawn`/`expired`).
  - `src/domain/policyEngine.ts` — Centralized deterministic authorization evaluator (actor, tenant ownership, role, resource relationship, org policy, consent validity, 5-tier visibility scope, autonomy level 0–3, blocked users/orgs, repeated-decline suppression, never-match flag).
  - `src/domain/matchEngine.ts` — Multi-signal explainable hybrid scoring (intent compatibility, expertise complementarity, industry relevance, geographic overlap, org compatibility, outcome alignment, path strength, provenance/freshness, availability, negative exclusions), confidence band, duplicate suppression, and prompt-injection text sanitizer.
  - `src/domain/intentValidator.ts` — Structured validation, missing required field detection, contradictory objective/exclusion detection (e.g., seeking & excluding same industry/geography, expired window, autonomy cap).
  - `src/domain/securityGuards.ts` — SSRF URL validator (blocks `http`/`https` bypass, loopback, private CIDRs, link-local metadata), A2A HMAC request signer/verifier, nonce replay window validator, audit hash-chain calculator/verifier, webhook signature verifier.
- [ ] Create comprehensive unit tests:
  - `src/domain/domain.test.ts` (covering all 5 pure domain modules + every critical §14 edge case!).
- [ ] Create backend domain services (`src/server/services/*`):
  - `audit.ts` — Append-only tamper-evident SHA-256 hash-chained `audit_events` + `security_events` + chain integrity verifier.
  - `ai.ts` — Provider-agnostic AI service using `@google/genai` `ai.interactions.create` (`gemini-helium`, `store: false`, structured `response_format`, `User-Agent: 'aistudio-build'`).
  - `discovery.ts` — Runs 7 discovery modes (`intent`, `relationship`, `expertise`, `opportunity`, `event_ecosystem`, `internal_network`, `federated`), applies policy & suppression filters, persists `discovery_runs`, `match_candidates`, `match_explanations`.
  - `introductions.ts` — Orchestrates proposal creation, independent participant/connector approvals, version invalidation on material edit, revocation, decline with suppression option, atomic coordinated reveal inside a DB transaction, introduction room creation, separate contact-sharing consent, messaging, and feedback.
  - `a2aGateway.ts` — Agent2Agent protocol client/server adapter (Agent Card discovery, endpoint SSRF validation, trust policy check, HMAC signature, nonce replay protection, payload validation, timeout handling, audit logging) + independent local test remote agent (`Helios Research A2A Agent`).
  - `mcpLayer.ts` — Separate MCP tool registry & policy-gated executor (CRM lookup, calendar availability, internal graph search, relationship brief fetch — strictly rejecting unauthorized scopes and logging `agent_tool_calls`).
  - `openapi.ts` — Live OpenAPI 3.1 JSON specification served at `/api/v1/openapi.json`.
- [ ] Create modular Express route routers (`src/server/routes/*`) and wire into root `server.ts` (mounting `/api/v1/*`, `/api/sandbox/*`, `/api/a2a/*`, `/api/public/*`, `/api/health`, then `vite.middlewares` in dev or `dist` static SPA fallback in prod on `0.0.0.0:3000`).

---

## Phase 8 & 9 — Full Multi-Route Frontend Application (EPIC 10, 11, 12)

- [ ] **Public Editorial Website (17 routes, Environment A)**:
  - `/` — Flagship Private Salon homepage: 3-zone top bar, dramatic dusk salon / brass-token editorial hero (`Playfair Display`), the 5-step quiet thesis echoing the supplied editorial reference (two-column monograph cadence), interactive 3-stage blind mutual-consent preview (real interactive toggle showing *Before Approval* vs *After Mutual Approval*), 4-pillar capability bento (asymmetric), architectural trust & A2A/MCP overview, audience index (Investors, Founders, Enterprise, Communities, Talent), transparent commercial tier summary, and quiet editorial footer.
  - `/product`, `/how-it-works`, `/trust`, `/security`, `/integrations`, `/pricing` (4 tiers: Professional, Team, Network, Enterprise + optional professional services + concrete comparison matrix), `/about` (AI Azimara parent story & *Tessera* etymology + 3 design direction showcase note), `/privacy`, `/terms`.
  - Audience pages: `/for-investors`, `/for-founders`, `/for-enterprise`, `/for-communities`, `/for-talent`.
  - Lead capture: `/contact` & `/request-demo` (real validated forms persisted to PostgreSQL `contact_requests`!).
- [ ] **Authentication & Onboarding (7 routes)**:
  - `/auth/sign-in`, `/auth/sign-up`, `/auth/verify`, `/auth/recover`, `/auth/reset`, `/auth/invitation`, `/auth/complete-profile` (multi-step individual onboarding: profile -> 5-tier visibility -> first intention -> agent autonomy & tools -> optional integrations -> permissions summary -> activate; can finish without connecting email!).
- [ ] **Individual Workbench (25 routes, Environment B)**:
  - `/app/home` (Module 01: operational command center with prioritized pending decisions, active objectives, approved intros, agent chronicle, network coverage, on-demand Gemini operational summary with source citations).
  - `/app/discover`, `/app/discover/:id` (Module 05: 7 discovery modes, structured filters, natural-language query, clear provenance badges — Confirmed / User-declared / Licensed third-party / Inferred / Unverified, run discovery button, create proposal).
  - `/app/intentions`, `/app/intentions/new`, `/app/intentions/:id` (Module 03: separate Requirements & Offers tabs, Intent Constellation visual, AI-assisted natural-language structuring via Gemini + conflict detector, full CRUD, pause/activate/expire).
  - `/app/matches`, `/app/matches/:id` (Module 07: explainable multi-signal breakdown, confidence, freshness, provenance, false-positive report, exclude, re-evaluate, propose introduction).
  - `/app/introductions`, `/app/introductions/:id` (Module 08: queue filters across lifecycle states, Introduction Progress Rail, blind anonymized preview, independent approve/decline/withdraw/request-context, separate intermediary approval, sandbox counterparty test switch explicitly labeled, atomic coordinated reveal, full **Introduction Room** with separate contact-sharing toggle, messages, scheduling slots, activity log, feedback).
  - `/app/network`, `/app/network/:id` (Module 06: interactive **Relationship Orbit** graph with 6 viewing modes, zoom/pan, search, filters, expansion depth, contextual detail drawer with provenance, **Relationship Path Explorer**, and accessible tabular alternative!).
  - `/app/relationships`, `/app/relationships/:id`, `/app/opportunities`, `/app/opportunities/:id` (Module 09: post-intro workflows, configurable category views — Investor, Partnership, Recruiting, Research — private follow-ups, reminders, archive).
  - `/app/agent`, `/app/agent/activity`, `/app/agent/permissions` (Module 04: all 8 specialized agents, autonomy selector strictly 0–3, permitted knowledge/tools/actions, usage budget, pause/kill switch, live execution chronicle, 6-tier memory inspector with delete, A2A federated gateway console with live test agent ping + replay test, MCP tool explorer).
  - `/app/integrations` (Module 11: Identity/SSO, Email/Calendar, CRM, Collaboration, Data/Analytics, A2A/MCP — every connector shows connection status, authorized scopes, metadata-first toggle, sync history, honest setup wizard for unconfigured external providers requiring customer credentials, connect/sync/disconnect for mock-free configured adapters).
  - `/app/analytics` (Module 16 metrics: quality over volume — Recharts visualizations with tabular figures for discovery coverage, bilateral acceptance, median approval time, intro satisfaction, reliability).
  - `/app/notifications` (real actionable notifications with mark-read).
  - `/app/profile` (Module 02: extensive structured profile with per-field 5-tier visibility selector + **live Disclosure Stage Preview** showing exactly what outsiders see at Public, Approved Network, Blind Proposal, and Mutual Reveal stages!).
  - `/app/privacy` (Module 12: 8 transparency questions answered from live DB, immutable **Consent Ledger**, revoke consent, blocked entities & suppression rules, active sessions, real JSON data export download, account/demo reset & deletion workflow).
  - `/app/settings` (theme light/dark, notification preferences, accessibility/reduced motion note, workspace info, API documentation link).
- [ ] **Enterprise Administration (16 routes, role-gated to `org_admin` / `platform_admin`)**:
  - `/org`, `/org/overview`, `/org/members`, `/org/teams`, `/org/network`, `/org/relationships`, `/org/introductions`, `/org/opportunities`, `/org/integrations`, `/org/policies`, `/org/governance`, `/org/audit` (with tamper-evident hash-chain verification button!), `/org/analytics`, `/org/billing` (subscriptions, entitlements, usage metering, invoices), `/org/security` (SSO/OIDC/SAML/SCIM setup, security events, domain verification), `/org/settings` (retention policies, organization profile, federated network peers).
- [ ] **Platform Operations (11 routes, role-gated to `platform_admin`)**:
  - `/platform`, `/platform/tenants`, `/platform/subscriptions`, `/platform/usage`, `/platform/agents`, `/platform/integrations`, `/platform/security`, `/platform/abuse`, `/platform/support` (real support case triage), `/platform/health` (real service health metrics & DB check — zero private customer content!), `/platform/audit`.

---

## Phase 10 — Quality, Security & Acceptance Verification

- [ ] Run unit test suite (`npx --yes tsx --test src/domain/domain.test.ts`) — 100% pass.
- [ ] Run live backend API & security verification script (unauthenticated 401 checks, cross-tenant isolation negative test, state-machine direct-jump rejection, A2A replay rejection, audit hash-chain verification, full mutual-consent E2E lifecycle).
- [ ] Run `compile_applet` + `restart_dev_server`.
- [ ] Run Round 1 `playwright-cli` browser verification (1440x900 desktop first, then 390x844 mobile) covering Public site, Sandbox entry, Mutual Consent Reveal, Intentions, Discovery, Network Graph, Agent/A2A, Privacy Ledger, Org Admin, and Dark Mode; inspect screenshots, console logs, and network requests.
- [ ] Critique top 3–5 defects, apply targeted fixes, re-run unit tests, `compile_applet`, `lint_applet`, and Round 2 `playwright-cli` verification.
- [ ] Run dependency audit (`bun audit`) and final same-turn security scan.
- [ ] Close browser, mark all checklist items done, and deliver the factual Final Engineering Report covering §18.3.

---

## Acceptance Criteria Traceability (§18.2 — 20 Tests)

1. Register & build profile -> Firebase Google Sign-In + `/auth/complete-profile` + `/app/profile` (5-tier visibility).
2. Create multiple relationship objectives -> `/app/intentions/new` + `/api/v1/intents`.
3. Configure agent & permissions -> `/app/agent/permissions` (levels 0–3, MCP tool gates).
4. Discover candidates using authorized data -> `/app/discover` + `/api/v1/discovery/run`.
5. Evaluate with explainable match evidence -> `/app/matches/:id` (multi-signal + provenance).
6. Independent test agent via A2A -> `/api/v1/a2a/discover` -> `/api/a2a/remote-test-agent`.
7. Create anonymized introduction proposal -> `POST /api/v1/introductions` (blind projection).
8. Both sides approve/reject independently -> `POST /api/v1/introductions/:id/approve` & `/decline`.
9. Optional intermediary approval -> `awaiting_connector_approval` stage & connector role approval.
10. Controlled mutual identity reveal -> transactional server-side reveal only when all required participants approved the same version.
11. Open introduction room -> `/app/introductions/:id` room view + `introduction_rooms` row.
12. Coordinate introduction -> messages, scheduling options, separate contact-sharing toggle, feedback.
13. Revoke consent before disclosure -> `POST /api/v1/introductions/:id/withdraw` + `consent_revocations`.
14. Prevent consent replay -> version lock + terminal/used approval checks + A2A nonce store.
15. Enterprise create & manage teams -> `/org/teams`, `/org/members`.
16. Organizational data isolation -> server-side tenant resolution + negative cross-tenant test.
17. Admin configure integrations & policies -> `/org/integrations`, `/org/policies`.
18. Audit record for every sensitive operation -> SHA-256 hash-chained `audit_events`.
19. Inspect, export & manage permitted data -> `/app/privacy` + `/api/v1/privacy/export`.
20. Production deployment monitored & recovered -> `/api/health`, `/platform/health`, `docs/OPERATIONS_RUNBOOK.md`.
