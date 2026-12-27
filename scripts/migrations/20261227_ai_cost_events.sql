-- Record per-call AI token usage and computed USD cost for platform margin visibility.
CREATE TABLE IF NOT EXISTS public.ai_cost_events (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  feature text NOT NULL,
  model text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0,
  cached_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  thought_tokens integer NOT NULL DEFAULT 0,
  cost_usd numeric(12,6) NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_cost_events_org_created ON public.ai_cost_events (organization_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_cost_events_created ON public.ai_cost_events (created_at);
