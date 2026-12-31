-- Persisted provider settlement/fee reconciliation reports for platform finance.
-- These reports span all tenants, so access is platform-scope only (app_bypass
-- with app.platform_scope=on, or the platform_admin role); no tenant can read them.
CREATE TABLE IF NOT EXISTS public.provider_reconciliation_runs (
  id text PRIMARY KEY,
  provider text NOT NULL DEFAULT 'paystack',
  window_from timestamp NOT NULL,
  window_to timestamp NOT NULL,
  reconciled_at timestamp NOT NULL DEFAULT now(),
  reconciled boolean NOT NULL,
  local_settled integer NOT NULL DEFAULT 0,
  remote_settled integer NOT NULL DEFAULT 0,
  matched integer NOT NULL DEFAULT 0,
  fee_comparable integer NOT NULL DEFAULT 0,
  fee_unknown integer NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_provider_reconciliation_runs_reconciled
  ON public.provider_reconciliation_runs (reconciled_at DESC);

ALTER TABLE public.provider_reconciliation_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_finance_reconciliation_access ON public.provider_reconciliation_runs;
CREATE POLICY platform_finance_reconciliation_access ON public.provider_reconciliation_runs
  FOR ALL
  USING (current_setting('app.platform_scope', true) = 'on' OR current_user = 'platform_admin')
  WITH CHECK (current_setting('app.platform_scope', true) = 'on' OR current_user = 'platform_admin');
