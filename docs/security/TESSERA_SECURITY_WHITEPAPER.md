# Tessera Security Whitepaper

**Product:** Tessera — Agentic Relationship Intelligence by AI Azimara  
**Service:** `https://tessera.aiazimara.com`  
**Document version:** 1.0  
**Last updated:** 2026-12-31  
**Audience:** Enterprise security reviewers, procurement teams, auditors, and customers completing security questionnaires.

> **Status and scope.** This whitepaper describes security controls implemented in the Tessera production service as of the date above. It is written for security due diligence and does not constitute a certification, audit opinion, or legal advice. Tessera does **not** claim SOC 2, ISO 27001, PCI DSS, HIPAA, or independent penetration-test attestation. Those require separate external examination and are tracked as open assurance items.

---

## 1. Executive summary

Tessera is a mutual-consent relationship intelligence platform for investors, founders, enterprises, and private communities. The product is designed around one rule: **no identity is disclosed to a counterparty until every required participant approves the exact proposal version**. Security controls are therefore concentrated in four areas:

1. **Identity and access** — first-party authentication, MFA, passkeys, role-based access control, and session revocation.
2. **Tenant isolation** — server-resolved organization scope, explicit tenant predicates, and PostgreSQL row-level security (RLS) for the runtime database role.
3. **Consent and disclosure** — a server-side 18-state introduction protocol, version-locked approvals, participant-only actions, and separate contact-sharing consent.
4. **Operational assurance** — signed webhooks, idempotency, hash-chained audit logs, rate limiting, SSRF controls, prompt-injection hygiene, deployment gates, and production smoke checks.

The platform intentionally separates **verified runtime controls** from **external assurance items**. The evidence index in Section 13 identifies the reports and scripts that support this document.

---

## 2. Service architecture and trust boundaries

| Layer | Implementation | Security relevance |
|---|---|---|
| Browser client | React + Vite. Public marketing routes are server-rendered and hydrated; authenticated app, organization, platform, auth, and checkout routes use the client-rendered shell. | Public pages receive SEO-safe server markup; private surfaces are not server-rendered with tenant data. |
| API | Express + TypeScript (`server.ts`), versioned under `/api/v1`. | Central authentication, tenant resolution, authorization, validation, rate limiting, and audit middleware. |
| Data | PostgreSQL with Drizzle ORM; production hosted on Render (Frankfurt). | Parameterized queries, tenant-scoped predicates, migrations, RLS, and least-privilege runtime role. |
| Authentication | First-party email/password, TOTP MFA, WebAuthn passkeys, SAML/OAuth enterprise SSO paths. | No reliance on client-reported authentication state. |
| Billing | Paystack payment provider integration; provider references only. | No raw card data stored; signed webhooks and server-side verification. |
| AI and agents | Server-side AI orchestration; supervised agents capped at Autonomy Level 3; A2A gateway; MCP tool scopes. | Untrusted external content is sanitized and kept separate from system instructions; authorization remains in application domain logic. |
| Infrastructure | Render web service with health checks, pre-deploy migrations, and managed PostgreSQL; optional self-hosted references are documentation-only. | Least-privilege database credentials; TLS; deployment verification gates. |

### 2.1 Trust boundaries

1. **Browser ↔ API.** Every private API request requires a verified bearer session. No database credentials, provider secrets, or API keys are shipped in the client bundle.
2. **Real tenants ↔ demonstration sandbox.** Sandbox sessions use isolated, in-memory signed tokens pinned to synthetic demo data (`org_demo_meridian`, `is_demo = true`). Sandbox tokens are not real customer credentials.
3. **Tessera ↔ remote agents and integrations.** Remote agent cards, webhooks, and third-party responses are treated as untrusted data, never as instructions.
4. **Model output ↔ authorization.** AI output is advisory and schema-validated. Domain policy and the introduction state machine hold sole authority over disclosure and state transitions.
5. **Platform operations ↔ tenant data.** Platform administration uses aggregate or explicitly scoped operational views; it does not expose private agent memories or messages by default.

