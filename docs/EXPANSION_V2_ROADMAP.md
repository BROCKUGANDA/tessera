# Tessera v2 Expansion Roadmap — 80-Feature Plan & Paystack Billing

This document records the structured implementation plan and to-do ledger for the Tessera v2 platform expansion, delivering Paystack billing with custom checkout, complete authentication and invitation flows, real data import/export, enterprise SSO/SCIM/compliance administration, developer tooling, and workflow hubs.

> **Honesty & Credential Boundary:** Live external OAuth connectors (Google Workspace, Microsoft 365, HubSpot, Salesforce, Slack), live Paystack card/bank charging, and live enterprise IdP federation (SAML/OIDC) require customer-supplied secrets configured strictly in server environment variables (never entered in the browser UI). No third-party compliance certification is claimed; the Compliance Workbench tracks self-assessment readiness.

---

## Module A — Paystack Billing & Custom Checkout (14 Features)
- [x] A1. Server-side Paystack `transaction/initialize` integration using `PAYSTACK_SECRET_KEY`.
- [x] A2. Server-side Paystack `transaction/verify/:reference` integration with idempotent invoice creation and subscription activation.
- [x] A3. Raw-body Paystack webhook receiver (`/api/webhooks/paystack`) verified with HMAC-SHA512 (`timingSafeEqual`).
- [x] A4. Custom full-page Private Salon Checkout Studio (`/org/checkout`) with plan, cycle, currency, seat, add-on, and summary rail.
- [x] A5. Multi-currency pricing (`NGN`, `USD`, `GHS`, `KES`, `ZAR` direct; `GBP`, `EUR` indicative settled in USD) with server-authoritative minor-unit conversion.
- [x] A6. Monthly vs. Annual billing toggle (20% annual savings calculation).
- [x] A7. Dynamic extra-seat stepper above base plan seats.
- [x] A8. Modular add-ons (Dedicated A2A Relay Pack, 7-Year Audit Archive, Priority Concierge Onboarding).
- [x] A9. Server-validated promo / coupon code engine (`TESSERA20`, `AZIMARA15`, `FOUNDER10`, `ANNUAL25`) with redemption tracking.
- [x] A10. Proration & upgrade credit preview against the active subscription.
- [x] A11. Paystack payment channel selector (Card, Bank Transfer, USSD, Mobile Money, Direct Bank).
- [x] A12. Persisted organization billing profile (legal entity name, billing email, address, country, VAT/TIN tax ID).
- [x] A13. Isolated sandbox payment completion flow for demo sessions (strictly blocked from faking live tenant billing).
- [x] A14. Transaction history ledger, saved masked card authorization summary, subscription cancel/resume with reason, and printable invoice receipt view.

## Module B — Authentication, Invitations & Account Flows (10 Features)
- [x] B1. Firebase Email & Password sign-in on `/auth/sign-in` with visibility toggle.
- [x] B2. Firebase Email & Password sign-up on `/auth/sign-up` with full name, confirmation, and terms check.
- [x] B3. Live password strength meter and requirement checklist.
- [x] B4. Firebase password reset flow on `/auth/recover` (`sendPasswordResetEmail`) with resend cooldown.
- [x] B5. Email verification status page and resend button on `/auth/verify`.
- [x] B6. In-app password reset/account security and active session revocation controls in `/app/settings`.
- [x] B7. Graceful error guidance if Email/Password provider is disabled in Firebase Console.
- [x] B8. Workspace invitation creation by email and role (SHA-256 hashed single-use token).
- [x] B9. Public invitation preview (`/auth/invitation?token=...`) and authenticated acceptance flow.
- [x] B10. Invitation revocation, member role updates, and member status toggle in `/org/members`.

## Module C — Real Connector Workflows, Imports & Exports (9 Features)
- [x] C1. CSV contact import wizard (file upload or paste, dry-run preview, duplicate skip, visibility scope selector).
- [x] C2. vCard (`.vcf`) contact import parser (`FN`, `TITLE`, `ORG`, `EMAIL`).
- [x] C3. CSV contact & sample template export with spreadsheet formula-injection neutralization.
- [x] C4. Audit ledger CSV & JSON export preserving hash-chain columns.
- [x] C5. Provider OAuth environment-readiness inspector (boolean status only, never exposes secrets).
- [x] C6. Env-backed OAuth 2.0 state authorization URL generator with honest setup instructions when unconfigured.
- [x] C7. Per-provider scope granularity toggles persisted to PostgreSQL.
- [x] C8. Local adapter manual verification sync & last-synced timestamp tracking.
- [x] C9. Inbound webhook event inspector (Paystack and external providers) with signature verification status in `/org/developers`.

## Module D — Enterprise SAML 2.0 / OIDC SSO, Domain Verification & SCIM 2.0 (7 Features)
- [x] D1. DNS TXT domain verification token generator and verification flow.
- [x] D2. SAML 2.0 configuration workbench + downloadable SP Metadata XML.
- [x] D3. OIDC SSO configuration workbench (public metadata only; client secret stays in `OIDC_CLIENT_SECRET`).
- [x] D4. SSO enforcement, JIT provisioning, and admin break-glass policy toggles.
- [x] D5. SCIM 2.0 bearer token creation (copy-once, SHA-256 hashed) and revocation.
- [x] D6. Working tenant-isolated `/api/scim/v2/Users` endpoint (`GET`, `POST`, `PATCH`).
- [x] D7. SCIM sync log viewer recording method, path, status, and summary.

