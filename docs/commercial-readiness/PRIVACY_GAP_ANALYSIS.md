# PRIVACY_GAP_ANALYSIS.md
- RISK-P0-01 deletion execution missing (core).
- RISK-P0-02 DSAR workflow missing (core).
- Non-member contacts: uploads (bulk import contacts) store third-party PII; data-minimization rules for non-member contacts not verified — audit schema columns for external people (people table ownerUserId etc.) and suppression defaults; directive 6.1 requires inventory incl. non-registered persons.
- Consent separation: consentRecords revocationState exists; introduction approval vs data-processing consent separation verified partially (AUDIT_EDGE consent tests) — revocation independence needs UI wiring check.
- Data inventory doc missing (directive 6.1) -> Phase 5 deliverable docs/commercial-readiness/evidence privacy folder.
- Retention: retentionDays clamp exists on write (AUDIT_EDGE 3057 kept); retention policy doc + schedule missing.
- Deletion propagation list (directive 6.3) unimplemented: embeddings absent (pgvector absent AUDIT_INFRA — no vector index to purge today, document), search indexes (DB only), caches (none), background jobs (agent_task_retries rows?), integration replicas (webhook deliveries?), object storage (none), third-party providers (Resend logs? WorkOS directory data? Paystack customer records?) — provider deletion obligations must be documented (Phase 5 legal).
- Backup retention vs deletion conflict: document expiry (Phase 5).
- Uganda DPPA/PDPO registration + GDPR/UK GDPR/US state applicability matrix: Phase 5 legal drafts (docs/commercial-readiness/legal exists as dir from prior pass? recheck).
