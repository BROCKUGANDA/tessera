# Jurisdiction & Regulatory Applicability Matrix

**Date:** 2026-12-22. **Status:** Draft for qualified legal counsel review. This document is not legal advice and records no legal conclusion as final.

**Operator:** AI Azimara (Uganda-based) operating Tessera at https://tessera.aiazimara.com. Customers may be individuals or organizations (Uganda and international); subprocessors include Render (Frankfurt, EU), Paystack (Nigeria/Africa), WorkOS, Firebase, Google Gemini, Resend.

**The mandate asks us to avoid a blanket controller/processor label: role depends on processing activity and customer deployment. Each row below states the likely role and the document/decision required.**

## 1. Official sources consulted (2026-12-22)

| Source | What it establishes |
|---|---|
| Uganda Personal Data Protection Office (PDPO) — https://pdpo.go.ug/ | Under the **Data Protection and Privacy Act, Cap. 97** and its Regulations, organizations that collect personal data must **register** with the PDPO and obtain a certificate; register also lists authorised data controllers/processors; complaints and **breach reports** are made to PDPO; contact info@pdpo.go.ug / compliance@pdpo.go.ug. Registration and annual compliance reporting are operational obligations for AI Azimara. |
| European Commission GDPR pages (commission.europa.eu) | GDPR applies when offering services to / monitoring people in the EU/EEA; controller vs processor depends on who determines purposes and means; processor obligations include documented instructions and records. |
| EU AI Act Implementation Timeline — https://artificialintelligenceact.eu/implementation-timeline/ (updated 31 Aug 2026) | Prohibitions + AI literacy: 2 Feb 2025. GPAI model rules: 2 Aug 2025. Application of the remainder: **2 Aug 2026**. Chapter III high-risk obligations for Annex III systems: **2 Dec 2027**; Annex I: 2 Aug 2028. Transparency (Art. 50) for synthetic content: 2 Dec 2026. |
| OWASP ASVS 5.0.0 — https://asvs.owasp.org/ | Application security verification baseline referenced by the programme. |
| NIST AI Risk Management Framework — https://www.nist.gov/itl/ai-risk-management-framework | GOVERN / MAP / MEASURE / MANAGE structure used for AI risk assessment. |

## 2. Applicability matrix

