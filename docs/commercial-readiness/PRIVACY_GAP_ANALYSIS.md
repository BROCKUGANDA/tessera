# Tessera — Privacy Gap Analysis

## Processing overview

Tessera processes professional profile data, intentions/offers, relationship graph data, correspondence metadata, introduction/consent records, agent memories/tasks, support and billing data. Customers may upload contacts who are not registered users; processing such non-member data requires customer attestations and minimization controls.

## Implemented controls

- **Consent architecture:** separate consent records, consent revocations table, proposal version-locked approvals, separate contact-sharing permission after reveal, withdrawal before disclosure, declined/withdrawn states do not reveal identities; privacy center shows 8 boundary answers.
- **Consent revocation semantics:** `POST /privacy/consents/:id/revoke` records revocation and audit; withdrawal on an introduction revokes linked consent records; privacy copy explains already-disclosed information cannot be recalled.
- **User rights:** privacy export includes profile, intents, offers, consents, blocks, agent memories, relationship notes, owned relationships, tasks, meetings and saved views; deletion request with immediate revocation of consents/sessions, write lock, 30-day default grace period, cancellation endpoint, scheduled purge via lifecycle worker; purge safeguards the last organization admin and records a security event.
- **Organization offboarding:** owner/admin confirmation of legal name, write lock, API key revocation, webhook pause, invitation revocation, export endpoint; purge after grace period.
- **Minimization/visibility:** five-tier field visibility, private agent notes, never-match notes, blocks and suppression rules; sandbox data plainly synthetic (`is_demo`).
- **Retention:** per-organization retention days clamped to plan caps (90/365/730/3650); lifecycle cleanup deletes expired notifications/webhook events/terminal agent tasks/sessions/nonces; audit ledger is intentionally retained (except organization deletion) to preserve integrity.
- **Third-party disclosure:** AI provider configured server-side with `store=false` status surface; Resend email, Paystack billing, WorkOS auth; subprocessors documented in evidence.

## Open privacy gaps

| ID | Severity | Gap | Closure requirement |
|---|---|---|---|
| PG-01 | P1 | Non-member contact imports need stronger customer attestation and minimize/limit fields | Add import acknowledgement (lawful basis/rights), reject unnecessary fields, provide non-member suppression/deletion path |
| PG-02 | P1 | Accountability model (controller/processor/joint) not legally finalized per jurisdiction | Legal counsel determinations for Uganda PDPA, GDPR/UK GDPR and US state laws; finalize DPA annexes and records of processing |
| PG-03 | P1 | Backup deletion propagation and provider retention periods need written confirmation | Document database backup retention and deletion propagation; verify Paystack/WorkOS/Resend/Gemini retention terms |
| PG-04 | P1 | DSAR workflow for non-account data subjects is intake-only, not tracked end-to-end | Add compliance request SLA/status workflow, identity verification and response evidence |
| PG-05 | P2 | Child tables/indices deletion coverage must be re-verified after every schema change | Add deletion propagation test across all personal tables and vector/index stores if added |
| PG-06 | P2 | Retention policy does not delete immutable audit ledger by policy (design choice) | Legal review of retention vs audit integrity; implement archive/tombstone boundary if deletion is required |
| PG-07 | P2 | Cross-border transfer mechanism not documented | Legal transfer impact assessment and SCC/IDTA strategy where applicable |
| PG-08 | P2 | Cookie/marketing consent not applicable to current minimal app but tracking must be disclosed if added | Add consent banner if analytics/marketing tags are introduced |

## DPIA summary

A DPIA-level assessment is in `evidence/privacy-ai/privacy_impact_assessment.md`. Key risks: unexpected inference about relationships or expertise, non-member contact processing, automated matching false positives, third-party contact data, cross-border provider processing and agent disclosure. Mitigations are consent separation, explainable matching with human correction, visibility controls, blocks/suppression, audit and deletion. Legal sign-off is outstanding.
