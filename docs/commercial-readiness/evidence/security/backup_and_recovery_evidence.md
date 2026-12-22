# Backup and Recovery Evidence

**Status: PARTIALLY VERIFIED — logical restore drill passed 2026-12-22; managed backup/PITR and offsite instance restore remain open (CR-007).**

## Executed evidence (2026-12-22)

- Production logical snapshot from Render Postgres `tessera_l312` (Frankfurt, PostgreSQL 17.12, 13 MB, 80 public tables).
- Restored into a fresh isolated database `tessera_restore_20261222_024119` on the managed instance.
- Restore duration: **425 seconds**.
- Table count: **80 → 80**; per-table row-count SHA-256 matched exactly (`8f3d6ea823edc7e94162a6140e235fbe63c5229d2d78847d0d1acff094af608d`).
- Key counts matched: users 3, organizations 2, organization_members 3, audit_events 5, paystack_transactions 2, subscriptions 2.
- Restored database dropped after verification; temporary dump zero-overwritten and deleted.
- Full details: `../operations/restore_test_results.md`.

## Remaining gaps

- Render-managed automated backup retention, encryption, PITR window and access controls have not been documented from provider evidence.
- No restore into a separate offsite/cross-region instance; no measured provider-backup RPO.
- Cross-region or vendor-level disaster recovery has not been tested.

## Required procedure before any paid/enterprise SLA

1. Confirm provider backup retention, encryption, PITR window and access controls; record provider evidence reference.
2. Restore latest provider backup/PITR point to an isolated separate instance with no production traffic.
3. Verify schema/table counts, row counts, and read-only application compatibility.
4. Record achieved RPO/RTO and approvals.
5. Destroy isolated restore credentials/data after verification per policy.