| # | Jurisdiction | Legal requirement | Applicability to Tessera (preliminary) | Product implication | Organizational obligation | Implementation status | Evidence | Owner | Legal review needed |
|---|---|---|---|---|---|---|---|---|---|
| J-01 | Uganda | DPPA Cap. 97 + Regulations: registration of data controllers/processors with PDPO; certificate | **Likely applicable** — AI Azimara is established in Uganda and processes personal data for its service | PDPO registration ID can be published in Privacy Policy; processing records | Register as data controller/processor with PDPO; keep certificate current; notify material changes | **Not started** (no registration evidence in repo) | `legal/privacy_policy.md`, `evidence/privacy-ai/data_inventory.md` | Founder / Legal | Yes |
| J-02 | Uganda | Breach notification to PDPO and affected data subjects; complaints handling | Likely applicable | Incident response plan already defines SEV1 and privacy breach assessment | Register breach when suspected; maintain complaint channel (`/api/public/compliance-request`, support cases) | **Partial** — incident plan exists; no live breach report record | `evidence/security/incident_response_plan.md` | Security / Legal | Yes |
| J-03 | Uganda | Cross-border transfer of personal data out of Uganda (data is stored in Render Frankfurt, EU) | **Likely applicable** — primary database is in Frankfurt (`eu-central-1` region per `/api/public/status`) | Disclose hosting region; support transfer record | Legal assessment of Uganda cross-border transfer rules and safeguards; update Privacy Policy | **Open** — Privacy Policy draft notes transfers "to finalize" | `evidence/privacy-ai/privacy_impact_assessment.md` PG-07 | Legal | Yes |
| J-04 | Uganda | Consent, data-subject rights (access, correction, deletion), security safeguards, data minimization under DPPA | Applicable | Privacy Center export/deletion/cancel, consent revoke, blocks, retention | Privacy policy finalization; non-member contact import attestation (PG-01) | **Implemented in code; policy draft** | `evidence/privacy-ai/data_deletion_procedure.md`; DSAR E2E verification 2026-12-22 | Privacy Eng / Legal | Yes |
| J-05 | EU/EEA + UK | GDPR / UK GDPR: lawful basis, transparency, DSR (Art. 15–22), DPA Art. 28, breach notification 72h (Art. 33/34), international transfer mechanism (Chapter V), records of processing Art. 30 | **Applies if offering the service to or monitoring people in EU/UK**; Render Frankfurt stores data in the EU, but WorkOS/Firebase/Gemini/Resend processing locations and transfers need confirmation | Privacy notice, consent and export/deletion already exist; subprocessor list; DPA draft; cookie notice | DPO/representative where required (Art. 27 for non-EU controllers); SCC/IDTA transfer mechanism; finalize DPA annexes | **Partial** — technical controls implemented; legal documents draft only | `legal/dpa.md`, `legal/privacy_policy.md`, `evidence/privacy-ai/consent_architecture.md` | Legal | Yes |
| J-06 | EU | AI Act: transparency for AI interaction (Art. 50) — users must know they are interacting with AI; remaining obligations apply from 2 Aug 2026 | **Likely limited applicability** — Tessera is a professional relationship-intelligence assistant, not an Annex I product; likely not high-risk unless used for employment/education decisions (Art. 6(2) Annex III) | Clear AI disclosure in UI/notice; AI use notice draft exists; human approval enforced for identity release | Legal classification of intended purpose | **Draft notice exists** (`legal/ai_use_and_transparency_notice.md`); no classification sign-off | `legal/ai_use_and_transparency_notice.md` | Legal | Yes |
| J-07 | EU | GDPR automated decision-making (Art. 22) — matching is decision support with human approval | Likely not solely automated decisions (human approves introductions) | Explainable match signals + human approval already implemented | Document Art. 22 analysis in DPIA | **Implemented** (human approval gates) | `src/domain/policyEngine.ts`, `adversarialPrivacy.test.ts` | Privacy Eng / Legal | Yes |
| J-08 | US states (e.g. California CCPA/CPRA, others) | Notice at collection, right to know/delete/correct, opt-out of sale/sharing (no sale of personal data identified) | **Depends on obtaining customers resident in those states** | Privacy notice; export/deletion endpoints; no advertising trackers found | Determine applicability by customer geography; add state-specific disclosures if applicable | **Not started** (no US-specific disclosure) | `legal/privacy_policy.md` | Legal | Yes |
| J-09 | Nigeria (NDPR) / other Africa markets | NDPR data protection obligations (Paystack integration, potential customers) | **Only if offering in Nigeria** | Compliance workbench already maps NDPR control questions (self-assessment only) | Assess when entering the market | **Not started** | `src/server/routes/enterprise.ts` compliance frameworks | Legal | Yes |
| J-10 | Cross-jurisdiction | Controller/processor role mapping per processing activity (account data, workspace data, non-member contacts, AI provider calls) | Varies: AI Azimara likely **controller** for its own account/marketing/security data; **processor** for customer workspace data; **joint or independent controller** unclear for AI provider calls | DPA annexes; subprocessor list; records of processing | Counsel to finalize per jurisdiction | **Draft only** | `legal/dpa.md`, `legal/subprocessor_list.md` | Legal | Yes |

## 3. Data inventory touched by this matrix

| Data category | Origin | Storage/processing location | External recipients |
|---|---|---|---|
| Account/identity (name, email, auth) | Customer | Render Postgres Frankfurt; WorkOS / Firebase auth | WorkOS, Firebase |
| Profile, intents, offers, relationships | Customer | Render Postgres Frankfurt | None except AI features (Gemini, task-scoped, `store=false` status) |
| Non-member contacts | Imported by customer (CSV/vCard) | Render Postgres Frankfurt | None directly; may appear in matching context |
| Introduction/consent/messages | Customer | Render Postgres Frankfurt | None except notification email (Resend) |
| Agent memories, tasks, tool calls | Customer | Render Postgres Frankfurt | Gemini when AI features run |
| Support/billing/audit | Customer + payments | Render Postgres Frankfurt; Paystack | Paystack, Resend |
| Health samples (`service_health_samples`) | Platform | Render Postgres Frankfurt | None |
| Logs/telemetry | Platform | Render logs | None configured externally (Sentry DSN empty) |

## 4. Practical compliance action list (short)

1. **Uganda PDPO registration** — register AI Azimara as data controller/processor; publish registration reference in the Privacy Policy.
2. **Counsel review** of Privacy Policy/DPA/MSA/SLA and Uganda/EU/US role mapping and transfer mechanisms (CR-009 / PG-02 / PG-07).
3. **Non-member contact import attestation** and minimization (PG-01).
4. **Provider DPAs/retention** (Gemini, WorkOS, Resend, Paystack, Render, Firebase) documented (CR-011).
5. **Cookie/analytics disclosure** if any tracking is added later (PG-08).
6. **Keep this matrix current** whenever a new market or provider is added; re-verify official sources.

## 5. What is NOT claimed

- No regulatory approval, certification or legal sign-off exists.
- No claim that Tessera is GDPR/PDPO compliant — only that technical controls (consent, DSAR export/deletion, tenant isolation, audit) are implemented and documented.
- All applicability determinations above are preliminary and require qualified counsel review.