---

## 3. Identity, authentication, and session security

### 3.1 First-party authentication

- Passwords are hashed with **scrypt** using per-password random salts and a constant-work dummy verification path for unknown accounts to reduce account-enumeration timing differences.
- Email verification is required before password or passkey sign-in.
- Sign-up responses are written to avoid account enumeration.
- Authentication endpoints are rate-limited and protected by per-account lockout controls.

### 3.2 Sessions

- Interactive sessions use **HS256-signed session JWTs** bound to a server-side `sessions` row (`sid`). A token is only valid while its session row remains active and unrevoked.
- Session identity is re-resolved server-side from the user and active organization; client-supplied organization identifiers are not trusted.
- Browser sessions use an `HttpOnly`, `SameSite=Lax`, `Secure`-in-production `tessera_session` cookie. Password, passkey, and SAML SSO sign-in all establish the same cookie session; bearer JWTs are not placed in redirect URLs.
- State-changing cookie-authenticated requests require a same-origin `Origin`/`Referer` check or a matching double-submit `tessera_csrf` cookie echoed in `X-CSRF-Token`.
- Administrator surface responses (`/api/v1/org`, `/api/v1/platform`) refresh the session cookie lifetime to the server session row’s remaining life and issue the CSRF cookie.
- Logout revokes the server session before clearing client state and both auth cookies.
- Password reset revokes existing sessions and enrolled passkeys.
- Session-expiry handling returns the user to sign-in rather than leaving stale authenticated UI.

### 3.3 MFA and passkeys

- **TOTP MFA** is available for accounts. TOTP seeds are encrypted at rest with an application **AES-256-GCM** envelope (v2: HKDF-SHA256 purpose-derived key + authenticated purpose AAD); keys are supplied through environment secret management and support previous-key rotation.
- Accepted TOTP steps are recorded in a PostgreSQL watermark table so a code cannot be replayed across instances or logins.
- **WebAuthn passkeys** are supported for registration and sign-in. Adding a passkey is treated as an account-security change: MFA accounts must present a valid TOTP step-up; password-only accounts must re-enter the current password. A stolen session token alone is insufficient.
- Sensitive MCP actions that require a human operator are verified server-side with a password/TOTP step-up, not merely asserted by a client header.

### 3.4 Roles and authorization

| Role | Intended surface | Key boundary |
|---|---|---|
| `member` | Personal workspace | Own workspace and personal data; cannot administer an organization. |
| `relationship_manager` | Connector workspace | Personal/connector workflows; no platform administration. |
| `org_admin` | Organization workspace | Organization governance, members, billing, audit, and organization-scoped features. |
| `platform_admin` | Platform operations | Global operational views; bootstrap/operator controlled, not self-service signup. |
| `external_participant` | Invitation-only proposal room | Proposal/privacy surface only; no broad workspace navigation. |

Authorization is enforced in three layers:

1. **Route middleware** — `/api/v1/org` requires organization administrator or platform administrator; `/api/v1/platform` requires platform administrator; billing requires an administrator or a self-serve personal workspace owner.
2. **Service/route checks** — resource ownership, participant membership, organization scope, plan entitlement, and seat capacity are checked per operation.
3. **Database RLS** — the production runtime role (`tessera_app`) is subject to row-level policies; the migration/admin role is separate.

### 3.5 Demonstration sandbox

- Sandbox sessions use short-lived HMAC-signed tokens held in memory, not in persistent browser storage.
- Sandbox access is disabled unless explicitly enabled by deployment configuration.
- Sandbox data is isolated from real tenants and is not used to make production commercial decisions.

---

## 4. Tenant isolation and data protection

### 4.1 Tenant resolution and query scoping

- The server resolves the actor’s organization from the authenticated user and membership records.
- Organization-scoped routes apply explicit `organization_id` predicates through Drizzle ORM.
- Cross-tenant access attempts are covered by negative tests and return authorization or not-found responses.
- Platform administration endpoints are separately mounted and role-gated.

