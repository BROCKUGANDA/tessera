-- SG-05: purpose-bound support access grants (privileged access workflow).
-- Runbook design (docs/commercial-readiness/evidence/security/PRIVILEGED_ACCESS_RUNBOOK_2027-01-01.md §3):
-- request -> approve (two-person unless declared emergency) -> time-boxed active grant -> revoke/expire.
-- A grant is organisation-scoped (tenant RLS via organization_id); platform reads/writes need
-- an active, unexpired grant whose scope mode covers the action.
CREATE TABLE IF NOT EXISTS public.support_access_grants (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  requester_user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  purpose text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{"mode":"read"}'::jsonb,
  ticket_ref text NOT NULL,
  customer_consent_ref text,
  requested_at timestamp with time zone NOT NULL DEFAULT now(),
  duration_hours integer NOT NULL,
  emergency boolean NOT NULL DEFAULT false,
  incident_ref text,
  status text NOT NULL DEFAULT 'pending',
  approved_by_user_id text REFERENCES public.users(id),
  approved_at timestamp with time zone,
  expires_at timestamp with time zone,
  revoked_by_user_id text REFERENCES public.users(id),
  revoked_at timestamp with time zone,
  customer_decision text,
  customer_decided_by_user_id text REFERENCES public.users(id),
  customer_decided_at timestamp with time zone,
  post_reviewed_by_user_id text REFERENCES public.users(id),
  post_reviewed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT chk_support_access_grants_status
    CHECK (status IN ('pending', 'active', 'denied', 'revoked', 'expired')),
  CONSTRAINT chk_support_access_grants_duration
    CHECK (duration_hours >= 1 AND duration_hours <= (CASE WHEN emergency THEN 2 ELSE 24 END)),
  CONSTRAINT chk_support_access_grants_incident
    CHECK (
      (emergency = true AND incident_ref IS NOT NULL AND length(btrim(incident_ref)) > 0)
      OR (emergency = false AND incident_ref IS NULL)
    ),
  CONSTRAINT chk_support_access_grants_active_window
    CHECK (status <> 'active' OR (approved_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at > approved_at)),
  -- Two-person control at the database layer: non-emergency grants can never be self-approved.
  CONSTRAINT chk_support_access_grants_two_person
    CHECK (approved_by_user_id IS NULL OR emergency = true OR approved_by_user_id <> requester_user_id),
  CONSTRAINT chk_support_access_grants_customer_decision
    CHECK (customer_decision IS NULL OR customer_decision IN ('approved', 'denied'))
);

CREATE INDEX IF NOT EXISTS idx_support_access_grants_org
  ON public.support_access_grants (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_support_access_grants_requester
  ON public.support_access_grants (requester_user_id, status);
CREATE INDEX IF NOT EXISTS idx_support_access_grants_expires
  ON public.support_access_grants (expires_at);
