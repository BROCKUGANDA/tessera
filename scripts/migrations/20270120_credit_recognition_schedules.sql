-- Purchased credit lots carry deferred revenue until the credits are consumed
-- or expire. One schedule per positive credit lot; refund-usage lots created
-- from a reversed consumption receive a schedule for the reversed amount.
CREATE TABLE IF NOT EXISTS public.credit_recognition_schedules (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  credit_transaction_id text NOT NULL UNIQUE REFERENCES public.credit_transactions(id) ON DELETE CASCADE,
  currency text NOT NULL DEFAULT 'USD',
  total_credits integer NOT NULL CHECK (total_credits > 0),
  total_deferred_minor bigint NOT NULL CHECK (total_deferred_minor > 0),
  recognized_minor bigint NOT NULL DEFAULT 0 CHECK (recognized_minor >= 0),
  recognized_credits integer NOT NULL DEFAULT 0 CHECK (recognized_credits >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CHECK (recognized_minor <= total_deferred_minor),
  CHECK (recognized_credits <= total_credits)
);

CREATE INDEX IF NOT EXISTS idx_credit_recognition_org_status
  ON public.credit_recognition_schedules (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_credit_recognition_org_created
  ON public.credit_recognition_schedules (organization_id, created_at);