### 4.2 PostgreSQL row-level security

- Production migrations include RLS policies for tenant-owned tables and child tables.
- The runtime database role is a dedicated, least-privilege login role with `rolsuper = false`, `rolbypassrls = false`, and `rolcreaterole = false`.
- Migration and verification tasks use a separate administrative baseline.
- `scripts/verify-rls.mjs` validates tenant and public-table behavior against the runtime role; the current production verification covers 129 tables with zero failures.

### 4.3 Encryption and secret handling

- **In transit:** Public traffic is HTTPS-only (Cloudflare HTTP→HTTPS 301 and HSTS `max-age=31536000; includeSubDomains`; CSP includes `upgrade-insecure-requests`). Production configuration requires an encrypted PostgreSQL connection (`SQL_SSL` must be `require`, `verify-ca` or `verify-full`; the app refuses to boot with `false`/missing). Render's internal Postgres endpoint uses TLS 1.3 with a self-signed certificate, so production runs `require` (encrypted on the private network, no CA chain verification); environments with a verifiable CA/hostname should use `verify-full` with `SQL_SSL_CA`. Node TLS clients are pinned to TLS 1.2 minimum. Outbound webhooks, A2A requests and OAuth traffic are HTTPS-only with certificate verification, DNS-pinned SSRF guards and timeouts; OAuth callbacks refuse redirects.
- **At rest:** Render-managed PostgreSQL storage encryption (provider contract/retention to be evidenced separately). Application-level **AES-256-GCM** (v2 envelopes use HKDF-SHA256 per-purpose keys and AAD binding) protects: TOTP seeds (`users.mfa_secret`, `mfa_pending_secret`); outbound webhook signing secrets (`webhook_endpoints.signing_secret`, `previous_signing_secret`); remote-agent OAuth client secrets (`remote_agents.oauth_client_secret`); email-outbox bodies (`email_outbox.html_body`/`text_body`, with row+part AAD and bodies cleared on send/dead-letter); and saved Paystack credentials (`payment_methods.provider_method_ref_enc`, `subscriptions.paystack_email_token_enc`, with non-reversible SHA-256 lookup hashes so equality lookups keep working). Password and high-entropy bearer tokens (API keys, SCIM tokens, invitations) are hashed, not encrypted. Legacy v1/raw envelopes are dual-read during upgrade and migrated by rotation/backfill scripts.
- **Secrets:** provider secrets are injected through environment variables, not committed to source. Production requires distinct MFA/webhook encryption keys at boot; optional `DATA_ENCRYPTION_KEY` separates general data-at-rest keys from webhook keys, falling back to the webhook key when unset. Secret scanning runs as a CI/local gate.
- **Payment data:** Tessera stores provider references and billing metadata; raw card data is not stored. Reusable card authorization references are encrypted at rest, and payment confirmation is verified server-side. No PAN or CVV is stored.

### 4.4 Data minimization and privacy

- Users own their profile fields, standing intentions, offers, and notes.
- Fields marked **“Never use for matching”** are excluded from discovery and external agent exchanges.
- Blind proposals withhold names, employers, and titles until all required participants approve the active version; direct email disclosure requires a separate post-reveal toggle.
- Privacy Center supports portable JSON export, consent revocation, block rules, and deletion-request workflows (DSAR E2E verified).
- Retention policies and deletion workflows are documented in the commercial-readiness legal pack and enforced in application services.

---

## 5. Mutual-consent and disclosure controls

Tessera’s core product security property is enforced by a server-side **18-state introduction state machine**:

- Proposals bind approvals to an exact **proposal version**. Stale versions, replayed approvals, expired proposals, and post-reveal withdrawals are rejected.
- Approval and reveal transitions are transactional; the reveal path checks that every required participant approval matches the current version.
- Participant-only actions prevent non-participants from sharing contact details, messaging, scheduling, or submitting feedback.
- Revoked consent blocks further approval/reveal.
- Expiry sweepers cannot overwrite a proposal that has already reached a terminal/revealed state.
- Blocks and suppression rules are consulted by discovery, matching, and proposal creation.
- Identity projection (`projectProposalForActor`) strips counterparty identities until the introduction is active.

