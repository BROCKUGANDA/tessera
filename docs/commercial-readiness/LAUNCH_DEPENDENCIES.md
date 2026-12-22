# Tessera — Launch Dependencies (External and Unverifiable in Repo)

Updated 2026-12-22. Items marked **VERIFIED** have production evidence linked; all others remain external or operational dependencies.

## Credentials and provider configuration

1. **Paystack live — PARTIAL.** Live key configured; public status confirms live; read-only API returned 10 transactions, all `abandoned`, 0 settled; `npm run finance:reconcile` → `reconciled:true` (0 settled/0 mismatches). **Still required:** one approved low-value live paid checkout, recurring plan/subscription creation, webhook delivery log, refund/cancellation test, settlement reconciliation/tax. Owner: Finance/Backend.
2. **WorkOS — PARTIAL.** API key configured and API reachable (HTTP 200); authorize endpoint returns live Google OAuth URL; invalid password sign-in returns 401; **0 users / 1 test org**. Still required: real owner/customer sign-up, email verification, password/magic/SSO login, reset, MFA/passkey, webhook delivery, SSO connection + SCIM IdP test. Owner: Auth/Platform.
3. **Firebase Admin fallback — NOT LIVE SMOKED.** Project/key presence known; token verification with a real Firebase user pending. Owner: Platform.
4. **Resend email — VERIFIED PROVIDER / live smoke.** Verified domains: `aiazimara.com`, `securevoiceai.me`, `svalley.tech`; `tessera.aiazimara.com` was not verified. `RESEND_FROM` corrected to `<contact@aiazimara.com>`; smoke email accepted HTTP 200 (ID `01a29b18-fe76-7330-81f6-629f4e853c57`). Still verify customer-facing email delivery/inbox receipt and SPF/DKIM/DMARC docs. Owner: Ops.
5. **Gemini AI — PARTIAL.** Configured (`aiConfigured:true`, `store=false` reflected in public status); provider retention/DPA contract and model evaluation log still required. Owner: AI Governance.
6. **Encryption keys — VERIFIED.** `MFA_SECRET_ENCRYPTION_KEY` and `WEBHOOK_SECRET_ENCRYPTION_KEY` set on Render; startup fails closed if missing; `WEBAUTHN_RP_ID=tessera.aiazimara.com`, `WEBAUTHN_ORIGIN=https://tessera.aiazimara.com`. Legacy raw webhook secrets remain readable. Owner: Security.
7. **Database least-privilege credentials — VERIFIED (2026-12-22).** Production `tessera_app` created (NOSUPERUSER/NOBYPASSRLS, no CREATEDB/CREATEROLE); RLS applied to 50 tenant + 5 public tables; `scripts/verify-rls.mjs` passed; Render `SQL_USER/SQL_PASSWORD` switched. Owner: Platform.

## Infrastructure and operations

8. **Backups/PITR — PARTIAL.** Production logical dump+isolated restore passed (80/80 tables, exact per-table SHA-256, 425s, cleanup); provider-managed backup retention/PITR encryption, offsite/cross-region restore and measured provider RPO still open. Owner: SRE.
9. **Alerting/on-call — PARTIAL/ACTIVE PILOT.** Render health check `/api/health` configured; owner failure email notifications verified (`emailEnabled=true`, `failure`); in-process DB health monitor deployed with email alert/recovery; on-call owner assigned `otemaach@gmail.com`; `npm run smoke:prod` 7/7. External pager/SMS/24×7 rota still open. Owner: SRE/Ops.
10. **Status page — PARTIAL.** Public `/api/public/status` live and accurate (Render Frankfurt, PostgreSQL); incident communication templates exist; external hosted status/history page not yet verified. Owner: Support/Comms.
11. **Lifecycle worker — VERIFIED.** `ENABLE_LIFECYCLE_JOBS=true`, `LIFECYCLE_SCHEDULER_CONFIRMED=true` on Render; manual production run via `tessera_app` returned `errors: []`; logs clean. External cron/dead-man alarm still a P2 improvement. Owner: Platform.
12. **Render service configuration — PARTIAL.** Service live with auto-deploy, health check path set; `maxShutdownDelay` update not confirmed in CLI JSON; plan/capacity/cost and zero-downtime behavior should be reviewed before SLA. Owner: Platform.

## Legal, privacy and commercial

13. **Legal review — OPEN.** Qualified counsel must review Terms, Privacy Policy, DPA, MSA, SLA, AUP, cookie notice, AI transparency notice and pilot agreement; complete Uganda PDPA/GDPR/UK/US jurisdiction and controller/processor matrix. Owner: Legal.
14. **Subprocessor contracts/terms — OPEN.** Paystack, WorkOS, Google/Gemini, Resend, Render, Firebase/Google Cloud processing terms and retention need review. Owner: Legal/Procurement.
15. **Privacy notices/rights workflow — PARTIAL.** DSAR/compliance request workflow code + email/audit exists (CR-017); final privacy policy, DPIA sign-off, public DSAR fulfillment and records of processing outstanding. Owner: Privacy.
16. **Insurance/contracts — OPEN.** Cyber insurance and customer contracting terms per target market. Owner: Finance/Legal.

## Independent assurance

17. **Penetration test — OPEN P0 GA.** Independent web/API/tenant-isolation/agent security test; remediation and retest report required. Owner: Security.
18. **SOC 2 / ISO 27001 — OPEN GA.** Readiness programme only; no independent examination/certification; do not advertise. Owner: Compliance.
19. **AI governance review — OPEN.** NIST AI RMF assessment, model/prompt release controls, evaluation dataset and provider DPA review. Owner: AI Governance.
20. **Access review — OPEN.** Quarterly privileged-access review/support approvals; current admin/support owner assigned pilot. Owner: Security.

## Customer and market validation

21. **Design-partner pilot — OPEN.** Signed pilot agreement with scope, participants, success metrics, privacy conditions, exit/data deletion. Owner: GTM.
22. **Real customer evidence — OPEN.** Completed onboarding, discovery, mutual consent, introduction, invoice, support case, and paid conversion with no developer intervention. Owner: GTM/Customer Success.
23. **Hosted CI — OPEN EXTERNAL.** GitHub Actions reports account locked due billing issue (`The job was not started because your account is locked due to a billing issue`); self-hosted Deploy workflow queues with no runner. Render auto-deploy works; local verification passes. Owner: Repo owner.

## Gate disposition (2026-12-22)

- **Gate A (controlled pilot): CONDITIONAL PASS.** Production RLS proof, crypto config, logical restore drill, monitoring/email alerts, support owner and live smoke are in place. Close before inviting real users: provider backup/PITR confirmation, signed pilot/legal docs, real first-owner auth/email verification, CR-013 child-table RLS, disclosed limitations.
- **Gate B (paid release): BLOCKED ON EVIDENCE.** Live paid Paystack transaction + subscription cycle, final legal contracts, support/on-call sign-off, completed 30-day SLO baseline (2026-12-22 → 2027-01-21), real-settlement refund/dispute/tax reconciliation.
- **Gate C (enterprise GA): BLOCKED.** Independent pen test/retest, SOC 2/ISO examination, full RLS/offsite DR proof, live SSO/SCIM with customer IdP, procurement/security pack, legal/privacy approvals.
