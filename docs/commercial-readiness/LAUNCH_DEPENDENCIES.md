# Tessera — Launch Dependencies (External and Unverifiable in Repo)

Updated 2026-12-22 (post child-RLS/PITR/refund hardening).

## Credentials and provider configuration

1. **Paystack live — PARTIAL.** Live key configured/status live; read-only API 10 transactions all `abandoned`, 0 settled; reconciliation `reconciled:true` (0 settled/0 mismatches); current `Paystack-Signature` + legacy verification, refund/dispute ledger and finance export implemented. **Still required:** approved real low-value paid checkout, `charge.success`, recurring/renewal/cancel, live refund/dispute event + settlement/tax. Owner: Finance/Backend.
2. **WorkOS — BLOCKED CONFIG.** API reachable (200); Google authorize URL 200; invalid credential 401. **Magic Auth is disabled** (`authentication_method_not_allowed`); 0 users, 1 test org. Enable Magic Auth/password sign-up in WorkOS dashboard, create real owner, verify email, complete password/magic/SSO/passkey/MFA/SCIM IdP tests. Owner: Auth/Platform.
3. **Firebase Admin — open.** Token verification with real Firebase user not smoke-tested. Owner: Platform.
4. **Resend — verified provider.** Verified domains `aiazimara.com`, `securevoiceai.me`, `svalley.tech`; sender corrected to `contact@aiazimara.com`; live smoke HTTP 200 (`01a29b18-fe76-7330-81f6-629f4e853c57`). Inbox receipt/SPF/DKIM/DMARC docs still to archive. Owner: Ops.
5. **Gemini AI — partial.** Configured (`store=false`); provider DPA/retention contract + evaluation log open. Owner: AI Governance.
6. **Encryption/WebAuthn keys — verified.** MFA + webhook encryption keys set; WebAuthn RP/origin set; startup fails closed if missing. Owner: Security.
7. **Database least-privilege — verified.** `tessera_app` non-superuser/no-bypass; **74 RLS tables/policies** (51 tenant + 18 child + 5 public) verified across 2 orgs; production app switched; 8 global/identity/ops tables documented exceptions. Owner: Platform.

## Infrastructure and operations

8. **Backups/PITR — partial (provider PITR verified).** Logical restore (80/80 tables, SHA-256 match, 425s) + Render PITR restore (AVAILABLE; restoreTime 00:12:30Z → isolated DB available ~3m28s; key counts match, only post-snapshot `webhook_events` diff; RLS migration check passed; recovery DB deleted). Still required: cross-region/offsite copy + provider retention/encryption contract evidence. Owner: SRE.
9. **Alerting/on-call — partial/active pilot.** Render health check `/api/health`; owner failure email notifications verified; DB health monitor deployed; persisted SLO samples (`ENABLE_SLO_SAMPLES=true`, first samples 00:34Z); smoke 7/7; on-call owner `otemaach@gmail.com`. External pager/SMS/24×7 rota open. Owner: SRE/Ops.
10. **Status page — partial.** `/api/public/status` live/accurate; no hosted status history; templates exist. Owner: Support/Comms.
11. **Lifecycle worker — verified.** Flags enabled; production manual run `errors:[]`; samples retained 90 days; logs clean. External cron dead-man alarm P2. Owner: Platform.
12. **Render configuration — partial.** live auto-deploy, health check path set; plan/capacity/cost + max shutdown delay confirmation and zero-downtime behavior still to review. Temporary DB IP allowlist was removed after admin checks. Owner: Platform.

## Legal, privacy and commercial

13. **Legal review — OPEN.** Qualified counsel review of ToS/Privacy/DPA/MSA/SLA/AUP/cookie/AI notice/pilot + Uganda PDPA/GDPR/UK/US jurisdiction/controller mapping. Owner: Legal.
14. **Subprocessor contracts — OPEN.** Paystack, WorkOS, Gemini, Resend, Render, Firebase terms/retention. Owner: Legal/Procurement.
15. **Privacy notices/rights — partial.** DSAR workflow code/email/audit exists; final policy/DPIA sign-off/public fulfillment pending. Owner: Privacy.
16. **Insurance/contracts — OPEN.** Owner: Finance/Legal.
17. **Penetration test — OPEN P0 GA.** Independent test + remediation/retest. Owner: Security.
18. **SOC 2 / ISO 27001 — OPEN GA.** No examination/certification. Owner: Compliance.
19. **AI governance review — OPEN.** NIST AI RMF, model/prompt release, evaluation dataset, provider terms. Owner: AI Governance.
20. **Access review — OPEN.** Quarterly privileged access/support approvals. Owner: Security.

## Customer, market and external tooling

21. **Design-partner pilot — OPEN.** Signed pilot agreement with scope/metrics/privacy/exit/deletion. Owner: GTM.
22. **Real customer evidence — OPEN.** Paid customer onboarding, discovery, mutual consent, introduction, invoice, support without developer intervention. Owner: GTM/CS.
23. **Hosted CI — OPEN EXTERNAL.** GitHub Actions account billing lock prevents hosted CI steps; self-hosted Deploy workflow queued. Render auto-deploy works; local checks pass. Owner: Repo owner.
24. **Global/identity RLS review — OPEN P2/enterprise.** 8 tables remain application-filtered (`organizations`, `users`, `user_profiles`, `notification_preferences`, `expertise_records`, `skills`, `a2a_nonces`, `service_health_samples`); review under enterprise access governance.

## Gate disposition (2026-12-22)

- **Gate A (controlled pilot): CONDITIONAL PASS.** Production RLS/child policies, provider PITR, crypto config, monitoring/email alerts, support ownership, smoke 7/7. Close before real users: WorkOS auth enablement + owner verification, signed pilot/legal docs, offsite/cross-region backup, on-call sign-off, limitation disclosure.
- **Gate B (paid release): BLOCKED ON EVIDENCE.** Live approved paid Paystack checkout + recurring/renewal/cancel + refund/dispute flow, final legal contracts, support/on-call sign-off, completed 30-day SLO baseline (ends 2027-01-21), tax/payout process.
- **Gate C (enterprise GA): BLOCKED.** Independent pen test/retest, SOC 2/ISO examination, offsite/cross-region DR, live SSO/SCIM with customer IdP, identity/global RLS review, procurement pack, legal/privacy approvals, hosted CI.
