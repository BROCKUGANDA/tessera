-- Credit allocations become enforceable member/team spending budgets. Each
-- credit-funded consumption records how much of every applicable active budget
-- it used; releasing that usage removes the corresponding budget consumption.
-- The shared wallet remains the source of funds.
CREATE TABLE IF NOT EXISTS public.credit_allocation_usages (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  allocation_id text NOT NULL REFERENCES public.credit_allocations(id) ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount > 0),
  idempotency_key text NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_allocation_usage_key
  ON public.credit_allocation_usages (organization_id, allocation_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_credit_allocation_usage_allocation
  ON public.credit_allocation_usages (allocation_id);
