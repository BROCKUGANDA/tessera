-- Two-day free trial columns on subscriptions: trial_start_at / trial_ends_at
-- record the tenant's trial window (now+2d at sign-up). Access gates
-- (UPGRADE_REQUIRED) treat the trial as active only inside this window; after
-- it the tenant must hold an active paid subscription. Existing trial rows
-- keep their current renewsAt as the trial end so deployed tenants are not
-- cut off early; paid rows keep NULL trial columns.
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS trial_start_at timestamp,
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamp;

UPDATE subscriptions
  SET trial_start_at = COALESCE(trial_start_at, updated_at),
      trial_ends_at = COALESCE(trial_ends_at, renews_at)
WHERE status = 'trial' AND trial_ends_at IS NULL;
