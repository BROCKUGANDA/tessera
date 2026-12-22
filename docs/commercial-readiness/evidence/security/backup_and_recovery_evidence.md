# Backup and Recovery Evidence

**Status: PARTIALLY VERIFIED — logical restore + Render provider PITR restore executed 2026-12-22; offsite/cross-region restore remains open (CR-007).**

## Executed evidence

1. **Logical restore drill (2026-12-22):** production dump restored into isolated DB; 80/80 tables, exact per-table row-count SHA-256 match (`8f3d6ea8…`), 425s; isolated DB and dump destroyed.
2. **Provider PITR restore (2026-12-22):** Render recovery status `AVAILABLE` (`startsAt=2026-12-19T05:03:58Z`); restored `restoreTime=2026-12-22T00:12:30Z` into a new isolated Render Postgres instance (`dpg-dcks5rm1egvs73bk2l10-a`) created `00:23:10Z`, observed available `00:26:38Z` (~3m28s). 80/80 tables and key counts matched; only post-snapshot `webhook_events` smoke rows differed (production 9 vs snapshot 4). Applied pending migration + child RLS on isolated instance; RLS verify passed (82 tables, 74 policies, 51 tenant + 18 child, failures none). Deleted recovery instance (`HTTP 204`).
3. Full detail: `../operations/restore_test_results.md`.

## Remaining gaps

- Cross-region/third-party offsite restore and provider backup retention/encryption contract evidence are not yet documented.
- No customer-facing RPO/RTO SLA published; observed: logical restore 425s; provider PITR ~3m28s on the pilot-sized database.
