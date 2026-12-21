# ENTERPRISE_GAP_ANALYSIS.md
- SSO: WorkOS primary; OIDC_CLIENT_SECRET empty in .env (OIDC SSO readiness claimed on Network plan highlight "OIDC SSO readiness") — verify featureGate; Microsoft/Slack/Salesforce/HubSpot client ids/secrets present in .env.render but empty in .env — integrations config per tenant unverified.
- SCIM 2.0: FEATURE_SCIM=true; SCIM_BEARER_TOKEN empty in .env.render (auth seam exists docs/SCIM_BEARER_AUTH.md); provisioning test unverified live.
- SAML 2.0: Enterprise plan highlight "SAML 2.0 + SCIM 2.0 provisioning" — SAML metadata export exists (enterprise.ts sp-metadata attachment); IdP-initiated flows unaudited (RISK gap G-4); certificate expiry detection missing.
- Procurement pack: security questionnaire self-assessment export exists with disclaimer (enterprise.ts) — good; full pack (12.1) docs missing -> Phase 5.
- Contracts: ToS/Privacy/DPA/MSA/SLA drafts missing in repo (docs/commercial-readiness/legal dir was created by a cancelled child and reverted; rebuild in Phase 5 marked DRAFT-for-legal-review per rule 13).
- Enterprise onboarding 17-step UI missing (P1-10).
- Support SLA tiers: supportSla.ts existed untracked from cancelled child (reverted) — rebuild deliberately.
