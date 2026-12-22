# Email Flows Audit — Tessera public contact / compliance / referral endpoints (+ pricing brief & demo)

Scope: every public inquiry endpoint that can produce an email notification, the pricing "request briefing / demo" flows, and the HTML-escape posture of `src/server/services/email.ts`.
Public endpoints audited: `POST /api/public/contact`, `POST /api/public/compliance-request`, `GET /api/public/referral/:code`, `GET /api/public/invitations/:token`, `GET /api/public/status` (server.ts).
Frontend forms audited: ContactPage (/contact, /request-demo), TrustPage compliance form, HomePage pricing snapshot, AudiencePage, LegalPage, AuthPages referral banner.
Fix applied where the audit found a missing email flow (compliance request). Everything else is report-only.

---

## 1. Endpoint-by-endpoint email notifications

### POST /api/public/contact — server.ts:173 (requestType demo | contact | enterprise, default demo)
Persisted to `contact_requests` (id `req_…`). Emails fire unconditionally for **every** requestType after a successful insert:
- Submitter received-confirmation: `sendContactConfirmationEmail(parsed.data.email, parsed.data.fullName)` — server.ts:192.
- Founder/ops notification: ``sendSupportCaseEmail('founder@aiazimara.com', `${requestType}: ${fullName} (${organizationName || 'n/a'})`, id)`` — server.ts:194.
Both fire-and-forget via `void import('./src/server/services/email.ts').then(...).catch(() => {})` (server.ts:191-195). **Verdict: exists, correct recipients, all types covered.**

### POST /api/public/compliance-request — server.ts:258 (requestType dpa | security_pack, default security_pack)
Persisted to `compliance_requests` (id `creq_…`, organizationId null, status received). Response promised "The AI Azimara security team will respond via email."
- **Before audit: zero emails.** Submitter never received a received-confirmation; ops/founder never notified. Gap (high).
- **Fix applied (server.ts:277-279):** after insert, fire-and-forget same pattern as contact —
  - `sendComplianceRequestConfirmationEmail(parsed.data.requesterEmail, parsed.data.requesterName, parsed.data.requestType)` — submitter received-confirmation (new template, email.ts:146-147).
  - ``sendSupportCaseEmail('founder@aiazimara.com', `${requestType}: ${companyName} (${requesterName})`, id)`` — founder/ops notification, mirrors contact flow subject shape.
- **Verdict: both emails now wired; submitter + ops covered for dpa and security_pack.**

### GET /api/public/referral/:code — server.ts:287 (click tracker)
Increments `referral_links.clicks`, returns `{valid, code, label}`. No submitter contact information is collected (no email field in request), so a submitter received-confirmation is not applicable. No ops email on click — correct by design (rate-limited 60/s; email-per-click would spam). Owner notification on click is **not wired** (report-only, low — see findings).

### GET /api/public/invitations/:token — server.ts:234 (public preview)
Read-only preview of a workspace invitation; no inquiry submitted, no email. Correct by design.

### GET /api/public/status — server.ts:208
Read-only health probe; no email. Correct by design.

---

## 2. Pricing brief / demo request flows (requestType demo)

- Pricing snapshot "Request briefing" — HomePage.tsx:603 → `/request-demo` → ContactPage mode demo (App.tsx:184) → `requestType: 'demo'` (ContactPage.tsx:27) → `POST /api/public/contact`.
- HomePage "Request a Demo" — HomePage.tsx:628 → same flow.
- AudiencePage "Schedule a tailored briefing" — SubPages.tsx:204 (`actionTo="/request-demo"`) → same flow.
- **Verdict: pricing brief requests are requestDemo type = contactRequest type `demo`, and server.ts:192/194 send submitter confirmation + founder email for it. Parent claim verified — exists.**
- PricingPage itself (SubPages.tsx:488) has no inquiry form; its CTAs go to Paystack checkout (`/checkout?plan=…`), outside email scope. Sandbox checkout demo path likewise.
- LegalPage "Contact governance team" — SubPages.tsx:731 → `/contact` → mode contact → `requestType: 'contact'` → emails at server.ts:192/194 cover it (unconditional).

