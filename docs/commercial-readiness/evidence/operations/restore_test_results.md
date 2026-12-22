# Restore Test Results

**Status: LOGICAL RESTORE DRILL EXECUTED — 2026-12-22. Provider backup/PITR and offsite verification remain open (CR-007).**

## Test evidence

- **Database:** Render Postgres `tessera-db` (Frankfurt, PostgreSQL 17.12), database `tessera_l312`; measured logical size 13 MB.
- **Source snapshot:** plain SQL logical dump via `pg_dump` 17.11 (`--no-owner --no-privileges --format=plain --encoding=UTF8`), 315 KB.
- **Isolated target:** fresh database `tessera_restore_20261222_024119` created on the same managed instance; no application traffic attached.
- **Restore duration:** 425 seconds measured wall-clock (isolated database restore).
- **Source object count:** 80 public base tables.
- **Restored object count:** 80 public base tables.
- **Row-count verification:** per-table `count(*)` inventory over all 80 tables:
  - Production inventory SHA-256: `8f3d6ea823edc7e94162a6140e235fbe63c5229d2d78847d0d1acff094af608d`
  - Restored inventory SHA-256: `8f3d6ea823edc7e94162a6140e235fbe63c5229d2d78847d0d1acff094af608d`
  - Result: **exact match (80/80 tables)**.
- **Key table counts:** `users=3`, `organizations=2`, `organization_members=3`, `audit_events=5`, `paystack_transactions=2`, `subscriptions=2` (identical on source and restored target).
- **Discrepancies:** none.
- **Cleanup:** isolated restore database dropped with `DROP DATABASE ... WITH (FORCE)`; the temporary plain-text dump was zero-overwritten and deleted.
- **Measured RTO for logical dump+restore:** ~425 seconds (restore only) on the same instance.

## Limitations still open

- Restore was performed into the **same Render Postgres cluster**, not a separate/offsite instance.
- Provider-managed backup retention, encryption, PITR window, access controls and cross-region restore have **not** been independently confirmed via Render console/API export.
- A measured RPO against provider automated backups has not been established; this drill proves a point-in-time logical dump can be restored with exact row counts.

## Remaining required actions (CR-007)

1. Record Render Postgres backup retention/PITR status and encryption from the provider console/API.
2. Perform a restore into a separate isolated instance (or provider point-in-time restore) and time it.
3. Confirm restore credentials/access are restricted and revoked after the test.
4. Publish a measured RPO/RTO supported by provider capability before any customer SLA.