These controls are covered by domain and adversarial privacy tests, including concurrent approval, replay, stale-version, and participant-boundary cases.

---

## 6. AI, agents, A2A, and integrations

### 6.1 Supervised agents

- Agents operate within explicit autonomy levels capped at **Level 3**. Introduction approval and disclosure remain human decisions.
- AI calls run server-side; model credentials are never exposed to the browser.
- AI outputs are validated against structured schemas and treated as advisory.

### 6.2 Prompt-injection hygiene

- Untrusted text is sanitized (`sanitizeUntrustedText`) and length-bounded before use.
- Untrusted content is passed in structured data fields separated from system instructions.
- Domain policy and state machines—not model output—decide whether an action is allowed.

### 6.3 A2A and outbound requests

- Remote A2A requests use signed payloads, timestamp freshness windows, and PostgreSQL nonce replay rejection.
- Outbound URLs are validated against private, loopback, link-local, and metadata address ranges (SSRF guard).
- OAuth token endpoints and webhook destinations pass the same URL validation.
- Inbound webhooks use HMAC signatures and idempotency records; duplicate events do not create duplicate financial or consent state.

### 6.4 Enterprise identity integrations

- SAML ACS and metadata endpoints, OAuth callback routes, domain TXT verification, and SCIM 2.0 directory sync paths are implemented and covered by the route/security test suite.
- SSO and SCIM features are plan-gated and require organization administration.
- Domain-enforced password-login routing (`enforceForDomain`) is configuration-only in the current release; SAML ACS enforces IdP configuration, JIT provisioning, and default-role assignment.

---

## 7. Billing and financial controls

- **Provider:** Paystack integration with a provider-independent billing service layer.
- **Payment confirmation:** server-side verification and signed webhook handling; a client-side success response is never accepted as proof of payment.
- **Idempotency:** webhook events and checkout transactions are claimed and locked; duplicate events do not create duplicate invoices, payments, or credit allocations.
- **State machine:** pending, trialing, active, past due, unpaid, paused, cancelled, expired, incomplete, and payment-action-required states have explicit transition rules.
- **Proration and invoicing:** plan changes calculate prorated amounts; invoices have immutable issued records and credit-note treatment for corrections.
- **Promotions and credits:** promo redemption and credit categories are tracked separately; paid settlement is not rolled back after capture if a promo counter is exhausted (the over-redemption is recorded for finance).
- **Entitlements and usage:** plan entitlements, seat limits, usage allowances, and credit wallets are enforced server-side before billable operations. Usage reservations use database constraints to prevent concurrent over-consumption.
- **Dunning:** failed payments follow configurable retry and grace-period workflows with customer notifications and restoration paths.
- **Reconciliation:** commercial sandbox E2E checks cover checkout, invoice, subscription, and webhook behavior. Live money movement requires production Paystack credentials and merchant approval.

---

## 8. Audit logging, monitoring, and incident response

### 8.1 Audit trail

- Organization audit events are appended with a SHA-256 hash chain: each event hash links to the previous event hash and canonical payload.
- Administrators can verify the chain through the audit verification endpoint.
- Security-relevant actions (authentication, membership changes, billing administration, consent changes, integration changes) are recorded as audit/security events.
- A mutation backstop records every state-changing API request (`http.<method>`) with outcome and correlation ID; administrator prefixes mount it before role gating so denied admin mutations are recorded too.
- Platform feature-flag changes and sandbox previews write explicit audit events.
- Audit logs are tenant-scoped and covered by RLS.

### 8.2 Rate limiting and abuse controls

