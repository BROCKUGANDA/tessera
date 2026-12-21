# Backup and Recovery Evidence

**Status: NOT YET VERIFIED — launch blocker CR-007.**

No executed restore test evidence exists in this repository as of 2026-12-21. The database is managed external PostgreSQL; automated backups/PITR must be confirmed in the provider console and a restore drill executed into an isolated database before paid launch.

## Required procedure
1. Confirm provider backup retention, encryption, PITR window and access controls; record screenshot/audit reference.
2. Restore latest backup to an isolated instance/database with no production traffic.
3. Verify schema/table counts, row counts for key tables (organizations, users, audit_events, introduction_proposals, subscriptions), and run read-only queries/migrations compatibility.
4. Time the restore and record achieved RPO/RTO.
5. Destroy isolated restore credentials/data after verification per policy.
6. Store evidence here with date, operator, backup timestamp, restore duration, row counts, discrepancies and approvals.

## Proposed targets
- RPO ≤ 24h (improve to PITR ≤ 5m if provider supports), RTO ≤ 4h for single region pilot. Production claims must not exceed measured/contracted capability.