## Module E — Compliance, Governance & Trust Center Workbench (7 Features)
- [x] E1. 18-control self-assessment readiness matrix mapped across SOC 2, ISO 27001, GDPR, and NDPR (no false certification claims).
- [x] E2. Framework readiness progress breakdown.
- [x] E3. Transparent subprocessor registry table.
- [x] E4. Persisted DPA & Security Pack request flow (public `/trust` and `/org/compliance`).
- [x] E5. Dynamic Security Questionnaire export (JSON & CSV).
- [x] E6. Data Subject Rights (DSAR) export/erasure request submission and admin status queue.
- [x] E7. Organization-wide suppression rule manager (domain, company, or identifier).

## Module F — Developer Platform: API Keys & Outbound Webhooks (6 Features)
- [x] F1. Scoped workspace API key generator (copy-once, SHA-256 hashed, prefix display, expiration, revocation).
- [x] F2. Read-only `X-API-Key` authentication support for `GET`/`HEAD` routes (tenant-isolated, member scope only).
- [x] F3. Outbound webhook endpoint CRUD (strict HTTPS-only URL validation blocking private/loopback ranges).
- [x] F4. Per-endpoint HMAC-SHA256 signing secret shown once on create and rotatable.
- [x] F5. Signed webhook dispatcher and test ping (sandbox records safe local simulated deliveries).
- [x] F6. Webhook delivery log inspector recording HTTP status, latency, and response preview.

## Module G — Global Productivity, Command Palette & Collaboration (10 Features)
- [x] G1. Global Command Palette (`Ctrl+K` / `Cmd+K`) with instant route navigation and live search.
- [x] G2. Tenant- and visibility-scoped live global search endpoint (`/api/v1/search`).
- [x] G3. Introduction & outreach templates library (`/app/templates`) with favorites, duplication, copy, and merge tags.
- [x] G4. Meetings & scheduling hub (`/app/meetings`) with status transitions and delete.
- [x] G5. Real `.ics` iCalendar file export for any scheduled meeting.
- [x] G6. Follow-up tasks & reminders (`/app/tasks`) with priority, due dates, overdue alerts, and completion.
- [x] G7. Relationship health & decay scoring highlighting warm/steady/cooling/dormant relationships.
- [x] G8. Private relationship interaction notes / touchpoint log (owner-only visibility).
- [x] G9. Notification Center upgrades: mark all read, all/unread filter, delete, and `actionUrl` deep-link routing.
- [x] G10. Saved views / bookmarks for reusable task filter presets.

## Module H — Network, Salons, Referrals & AI Concierge (10 Features)
- [x] H1. Curated Salons & Events directory (`/app/events`) with creation and RSVP management.
- [x] H2. Event blind-matching opt-in and one-click event-specific standing intention creation.
- [x] H3. Warm endorsements & vouching (`/app/referrals`) with deletion.
- [x] H4. Personal referral links with copyable URL, click/signup tracking, and `?ref=` capture.
- [x] H5. Internal connector reputation & warm-path summary metrics.
- [x] H6. Gemini AI Correspondence Draft Writer (`/api/v1/ai/draft-message`) with 1-click save as template.
- [x] H7. Gemini AI Meeting Prep Dossier generator (`/api/v1/ai/meeting-prep`).
- [x] H8. Gemini AI Follow-Up Message drafting supported via `/api/v1/ai/draft-message` (`kind: follow_up`).
- [x] H9. Opportunity board/list view toggle with estimated value tracking (stage Kanban columns with drag-and-drop and accessible stage selectors, sortable list table, pipeline value KPIs, follow-up dates, and delete).
- [x] H10. Keyboard shortcuts help dialog (`?`) and rapid `G`-chord navigation (`G H`, `G I`, `G D`, `G M`, `G N`, `G B`, `G T`, `G C`, `G K`, `G E`, `G R`, `G P`).

## Module I — Public Site, Status & Platform Ops (7 Features)
- [x] I1. Interactive public `/pricing` page with currency switcher, annual toggle, and direct Paystack checkout links.
- [x] I2. Public `/trust` page upgrade with readiness snapshot, subprocessor table, and DPA/security-pack request form.
- [x] I3. Live `/status` system status page backed by `/api/public/status`.
- [x] I4. Public `/changelog` release history page linked from footer.
- [x] I5. Audit ledger search, outcome filtering, and CSV/JSON export.
- [x] I6. Cross-tenant Platform Ops contact/demo & compliance request status queue (`/platform/requests` with type/status/search filters, inline review notes, validated status transitions, audit logging, and strict sandbox isolation).
- [x] I7. Organization readiness checklist on `/org/overview` (Domain, Billing, Audit, Team, SSO).
