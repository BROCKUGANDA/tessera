# LAUNCH_DEPENDENCIES.md — external/owner actions required (seams delivered in-repo)
1. Production secret rotation (SESSION_SECRET/JWT_SECRET/HMAC_SECRET/MFA key) — owner approval + coordinated invalidation; rollback plan = redeploy prior env. BLOCKED until owner acts (rule 15).
2. Cloud SQL backup config verification + restore drill credentials — owner/DevOps.
3. WEBAUTHN_RP_ID/ORIGIN production env values — owner sets via dashboard after rotation.
4. Independent penetration test before Gate C — external assessor (rule: never claim results).
5. ISO 27001/SOC 2 staged assurance — external assessor; foundations prepared in Phase 5 docs only.
6. Legal review of contract drafts (ToS/Privacy/DPA/MSA/SLA/AUP) — qualified lawyer; drafts marked unreviewed.
7. Uganda PDPO registration applicability + jurisdiction matrix — legal review required (directive 6.5: no legal conclusions without qualified review).
8. Paystack test-mode credentials for staging checkout tests — owner provides or use sandbox-complete path.
9. WorkOS provider keys for credential-gated journey tests — owner provides (AUDIT_E2E out-of-scope note).
10. Resend production from-address verification (RESEND_FROM contact@tessera.aiazimara.com) — owner verify domain sending.
