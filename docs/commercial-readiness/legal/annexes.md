# Legal Policy Annexes (Drafts)

## Acceptable Use Policy
No unlawful, deceptive, harassing or spam activity; no unauthorized contact imports/scraping; no inference/reveal of identity outside consent protocol; no automated disclosure, external agent impersonation, prompt injection against others, credential sharing, vulnerability exploitation, reverse engineering restricted interfaces, or excessive load. Report security issues; we may suspend for risk.

## Information Security Overview
Security-by-design; encryption in transit (TLS), provider-managed at rest, AES-256-GCM app encryption for configured secrets/TOTP seeds; MFA TOTP/passkeys; RBAC and tenant-scoped Postgres client; RLS policy deployment (production role verification pending); audit hash chain; incident response; backup restore unverified. **No ISO 27001/SOC 2 certification or pen-test pass claimed.**

## Subprocessor List (verify before customer delivery)
Render (hosting), managed PostgreSQL provider (database), Cloudflare (DNS/proxy), WorkOS (authentication/SSO), Google Firebase (auth fallback), Google Gemini (AI processing), Resend (email), Paystack (payments). Regions/contracts pending legal review.

## Data Retention and Deletion Policy
Organization retention by plan (90/365/730/3650 days); lifecycle cleanup; account deletion writes lock immediately, 30-day default grace, cancel permitted, purge with last-admin safeguard; organization offboarding similar; audit ledger retained for integrity; backups/provider retention pending verification.

## Security Incident Response Policy
See `../evidence/security/incident_response_plan.md`: severity, detection, containment, investigation, notification (privacy breach legal assessment), recovery, postmortem and remediation tracking.

## Business Continuity Policy
Single region Render + managed DB; graceful degradation/manual AI fallback; proposed RPO ≤24h (PITR if available), RTO ≤4h; restore drill/offsite backup/cross-region not yet verified. Maintain provider status contacts and rollback runbook.

## AI Use and Transparency Notice
AI is used for intent structuring, summaries, explanations, drafting and supervised agents. Model outputs may be inaccurate and are advisory; human approval required for sensitive tools and identity release; matching is explainable and not a guarantee of compatibility; provider configured no-store in public status; customers can disable/restrict agents; no system trains public models on customer private data unless expressly agreed.

## Third-Party Integration Terms
Customer-authorized connectors operate under customer instructions; provider terms apply; customer must not connect sources they lack rights to; disconnecting stops future sync; existing audit records follow retention; provider outages/degraded mode; OAuth credentials encrypted when key configured.

## Cookie Policy
Detailed implementation policy in `cookie_policy.md`: `refc_<referral-id>` first-party referral dedupe cookie (24h), `tessera_session` HttpOnly session cookie (7 days), `tessera_workbench_theme` and `tessera_cookie_notice_v1` localStorage; no advertising/analytics cookies claimed. Public page: `/cookies`. If analytics/marketing tags are added, update policy and provide consent where required.

## Support Policy
In-product support cases with priorities/SLA targets (urgent 4h, high 12h, normal 48h, low 5 business days); confirmation and ops routing; status/resolution notes; no 24×7 commitment unless contracted.

## Enterprise Onboarding Agreement Addendum
Enterprise onboarding follows the checklist in `../evidence/commercial/enterprise_onboarding_checklist.md`; customer designates admins, approves policies/imports/SSO/SCIM, acceptance-tests, and owns end-user training and lawful-basis attestations.
