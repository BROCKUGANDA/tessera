-- Commercial integrity: one commission per partner/invoice, one partner signup
-- attribution per organization, and credit-funded overage for credit-costed meters.
-- Forward-only and idempotent. Existing duplicates are collapsed to the earliest
-- row before the unique indexes are created.

DELETE FROM public.partner_commissions a
USING public.partner_commissions b
WHERE a.partner_id = b.partner_id
  AND a.invoice_id = b.invoice_id
  AND a.invoice_id IS NOT NULL
  AND (a.accrued_at > b.accrued_at OR (a.accrued_at = b.accrued_at AND a.id > b.id));

CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_commissions_invoice
  ON public.partner_commissions (partner_id, invoice_id);

DELETE FROM public.referral_events a
USING public.referral_events b
WHERE a.partner_id = b.partner_id
  AND a.referred_organization_id = b.referred_organization_id
  AND a.event_type = b.event_type
  AND a.partner_id IS NOT NULL
  AND a.referred_organization_id IS NOT NULL
  AND (a.occurred_at > b.occurred_at OR (a.occurred_at = b.occurred_at AND a.id > b.id));

CREATE UNIQUE INDEX IF NOT EXISTS uq_referral_events_partner_org_event
  ON public.referral_events (partner_id, referred_organization_id, event_type);

-- Purchased credits are sold as extra capacity beyond a plan's monthly allowance.
-- Only credit-costed meters can draw from the wallet; the reservation path debits
-- credits atomically and still fails closed when the wallet is empty.
UPDATE public.usage_meters
SET allow_overage = true
WHERE credit_cost > 0
  AND feature_key IN ('discovery_runs', 'mutual_intros', 'a2a_requests', 'ai_tasks');