Every public inquiry therefore writes: (a) email received-confirmation to the submitter, (b) founder/ops notification email. Contact demo/contact/enterprise: both ✓ (pre-existing). Compliance dpa/security_pack: both ✓ after fix. Referral GET: no inquiry/submitter exists.

---

## 3. Email template escape audit — src/server/services/email.ts

Mechanical scan of every template literal interpolation in email.ts. All user-influenced values go through `escHtml()` in bodies/subjects or `cleanHeader()` (subjects are additionally passed through `cleanHeader()` inside `send()`, email.ts:70, which strips CR/LF header injection).
- Raw interpolations found: `body` (shell() param — escaped by every caller), `RESEND_API_KEY` (env), and `sendInvitationEmail` shell title `` `Invitation to ${orgName}` `` email.ts:135 — raw orgName into shell's title argument, but shell() re-escapes the title at render (`escHtml(title)` in `<title>` and `<h1>`), and the subject already uses `escHtml(orgName)`. No XSS path; style inconsistency only (low).
- New `sendComplianceRequestConfirmationEmail` (email.ts:146-147) escapes `name`/`requestType` via `escHtml`; subject escaped then `cleanHeader` in send(). Verified by captured-payload smoke test: body rendered `Hello Audit <Tester> & Co` correctly escaped; no network (stubbed fetch, RESEND key cleared).
- Founder-notify subjects interpolate zod-enum `requestType` values (server-validated enum, no free text) plus `cleanHeader` in send() — safe.
- **Verdict: templates escape already — parent assumption verified true; no unescaped user data path found.**

---

## 4. Findings

Fixed:
- **server.ts:258 (before) — high — `POST /api/public/compliance-request` sent no email at all** although its success message promised email response; submitter received-confirmation and founder/ops notification were missing. Fixed server.ts:277-279 + new template email.ts:146-147.
- **server.ts:193 — low — stale comment "Notify founder of every inquiry (contact + demo)"** while the call covers demo/contact/enterprise unconditionally. Comment corrected to "(demo, contact, enterprise)".

Report-only (not fixed, out of scope):
- server.ts:192-194 / :277-279 — **med** — every email `.catch(() => {})` swallows send failures silently; a broken Resend key or template throw leaves ops with zero visibility (no log line, row still persisted). Runbook forbids logging email bodies; a failure-only log without body would close it.
- email.ts:130 `sendSupportCaseEmail` — **med** — customer-facing copy ("Your support case has been logged … View case /org/support") reused for founder/ops notifications from public endpoints; misleading for internal ops mail (exists per requirement, copy not adjusted).
- server.ts:277 — **low** — submitter confirmation prints enum verbatim (`security_pack`); TrustPage UI labels it "Security architecture pack" (SubPages.tsx:382). Cosmetic.
- server.ts:287 — **low** — referral click tracker never notifies the link owner (`referral_links.ownerUserId` exists); `signups` column is seeded but never incremented server-side (workspace.ts:641 reads it) — click/signup analytics gaps, not email.
- email.ts dead templates never wired anywhere: `sendInvitationEmail` (invitation create enterprise.ts:372 sends no email), `sendBillingReceiptEmail` (paystack `charge.success` sends no receipt email), `sendWelcomeEmail` (only the admin email-test endpoint extensions.ts:160). Adjacent, outside public-inquiry scope.
- Authenticated `POST /api/v1/compliance/requests` (enterprise.ts:860) also sends no emails — authenticated org_admin flow, outside public-inquiry scope.

---

## 5. Verification

- `npm test` → exit 0, **24 pass / 0 fail** (baseline before changes also 24 pass).
- `npm run lint` (`tsc --noEmit`) → exit 0, clean, before and after changes.
- Template smoke: `sendComplianceRequestConfirmationEmail` + `sendSupportCaseEmail` invoked with stubbed fetch; payload captured (to/subject/html) correct; escape verified; no network calls.
- Live smoke: temporary instance `PORT=3100 RESEND_API_KEY=` (emails no-op by design) accepted `POST /api/public/compliance-request` → HTTP 201 `{ok:true, id:"creq_…"}`; test row deleted afterwards; instance stopped. The pre-existing dev server on :3000 was left untouched.
