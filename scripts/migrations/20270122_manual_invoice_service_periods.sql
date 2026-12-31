-- Manual (non-subscription) invoices carry an explicit service period so
-- issueInvoice can create a revenue recognition schedule: deferred revenue
-- is then released straight-line by the lifecycle worker and cleared
-- unearned-first by credit notes, exactly like subscription invoices.
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS service_period_start timestamp;
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS service_period_end timestamp;

-- Recognition schedules for manual invoices have no subscription.
ALTER TABLE public.revenue_recognition_schedules ALTER COLUMN subscription_id DROP NOT NULL;
