-- Immutable MRR movement facts recorded from authoritative subscription state
-- changes. Amounts are monthly-equivalent USD cents. Only changes that affect
-- effective MRR are stored; renewals with no price/state change are not movements.
CREATE TABLE IF NOT EXISTS public.subscription_movements (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  subscription_id text NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  previous_status text NOT NULL,
  new_status text NOT NULL,
  previous_plan_key text NOT NULL DEFAULT '',
  new_plan_key text NOT NULL DEFAULT '',
  previous_mrr_usd_minor integer NOT NULL DEFAULT 0,
  new_mrr_usd_minor integer NOT NULL DEFAULT 0,
  movement_type text NOT NULL CHECK (movement_type IN ('new', 'expansion', 'contraction', 'churn', 'reactivation', 'paused')),
  source_reference text NOT NULL DEFAULT '',
  is_demo boolean NOT NULL DEFAULT false,
  occurred_at timestamp NOT NULL DEFAULT now(),
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscription_movements_occurred
  ON public.subscription_movements (is_demo, occurred_at);
CREATE INDEX IF NOT EXISTS idx_subscription_movements_subscription
  ON public.subscription_movements (subscription_id, occurred_at);
