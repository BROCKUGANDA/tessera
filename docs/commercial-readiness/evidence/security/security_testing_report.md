# Security Testing Report

**Date:** 2026-12-21  
**Scope:** This pass's automated tests, static checks, local API/webhook probes, RLS script test; does not replace independent penetration testing.

## Executed

1. `npm run lint` (`tsc --noEmit`) — PASS.
2. `npm test` — 53/53 PASS (domain, introduction state/consent, edge fallbacks, MFA TOTP replay, A2A OAuth encryption/cache/SSRF, commercial ops support SLA/Paystack plan name/health alerts/finance reconciliation, retry policy).
9. `npm run db:migrate` — forward-only idempotent migrations (`schema_migrations` ledger); applied `20261222_webauthn_challenges.sql` to production and verified passkey challenge persistence.
10. Production `scripts/verify-rls.mjs` after migration (`2026-12-22T00:57:17Z`): `passed:true`, 84 tables, 74 RLS/policies, 51 tenant + 18 child tables × 2 orgs, failures `[]`.
3. `npm run build` — PASS (Vite production bundle).
4. `npm run security:scan` — PASS (194 tracked files checked; public Firebase web config narrowly allowlisted; no environment files tracked, no credential patterns).
5. `npm run db:apply-rls` — PASS on local staging: 50 tenant tables + 5 public tables policies applied idempotently; no data mutations.
6. Local lifecycle purge integration — PASS: synthetic 45-day-old pending-deletion user purged with organization cascade; remaining user/org rows 0.
7. Local API smoke (port 3101, sandbox org_admin): support create 201 with SLA, list 200, sandbox deletion blocked 403, sandbox org deletion blocked 403, org export 200, privacy export 200, billing overview 200.
8. Local signed Paystack webhook integration (port 3102, controlled local secret): checkout init 201; `charge.success` settled 200; duplicate replay returned `{duplicate:true}`; `subscription.create` linked `SUB_local_test|tok_local`; renewal accepted; wrong-amount renewal rejected with `rejected:true`; billing overview active Professional with 4 invoices/transactions.
9. Live probes (pre-deploy): `/api/health` 200 DB connected/AI configured; `/api/public/status` Paystack live configured; no private data returned.

## Not executed / gaps

- Independent penetration test and DAST (CR-006).
- Production least-privilege role query/proof (CR-001).
- Load/adversarial privacy inference tests (CR-010, A2A adversarial).
- Cross-browser/authenticated E2E on live WorkOS accounts this pass.
- Backup restore drill (CR-007).

See `vulnerability_register.md` for open findings and severity deadlines.
