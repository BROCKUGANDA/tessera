-- Straight-line subscription revenue recognition schedules. Cash collected for
-- subscription service is deferred at payment and released to subscription
-- revenue over the paid service period by the lifecycle worker.
CREATE TABLE IF NOT EXISTS public.revenue_recognition_schedules (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_id text NOT NULL UNIQUE REFERENCES public.invoices(id) ON DELETE RESTRICT,
  subscription_id text NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  currency text NOT NULL DEFAULT 'USD',
  total_deferred_minor bigint NOT NULL CHECK (total_deferred_minor > 0),
  recognized_minor bigint NOT NULL DEFAULT 0 CHECK (recognized_minor >= 0),
  period_start timestamp NOT NULL,
  period_end timestamp NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CHECK (period_end > period_start),
  CHECK (recognized_minor <= total_deferred_minor)
);

CREATE INDEX IF NOT EXISTS idx_revenue_schedule_status_period
  ON public.revenue_recognition_schedules (status, period_end);
CREATE INDEX IF NOT EXISTS idx_revenue_schedule_org
  ON public.revenue_recognition_schedules (organization_id);