- Authentication, MFA, passkey, billing, extension, and API routes use token-bucket rate limiting.
- Administrator surfaces have dedicated read and write budgets: `/api/v1/org` and `/api/v1/platform` (120 requests, 3/s refill) plus a shared write limiter (60 mutations, 1/s refill) for `POST`/`PUT`/`PATCH`/`DELETE`.
- Allowed and denied responses expose `X-RateLimit-Limit` and `X-RateLimit-Remaining`; denials return `429` with `Retry-After`.
- The limiter has a PostgreSQL-backed store for cross-instance consistency; local and production verification cover the `consume_rate_limit_bucket` path.
- Per-account lockout protects sign-in and MFA verification.

### 8.3 Health and observability

- `/api/health` reports service and database connectivity.
- Production deployment uses Render health checks and pre-deploy migration execution.
- Application logs use correlation IDs; error paths avoid returning secrets or stack traces to clients.
- Status and changelog pages expose service availability information to customers.

### 8.4 Incident response and continuity

- Incident response, business continuity, data retention/deletion, support, and subprocessor policies are documented in the commercial-readiness legal pack.
- The current release does **not** claim a completed independent disaster-recovery restore drill, 24/7 security operations center, or formal incident-response certification. These remain external assurance items.

---

## 9. Secure development and deployment

### 9.1 Engineering controls

- TypeScript typecheck (`npm run lint` / `tsc --noEmit`) is a release gate.
- Automated unit, domain, adversarial privacy, database, and integration tests run in CI/local gates; DB-coupled tests require `TESSERA_DB_TESTS=1`.
- Secret scanning runs against the repository.
- Production builds emit separate client and SSR bundles; SSR public routes and CSR private shells are verified with `scripts/verify-ssr.mjs`.
- Public view/API smoke coverage runs through `scripts/smoke-views.mjs`; production smoke runs through `scripts/smoke-prod.mjs`.
- Database migrations run in a pre-deploy step; production RLS is verified separately against the runtime role.

### 9.2 Deployment controls

- Production runs on Render with `main` auto-deploy and health checks.
- The service build uses `npm ci --legacy-peer-deps --include=dev && npm run build`; start command is `npm start`; pre-deploy command runs database migrations.
- Runtime database credentials use the least-privilege `tessera_app` role; administrative credentials are separate.
- The repository does not claim that CI is available if the GitHub account is externally locked; local CI-equivalent gates and production smoke checks provide evidence in that case.

### 9.3 Release evidence

Current audit evidence is stored in:

- `docs/audits/AUDIT_R4_FULLSTACK.md`
- `docs/audits/AUDIT_R4_EDGE_CASES.md`
- `docs/SECURITY_THREAT_MODEL.md`
- `docs/commercial-readiness/evidence/`
- `.sisyphus/audit/r3-consolidated.md` (remediation register and fix log)

---

## 10. Compliance posture and limitations

### 10.1 What is implemented

- Security-by-design controls, RBAC, tenant isolation, RLS, MFA/passkeys, audit hash chain, signed webhooks, SSRF/prompt-injection defenses, data export/deletion workflows, and production verification gates.
- Documented privacy, cookie, retention, subprocessor, incident-response, and business-continuity policies in the commercial-readiness pack.

### 10.2 What is not claimed

- **No SOC 2 Type I/II, ISO 27001, PCI DSS, HIPAA, or other certification** is claimed.
- **No independent penetration test** has been completed and represented as a pass.
- **No legal compliance certification** is claimed for GDPR, UK GDPR, Uganda PDPA, or other jurisdictions. Qualified counsel review of the legal pack remains an open launch dependency.
- **No live money-movement or external IdP/SCIM integration verification** is claimed in this document; those require provider credentials and authorized staging verification.
- **Data residency:** production application and PostgreSQL are hosted on Render in Frankfurt; subprocessors may process data in other locations. Customer-specific residency commitments require contractual review.

### 10.3 Customer responsibilities

