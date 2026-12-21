# Privacy Impact Assessment / DPIA Draft

**Status:** Draft for legal and Data Protection Officer review; not signed off.

## Processing description
Tessera maintains professional relationship intelligence: profiles, intents/offers, relationship graph with provenance, explainable matching and mutual-consent introductions. Optional AI features send task-scoped data to Gemini server-side. Customers may import contacts including non-members. The service does not scrape restricted professional networks.

## Necessity and proportionality
Purpose is limited to professional relationship discovery and mutually consented introductions. Visibility tiers, private agent notes, never-match notes, blocks, suppression rules and field projection minimize disclosure. Identity is withheld until all required parties approve the same proposal version. Contact exchange is separately consented.

## Key privacy risks and mitigations
| Risk | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|
| Identity inference/probing via repeated proposals | Medium | High | Anonymous projection, blocks, suppression, expiry, decline non-leak, audit; add anti-enumeration budgets/tests | Adversarial testing pending |
| Non-member contact import without rights | Medium | High | Import attestation, minimization, suppression/deletion path | Product enforcement gap PG-01 |
| Unexpected inference/biased automation | Medium | Medium | Explainable signals, no sensitive attribute inference, human correction/feedback, no paid intro boost | Evaluation dataset validation pending |
| Third-party AI processing | Medium | High | Server-side key, provider `store=false` context, minimization, provider terms | Contractual verification pending |
| Cross-border data transfer | High | Medium | Map providers/regions; DPA/SCC review | Legal mapping pending |
| Over-retention | Medium | Medium | Plan retention caps, lifecycle cleanup, deletion grace/purge | Backup propagation unverified |
| Automated intro spam/unsolicited contact | Medium | Medium | Consent gates, suppression, no volume-based intro monetization | Monitoring needed |

## Rights and safeguards
Access/export, rectification via profile edit, erasure request/cancel/purge, consent withdrawal, blocks, account closure, org export/offboarding. Information already disclosed in a completed introduction cannot be recalled from another participant; privacy copy states this.

## Legal basis/controller mapping
To be finalized by counsel per jurisdiction (Uganda PDPA, GDPR/UK GDPR where applicable, US state laws). Likely controller/processor roles vary by customer deployment and must be documented in DPA, not assumed blanket.
