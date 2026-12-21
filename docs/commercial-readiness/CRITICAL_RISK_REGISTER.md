# CRITICAL_RISK_REGISTER.md — Tessera commercial readiness (P0/P1)

Severity: P0 must block launch; P1 must block general commercial release. Evidence cited file:line @ b19b2ca.
Status: OPEN = identified, remediation planned in Phase 1/2 of IMPLEMENTATION_BACKLOG.md.

## P0

### RISK-P0-01 Account deletion requested but never executed (privacy erasure failure)
- Area: Privacy/data deletion.
- Evidence: src/server/routes/agents.ts:744-778 `POST /privacy/account/deletion-request` sets users.status='pending_deletion', revokes consents, disables suppressions, audits `privacy.account_deletion_requested` — and returns. Repo-wide grep finds no deletion-execution sweeper, cron, or hard-delete/anonymize cascade (only demo seed deletes). Compliance workbench `dsar_delete` (enterprise.ts compliance/requests requestType enum) likewise only inserts a `complianceRequests` row.
- Impact: A customer who requests erasure has data retained indefinitely after grace. GDPR Art.17 / Uganda DPPA erasure failure; enterprise DSAR SLA breach; trust failure in the core privacy promise ("Privacy is not a settings toggle. It is the data model.").
- Remediation: grace-period sweeper (scheduled, idempotent) executing per-tenant deletion workflow: revoke credentials, disconnect integrations, export/retain per policy, anonymize-or-delete cascades, audit completion, notify. Backup retention conflict documented with expiry.
- Acceptance: seeded pending_deletion user older than grace is erased/anonymized end-to-end in staging test; audit event `privacy.account_deleted`; no residual rows in member-visible tables.

### RISK-P0-02 DSAR/compliance requests carry no workflow (access/delete requests unanswered)
- Area: Privacy operations.
- Evidence: enterprise.ts `router.post('/compliance/requests', ...)` inserts complianceRequests row (requestType dpa|security_pack|dsar_export|dsar_delete) and returns 201 — no email to requester, no ops notification, no SLA timer. Public /api/public/compliance-request counterpart emails wired (server.ts) but authenticated org_admin flow silent.
- Impact: Data-subject access/delete requests can sit unanswered indefinitely; statutory response deadlines missed; no evidence trail for DSAR SLA.
- Remediation: wire confirmation to requester + secure ops notification; status workflow received->in_review->completed with SLA; audit events; customer-visible request status.
- Acceptance: POST /api/v1/compliance/requests (org_admin) sends confirmation email, creates audit event, exposes status; test asserts.

### RISK-P0-03 Production signing/secret hygiene: static long-lived secrets in .env.render + throwaway MFA key
- Area: Secret management.
- Evidence: .env.render (gitignored but on disk, pushed via scripts/push-env-to-render.sh) carries static JWT_SECRET/SESSION_SECRET/HMAC_SECRET hex values, live Paystack keys, WORKOS_API_KEY, FIREBASE_PRIVATE_KEY, provider OAuth client secrets. MFA_SECRET_ENCRYPTION_KEY=tessera-mfa-staging-throwaway-9f3a (staging throwaway label) in .env; .env.render lacks WEBAUTHN_* (passkeys default localhost in prod) and MFA_SECRET_ENCRYPTION_KEY handling unverified in prod env.
- Impact: leaked session-signing key = forgeable sessions for all users (P0 if leak); MFA TOTP secrets encrypted with throwaway key = decryptable/weak; passkey RP misbinding breaks MFA in production.
- Remediation: rotate SESSION_SECRET/JWT_SECRET/HMAC_SECRET with coordinated invalidation notice; vault/secret-manager seams (env validation fail-safe); WEBAUTHN_RP_ID=tessera.aiazimara.com + ORIGIN https://tessera.aiazimara.com in production env; MFA encryption key from vault per environment; remove secrets from dev machine copies where feasible; document rotation runbook.
- Acceptance: production env re-read shows rotated keys; passkey registration round-trip against production origin in staging; `npm start` with missing security env fails safely (no insecure fallback).
- Note: rotation of live production secrets requires owner approval + rollback plan per execution rule 15 — seam + runbook delivered here; execution flagged as owner action.

### RISK-P0-04 No backup/restore evidence and no DR drill (recovery unverified)
- Area: Reliability/DR.
- Evidence: repo contains no backup policy doc, no restore-test script, render.yaml starter plan web service; production DB is Cloud SQL per live /api/public/status ("PostgreSQL (Cloud SQL)") whose backup config is outside repo — unverifiable from repository; no RPO/RTO defined anywhere.
- Impact: cannot promise or support recovery; Gate A requires backup and recovery tested.
- Remediation: document provider backup config + retention; write restore-test procedure; run restore drill in staging; capture evidence in docs/commercial-readiness/evidence.
- Acceptance: restore drill output saved; RPO/RTO recorded; rollback/forward-recovery procedure for deploy failures exists.

## P1

### RISK-P1-01 Silent failure swallows (audit/webhook/notification inserts `.catch(() => {})`)
- Evidence: billing.ts:113 webhookEvents rejected-signature insert; billing.ts:143 currency-mismatch insert; enterprise.ts:1591 failed-import audit; workosSso.ts:269 security event on SSO failure; a2aGateway.ts:84 nonce prune delete; paystack.ts:346 subscription notification insert — all `.catch(() => {})`.
- Impact: security-relevant audit events and billing webhook dispositions can vanish silently; ops blind; audit-completeness dashboard would under-report.
- Remediation: replace with failure logging (no body/PII) + metric counter; keep non-blocking.
- Acceptance: grep zero `catch(() => {})` outside intentional demo paths; test injects insert failure -> logged, response unaffected.

