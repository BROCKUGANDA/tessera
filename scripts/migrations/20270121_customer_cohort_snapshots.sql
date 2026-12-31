-- Monthly per-workspace MRR cohort baselines for NRR/GRR.
-- Amounts are USD-normalized minor units; one row per organization per month.
CREATE TABLE IF NOT EXISTS public.customer_cohort_snapshots (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  period_start timestamp NOT NULL,
  mrr_usd_minor bigint NOT NULL DEFAULT 0,
  active_subscription_count integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  captured_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT uq_cohort_snapshot_org_period UNIQUE (organization_id, period_start),
  CONSTRAINT customer_cohort_snapshots_mrr_nonnegative CHECK (mrr_usd_minor >= 0),
  CONSTRAINT customer_cohort_snapshots_count_nonnegative CHECK (active_subscription_count >= 0)
);

CREATE INDEX IF NOT EXISTS idx_cohort_snapshot_period
  ON public.customer_cohort_snapshots (period_start);
