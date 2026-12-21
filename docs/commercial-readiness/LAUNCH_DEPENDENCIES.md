# Tessera — Launch Dependencies (External and Unverifiable in Repo)

These dependencies cannot be closed by code alone. Each has an owner and evidence required.

## Credentials and provider configuration

1. **Paystack live:** Secret/webhook keys are configured (public status reports live configured). Required evidence: one low-value live transaction, recurring plan/subscription created, webhook delivery log, refund/cancellation test, settlement reconciliation. Owner: Finance/Backend.
2. **WorkOS:** `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, webhook secret configured (key presence observed; value not recorded). Required evidence: live email/password sign-in, Google OAuth, SSO connection, magic link, password reset, webhook delivery, MFA challenge with real account. Owner: Auth/Platform.
3. **Firebase Admin fallback:** Project ID observed; service account/private key presence in production must be confirmed and token verification smoke performed. Owner: Platform.
4. **Resend email:** API key configured locally; verify production sender domain SPF/DKIM and delivery of welcome/invitation/support/billing/deletion emails. Owner: Ops.
5. **Gemini AI:** Key configured; verify `store=false` / provider data-retention settings contractually and technically, token/cost budget monitoring, failure fallback. Owner: AI Governance.
6. **Encryption keys:** `WEBHOOK_SECRET_ENCRYPTION_KEY` and `MFA_SECRET_ENCRYPTION_KEY` must be set in production secret store; verify webhook secret encryption at rest and TOTP enroll/verify. Without them, TOTP fails closed and webhook secrets store raw (warning). Owner: Security.
7. **Database least-privilege credentials:** Create `tessera_app` (LOGIN NOSUPERUSER NOBYPASSRLS), run `APP_DB_USER=tessera_app npm run db:apply-rls`, update production `SQL_USER`/`SQL_PASSWORD`; confirm `rolsuper=false` and RLS proof. Owner: Platform.

## Infrastructure and operations

8. **Backups/PITR:** Enable and document Render/Postgres backup retention; perform restore drill into isolated environment and record RPO/RTO. Owner: SRE.
9. **Alerting/on-call:** External uptime, error-rate, DB latency, webhook failure and security-event alerts; written on-call rota. Owner: SRE.
10. **Status page / customer comms:** Publish status URL/history and templates; avoid exposing other tenant incident details. Owner: Support/Comms.
11. **External cron/monitor:** Ensure `npm run lifecycle:run` runs daily/hourly reliably and failures alarm; in-process worker enabled in Render via `ENABLE_LIFECYCLE_JOBS=true`. Owner: Platform.
12. **Render service plan:** currently starter (per `render.yaml`); confirm capacity and whether zero-downtime/rollback behavior matches SLA. Owner: Platform.

## Legal, privacy and commercial

13. **Legal review:** Qualified counsel must review Terms, Privacy Policy, DPA, MSA, SLA, AUP, cookie notice, AI transparency notice and pilot agreement; complete Uganda PDPA/GDPR/UK/US jurisdiction applicability matrix and controller/processor mapping. Owner: Legal.
14. **Subprocessor contracts/terms:** Paystack, WorkOS, Google/Gemini, Resend, Render/Postgres provider, Firebase/Google Cloud; verify data processing terms and retention. Owner: Legal/Procurement.
15. **Privacy notices and rights workflow:** publish final privacy policy, retention/deletion procedures, DSAR channel, records of processing and DPIA sign-off. Owner: Privacy.
16. **Insurance/contracts:** cyber insurance and customer contracting terms as required by target market. Owner: Finance/Legal.

## Independent assurance

17. **Penetration test:** independent web app/API/tenant-isolation/agent security test; remediation and retest report. Owner: Security.
18. **SOC 2 / ISO 27001:** readiness programme and eventual independent examination/certification; do not advertise before completion. Owner: Compliance.
19. **AI governance review:** NIST AI RMF assessment, model/prompt release controls, evaluation datasets and provider DPA review. Owner: AI Governance.
20. **Access review:** quarterly privileged access review and support access approvals. Owner: Security.

## Customer and market validation

21. **Design-partner pilot:** signed pilot agreement with defined scope, participants, success metrics, privacy conditions, exit/data deletion. Owner: GTM.
22. **Real customer evidence:** completed onboarding, discovery, mutual consent, introduction, invoice and support case with no developer intervention; paid conversion evidence. Owner: GTM/Customer Success.

## Launch gate disposition

- **Gate A (controlled pilot):** CONDITIONAL PASS — close production DB role (CR-001), backup/restore evidence (CR-007), signed pilot/legal documents (CR-009), live auth/email smoke and alerting.
- **Gate B (paid release):** CONDITIONAL PASS — additionally verify live Paystack money flow, support ownership, 30-day SLO baseline, final legal contracts and DSAR workflow.
- **Gate C (enterprise GA):** BLOCKED — independent pen test, SOC2/ISO readiness/examination, production RLS proof, live SSO/SCIM, DR restore, procurement pack and legal approvals.