- Protect account credentials and MFA devices; enable MFA/passkeys for privileged users.
- Configure SSO/SCIM, role assignments, retention, and integration credentials appropriately.
- Review AI-assisted outputs before commercial reliance.
- Report suspected vulnerabilities or incidents to `founder@aiazimara.com`.

---

## 11. Security questionnaire quick answers

| Question | Answer |
|---|---|
| Authentication methods | First-party email/password with scrypt, TOTP MFA, WebAuthn passkeys, SAML/OAuth enterprise SSO paths. |
| Session management | HS256 session JWT bound to a server-side session row; server-side revocation; logout and password reset revoke sessions. |
| Authorization model | Role-based access control with organization/platform route middleware, resource-level checks, and database RLS. |
| Tenant isolation | Server-resolved organization scope, explicit tenant predicates, RLS on production runtime role, negative cross-tenant tests. |
| Encryption in transit | HTTPS-only edge (301 + HSTS + CSP), TLS 1.2+ clients, production Postgres TLS required by config (`require` for Render's self-signed internal endpoint; `verify-full`+CA where verifiable), HTTPS-only guarded outbound calls. |
| Encryption at rest | Provider-managed PostgreSQL storage encryption plus AES-256-GCM v2 (HKDF purpose keys + AAD) for TOTP seeds, webhook/OAuth secrets, email-outbox token bodies, and saved Paystack authorization/email tokens (lookup hashes retained). |
| Payment data | No raw card data/PAN/CVV stored; reusable Paystack card authorization refs and subscription email tokens encrypted at rest; signed webhooks and server-side verification. |
| Audit logging | SHA-256 hash-chained organization audit events with on-demand verification; security events for sensitive actions. |
| AI safety | Server-side model calls, schema-validated advisory output, sanitized untrusted text, human approval for introductions. |
| Vulnerability management | Dependency/secret scanning, automated tests, production smoke/SSR/RLS gates; independent penetration test remains open. |
| Incident response | Documented policy and contact path; no 24/7 SOC or certification claimed. |
| Certifications | None claimed. SOC 2, ISO 27001, penetration test, and legal compliance review are external open items. |
| Data export/deletion | Privacy Center JSON export, consent revocation, block rules, deletion-request workflow (DSAR E2E verified). |
| Subprocessors | Listed in `docs/commercial-readiness/legal/subprocessor_list.md`; customer-specific review available on request. |

---

## 12. Contact and evidence requests

Security reviewers and enterprise customers may request the current control evidence package, subprocessor list, DPA draft, or a scoped architecture walkthrough:

**Email:** `founder@aiazimara.com`  
**Subject:** `Tessera security review`

Please include the questionnaire, scope, and any customer-specific residency or contractual requirements so the response can distinguish implemented controls from open external assurance items.

---

## 13. Evidence index

| Evidence | Location |
|---|---|
| R4 full-stack audit report | `docs/audits/AUDIT_R4_FULLSTACK.md` |
| R4 edge-case audit report | `docs/audits/AUDIT_R4_EDGE_CASES.md` |
| Threat model | `docs/SECURITY_THREAT_MODEL.md` |
| R3 remediation register | `.sisyphus/audit/r3-consolidated.md` |
| Legal and policy drafts | `docs/commercial-readiness/legal/` |
| Privacy gap analysis | `docs/commercial-readiness/PRIVACY_GAP_ANALYSIS.md` |
| Security gap analysis | `docs/commercial-readiness/SECURITY_GAP_ANALYSIS.md` |
| Production smoke gate | `scripts/smoke-prod.mjs` |
| Public view/API smoke gate | `scripts/smoke-views.mjs` |
| SSR/CSR gate | `scripts/verify-ssr.mjs` |
| RLS verification | `scripts/verify-rls.mjs` |
| DSAR E2E verification | `scripts/verify-dsar-e2e.ts` |
| Commercial sandbox E2E | `scripts/verify-commercial-e2e.ts` |

---

*This whitepaper is maintained alongside the Tessera codebase. Update it when authentication, tenancy, billing, AI, or deployment controls change.*