### RISK-P1-02 MFA/passkey challenge stores single-process in-memory (multi-instance breakage)
- Evidence: AUDIT_COMMERCIAL_READINESS §4.3; mfaChallenge.ts in-memory map; passkeys CHALLENGE_ store in-memory.
- Impact: second instance or restart drops challenges; MFA logins fail under scale; no Redis wiring in prod despite local Redis available (AUDIT_INFRA).
- Remediation: Redis-backed challenge store with TTL (REDIS_URL seam; local Redis present 127.0.0.1:6379) or DB-backed; fall back fail-safe.
- Acceptance: two-process test shares challenge; restart preserves until TTL.

### RISK-P1-03 Background expiry sweep missing (awaiting approvals never expire server-side)
- Evidence: AUDIT_EDGE known gap 1; lazy read-only resolution only; `sweepExpiredProposals` absent.
- Impact: proposals past expiry remain `awaiting` in listings; consent expiry not enforced proactively; audit trails inaccurate.
- Remediation: scheduled idempotent sweeper transitioning expired proposals server-side with audit events; rate-safe.
- Acceptance: seeded expired proposal transitions to expired within sweep interval in staging; no partial states.

### RISK-P1-04 Tenant suspend/pending-deletion gate not wired to every route
- Evidence: AUDIT_EDGE known gap 3 (gate prevention-tested, wiring follow-up PR pending); tenantGate exists in edgeFallbacks.ts.
- Impact: suspended/offboarding tenants may still write via unwired routes (tenant lock bypass).
- Remediation: wire tenantGate to every /api/v1 write route systematically (middleware-level default where possible).
- Acceptance: automated route-coverage test enumerates routes; locked-tenant write probes 423 on all listed routes.

### RISK-P1-05 Referral attribution analytics gap (signups never counted; owner never notified)
- Evidence: server.ts /api/public/referral/:code increments clicks only; signups column seed-static (schema.ts referral_links.signups); workspace.ts:641 UI reads l.signups; ownerUserId notify absent; sign-in page refCode validated by calling click tracker (inflates clicks per page view).
- Impact: marketing ROI blind; referral program commercially inert; click counts misleading (every sign-in page view counts a click).
- Remediation: attribute signups server-side at registration completion to the referral code param; notify owner on signup (opt-out per preferences); count click once per session/cookie instead of per pageview.
- Acceptance: test: signup with refCode increments signups once; owner notification queued; repeated page views do not inflate clicks.

### RISK-P1-06 Passkey management UI missing; WEBAUTHN prod env absent
- Evidence: AUDIT_COMMERCIAL_READINESS §4.5; passkeys.ts defaults localhost; .env.render lacks WEBAUTHN_*.
- Impact: passkeys unusable/misbound in production; MFA completeness gap for enterprise SSO narratives.
- Remediation: browser registration/login/revoke UI in Settings; production env RP_ID/ORIGIN; tests server-level exist.
- Acceptance: browser round-trip registration+login+revoke in staging against prod origin.

### RISK-P1-07 CSP and clickjacking headers absent
- Evidence: securityHeaders (src/server/middleware/rateLimit.ts:10) sets nosniff/referrer/permissions-policy/HSTS-prod only; no CSP; X-Frame-Options intentionally omitted for AI Studio iframe embeds.
- Impact: XSS impact amplification (sessionStorage bearer theft); clickjacking on embeddable routes.
- Remediation: CSP nonce/hash policy for SPA; frame-ancestors allowlist for embed routes only; COOP/CORP defaults.
- Acceptance: security headers test asserts CSP present on HTML routes; iframe embed route still works via allowlist.

### RISK-P1-08 npm audit non-blocking in CI (`|| true`)
- Evidence: .github/workflows/ci.yml security-scan job `npm audit --audit-level=moderate || true`.
- Impact: vulnerable dependencies ship; no vulnerability remediation deadline process (directive 5.4).
- Remediation: block on critical/high with triage override file; dependency update procedure; SCA/SBOM job (evidence/engineering/sbom.cdx.json exists from prior pass).
- Acceptance: CI fails on new high/critical audit finding; override documented.

### RISK-P1-09 Support attachments/object storage missing; support PAM unverified
- Evidence: no upload/storage code (grep bucket/s3/gcs empty); directive 13 requires attachments with controls + purpose-bound privileged access for support staff.
- Impact: support cannot receive attachments; staff access to customer data unrestricted-by-design risk.
- Remediation: attachment seam (signed upload to object storage with virus scanning seam) or documented limitation; support console role-scoped views with audit.
- Acceptance: attach flow or explicit documented limitation with owner; support console access logged per case.

### RISK-P1-10 Enterprise onboarding 17-step workflow not implemented as UI
- Evidence: directive 10.2 checklist steps; individual onboarding wizard exists (src/pages/auth/OnboardingPage.tsx STEPS Profile/First intention/Agent autonomy/Integrations/Confirm); enterprise 17-step guided checklist + readiness dashboard not found.
- Remediation: readiness checklist dashboard + guided flow per Gate B requirements (Customer administration exists per 10.3 partially).
- Acceptance: org_admin can walk 17-step checklist with statuses.
