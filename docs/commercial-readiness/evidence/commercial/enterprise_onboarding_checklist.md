# Enterprise Onboarding Checklist

1. Commercial agreement / pilot agreement signed (scope, participants, success metrics, privacy, exit/deletion).
2. Tenant provisioning and legal entity/billing profile; plan entitlements confirmed.
3. Domain verification via DNS TXT; SSO (OIDC/SAML) metadata exchange and test login; SCIM token/config if Enterprise.
4. Admin designation and role mapping (member/relationship_manager/org_admin); seat count within plan.
5. Organization policies: retention, connector approval, blind consent, max agent autonomy, metadata-only email default, separate contact consent.
6. Integrations: configure only approved providers; document scopes; run test sync/import with synthetic/sanctioned data; verify disconnect/reconcile.
7. Import assessment: lawful basis/attestation for non-member contacts; test import; minimize fields; verify suppression/block rules.
8. Security review: share security overview, subprocessors, data-flow, retention/deletion; obtain customer questions and document answers honestly.
9. User pilot: small cohort, training session, consent walkthrough, agent permissions/budgets review, support channel activation.
10. Acceptance testing: discovery/matches/explanation, blind proposal, independent approvals, decline/withdraw non-leak, contact share, meeting, feedback, audit/export.
11. Production activation and comms; confirm status/incident contact and support SLA; monitor adoption and SLA.
12. Ongoing governance: quarterly access review, retention/deletion checks, incident postmortems, annual/periodic review.
