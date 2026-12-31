# RLS re-proof on a fresh database (local) — 2026-12-31

**Scope:** re-verify tenant isolation at current HEAD (matrix row 0.2) on a from-scratch database with a least-privilege app role, covering tables added after the 2026-12-22 production proof.

## Method

- Disposable database `tessera_ci_test` created empty; all 44 migrations applied from scratch (142 public tables), then HEAD `apply-rls` run with `APP_DB_USER=tessera_ci_app` (fresh `NOSUPERUSER NOBYPASSRLS NOCREATEROLE` role), producing `tenantTables: 87, childTables: 20, publicTables: 15, appRole: tessera_ci_app`.
- HEAD `scripts/verify-rls.mjs` then run **as** `tessera_ci_app` (admin baseline connection as the CI superuser), with two probe organizations.

## Result

```json
{
  "checkedAt": "2026-12-31T20:39:38.555Z",
  "databaseUser": "tessera_ci_app",
  "superuser": false,
  "bypassRls": false,
  "createRole": false,
  "tables": 142,
  "rlsEnabled": 123,
  "policies": 124,
  "tenantTablesChecked": 87,
  "childTablesChecked": 20,
  "organizationsTested": 2,
  "passed": true,
  "failures": []
}
```

RLS is enabled with policies on all 87 tenant tables (including post-2026-12-22 additions such as `customer_cohort_snapshots`) and all 20 parent-join child tables; unscoped reads see nothing, scoped counts match the admin baseline, and cross-tenant INSERT/UPDATE probes are rejected by WITH CHECK (rolled back). The disposable database and roles were dropped after the run.

## Limits

- This proves the committed migrations + RLS script produce a correct fresh database. It does **not** re-prove the production database (last proven 2026-12-22 with 74 RLS tables): a production `verify-rls` run after applying migrations `20270121`–`20270125` remains an external operational step (matrix 0.2 stays Partial for production until then).
