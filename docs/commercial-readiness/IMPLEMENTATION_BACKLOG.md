# IMPLEMENTATION_BACKLOG.md — phased programme (directive Part XVI)
Phases per directive §18. Owner: root agent unless delegated. Each item: fix -> test -> document -> verify.

Phase 1 Critical remediation (P0):
- [ ] P0-01 deletion execution engine after grace (sweeper + cascade + audit + notify)
- [ ] P0-02 compliance request workflow emails + status/SLA seam
- [ ] P0-03 secret seams: env fail-safe validation, WEBAUTHN prod guard, rotation runbook (owner action flagged)
- [ ] P0-04 backup/restore documentation + drill procedure (Cloud SQL config owner-verified)

Phase 2 Production hardening (P1):
- [ ] P1-01 silent `.catch(()=>{})` remediation
- [ ] P1-02 challenge stores -> DB-backed shared store
- [ ] P1-03 expiry sweeper with lease claims
- [ ] P1-04 tenantGate wiring coverage + route coverage test
- [ ] P1-05 referral signups attribution + owner notify + click de-dupe
- [ ] P1-06 passkey Settings UI + prod RP/origin env guard
- [ ] P1-07 CSP + frame-ancestors allowlist headers
- [ ] P1-08 CI audit blocking + vulnerability deadlines doc
- [ ] P1-09 support attachments seam (DB-backed pilot, size caps) + support console PAM logging seam
- [ ] P1-10 enterprise onboarding checklist dashboard

Phase 3 AI/relationship assurance: adversarial A2A tests, consent attack simulations (8.2) as automated tests, matching integrity evals.
Phase 4 Commercial ops: billing dunning journey tests, entitlement breach grace, usage metering idempotent writers.
Phase 5 Compliance/procurement: docs/commercial-readiness evidence room + legal drafts (DRAFT for qualified review).
Phase 6 Pilot readiness: staging env, Gate A checklist evidence.
Phase 7 Paid launch: Gate B criteria.
Phase 8 Enterprise GA: Gate C (pentest independent — external dependency).
