-- A schedule whose service amount has been fully refunded/settled can legitimately
-- reach a zero remaining deferred pool. The original-creation guard (>0) therefore
-- becomes a non-negative invariant after recognition settlement adjustments.
ALTER TABLE public.revenue_recognition_schedules
  DROP CONSTRAINT IF EXISTS revenue_recognition_schedules_total_deferred_minor_check;
ALTER TABLE public.revenue_recognition_schedules
  ADD CONSTRAINT revenue_recognition_schedules_total_deferred_minor_check CHECK (total_deferred_minor >= 0);
