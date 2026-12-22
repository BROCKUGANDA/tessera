# Restore Test Results

**Status: LOGICAL RESTORE + PROVIDER PITR RESTORE DRILLS EXECUTED — 2026-12-22. Offsite/cross-region restore remains open.**

## 1. Logical dump/restore drill (earlier 2026-12-22)

- **Source:** Render Postgres `tessera-db` (`dpg-dcj0v3ek1f9s739npg2g-a`, Frankfurt, PostgreSQL 17.12), database `tessera_l312`; 13 MB, 80 public tables at capture.
- **Method:** `pg_dump` 17.11 plain SQL (`--no-owner --no-privileges`), 315 KB; restored into fresh isolated database `tessera_restore_20261222_024119` on the same managed instance.
- **Restore duration:** 425 seconds.
- **Verification:** 80/80 public tables; per-table row-count inventory SHA-256 matched exactly (`8f3d6ea823edc7e94162a6140e235fbe63c5229d2d78847d0d1acff094af608d`); key counts identical: users 3, organizations 2, organization_members 3, audit_events 5, paystack_transactions 2, subscriptions 2.
- **Cleanup:** isolated database dropped; temporary dump zero-overwritten and deleted.

## 2. Render provider point-in-time recovery (`/postgres/{id}/recovery`)

- **Provider status:** `GET /v1/postgres/dpg-dcj0v3ek1f9s739npg2g-a/recovery` returned `{"recoveryStatus":"AVAILABLE","startsAt":"2026-12-19T05:03:58Z"}`.
- **Restore request:** `POST /v1/postgres/dpg-dcj0v3ek1f9s739npg2g-a/recovery` with `restoreName=tessera-pitr-drill-20261222-0023`, `restoreTime=2026-12-22T00:12:30Z`, same plan/region; new database `dpg-dcks5rm1egvs73bk2l10-a` (`tessera_l312_hutf`), status `recovery_in_progress` at `2026-12-22T00:23:10Z`.
- **Observed available:** `2026-12-22T00:26:38Z` (~3 min 28 s recovery time).
- **Data verification:** restored instance had 80/80 public tables (pre-migration) and identical key counts (users 3, organizations 2, organization_members 3, audit_events 5, paystack_transactions 2, subscriptions 2). Per-table counts differed only in `webhook_events` (production 9 vs PITR snapshot 4) due to readiness smoke-test invalid-signature inserts after the restore point.
- **Schema/RLS compatibility check:** applied pending migration + updated child-table RLS to the recovered database on the isolated instance; `verify-rls.mjs` passed (82 tables, 74 RLS-enabled/policies, 51 tenant + 18 child tables checked, 2 organizations, failures `[]` at `2026-12-22T00:28:40Z`).
- **Cleanup:** recovery database deleted through Render API (`DELETE ... HTTP 204`) on 2026-12-22.
- **Cost/scope:** temporary recovery instance existed only during the drill; same Frankfurt region.

## Limitations still open

- No restore into a separate render account/region or third-party offsite copy; provider-region outage/loss is not covered by this test.
- Retention duration/encryption at rest details for provider backups should be exported from Render documentation/contract evidence (PITR availability window starts 2026-12-19).
- Do not publish a customer RPO/RTO SLA until provider retention and offsite strategy are confirmed; measured PITR restore was ~3m28s for the small pilot DB, logical restore 425s.
