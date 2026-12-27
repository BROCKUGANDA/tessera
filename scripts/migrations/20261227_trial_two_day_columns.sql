-- Two-day free trial columns on subscriptions: trial_start_at / trial_ends_at
-- record the tenant's trial window (now+2d at sign-up). Access gates
-- (UPGRADE_REQUIRED) treat the trial as active only inside this window; after
-- it the tenant must hold an active paid subscription.
-- NO trial may run longer than 2 days anywhere on the platform: the backfill
-- clamps EVERY trial window to exactly two days (trial_ends_at = min(renews_at,
-- trial_start_at + 2 days)) instead of inheriting renewsAt, so deployed rows
-- backfilled with a longer window are cut back to two days. The UPDATE is
-- idempotent: re-running it recomputes the same clamped window. Paid rows keep
-- NULL trial columns.
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS trial_start_at timestamp,
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamp;

UPDATE subscriptions
  SET trial_start_at = COALESCE(trial_start_at, updated_at),
      trial_ends_at = LEAST(renews_at, COALESCE(trial_start_at, updated_at) + INTERVAL '2 days')
WHERE status = 'trial';
