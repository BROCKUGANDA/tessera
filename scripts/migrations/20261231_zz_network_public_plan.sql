-- Network is a first-class paid tier between Business and Enterprise.
-- The initial seed marked it grandfathered-only; publish it so the public
-- catalog, checkout, and upgrade paths all sell and entitle it.
UPDATE public.plans
SET
  is_public = true,
  active = true,
  name = 'Network',
  description = 'For funds, accelerators, and curated member guilds.',
  sort_order = 3
WHERE key = 'network';
