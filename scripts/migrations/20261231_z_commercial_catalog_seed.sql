-- Initial public catalog. Prices and limits are editable only by creating new
-- plan_versions; these rows are the v1 baseline.

INSERT INTO public.plans (key, name, description, active, is_public, sort_order) VALUES
  ('free', 'Free', 'Discovery workspace for evaluating Tessera privately.', true, true, 0),
  ('professional', 'Pro', 'Individual relationship intelligence and personal agents.', true, true, 1),
  ('team', 'Business', 'Shared relationship intelligence for growing teams.', true, true, 2),
  ('network', 'Network', 'Grandfathered network plan; not sold to new customers.', true, false, 3),
  ('enterprise', 'Enterprise', 'Institutional intelligence infrastructure and custom terms.', true, true, 4)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.plan_versions (id, plan_key, version, monthly_price_usd, annual_discount_percent, included_seats, extra_seat_monthly_usd, max_extra_seats, trial_days, active) VALUES
  ('pv_free_v1', 'free', 1, 0, 0, 1, 0, 0, 0, true),
  ('pv_professional_v1', 'professional', 1, 95, 20, 1, 65, 4, 2, true),
  ('pv_team_v1', 'team', 1, 490, 20, 15, 35, 35, 0, true),
  ('pv_network_v1', 'network', 1, 1400, 20, 50, 28, 150, 0, true),
  ('pv_enterprise_v1', 'enterprise', 1, NULL, 0, 250, 18, 750, 0, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.plan_features (plan_version_id, feature_key, enabled, limit_value, unit) VALUES
  -- Free
  ('pv_free_v1', 'max_seats', true, 1, 'seats'),
  ('pv_free_v1', 'active_standing_intents', true, 1, 'intents'),
  ('pv_free_v1', 'retention_days', true, 30, 'days'),
  ('pv_free_v1', 'active_agents', true, 0, 'agents'),
  ('pv_free_v1', 'discovery_runs', true, 10, 'runs/month'),
  ('pv_free_v1', 'mutual_intros', true, 2, 'intros/month'),
  ('pv_free_v1', 'a2a_requests', true, 0, 'requests/month'),
  ('pv_free_v1', 'ai_tasks', true, 10, 'tasks/month'),
  ('pv_free_v1', 'csvVcardImport', false, NULL, ''),
  ('pv_free_v1', 'apiKeysWebhooks', false, NULL, ''),
  ('pv_free_v1', 'a2aGatewayAllowlist', false, NULL, ''),
  ('pv_free_v1', 'complianceWorkbench', false, NULL, ''),
  ('pv_free_v1', 'oidcSso', false, NULL, ''),
  ('pv_free_v1', 'samlScim', false, NULL, ''),
  ('pv_free_v1', 'curatedSalonsReferrals', false, NULL, ''),
  -- Pro
  ('pv_professional_v1', 'max_seats', true, 5, 'seats'),
  ('pv_professional_v1', 'active_standing_intents', true, 5, 'intents'),
  ('pv_professional_v1', 'retention_days', true, 90, 'days'),
  ('pv_professional_v1', 'active_agents', true, 1, 'agents'),
  ('pv_professional_v1', 'discovery_runs', true, 50, 'runs/month'),
  ('pv_professional_v1', 'mutual_intros', true, 10, 'intros/month'),
  ('pv_professional_v1', 'a2a_requests', true, 0, 'requests/month'),
  ('pv_professional_v1', 'ai_tasks', true, 100, 'tasks/month'),
  ('pv_professional_v1', 'csvVcardImport', false, NULL, ''),
  ('pv_professional_v1', 'apiKeysWebhooks', false, NULL, ''),
  ('pv_professional_v1', 'a2aGatewayAllowlist', false, NULL, ''),
  ('pv_professional_v1', 'complianceWorkbench', false, NULL, ''),
  ('pv_professional_v1', 'oidcSso', false, NULL, ''),
  ('pv_professional_v1', 'samlScim', false, NULL, ''),
  ('pv_professional_v1', 'curatedSalonsReferrals', false, NULL, ''),
  -- Business
  ('pv_team_v1', 'max_seats', true, 50, 'seats'),
  ('pv_team_v1', 'active_standing_intents', true, 40, 'intents'),
  ('pv_team_v1', 'retention_days', true, 365, 'days'),
  ('pv_team_v1', 'active_agents', true, 5, 'agents'),
  ('pv_team_v1', 'discovery_runs', true, 250, 'runs/month'),
  ('pv_team_v1', 'mutual_intros', true, 50, 'intros/month'),
  ('pv_team_v1', 'a2a_requests', true, 250, 'requests/month'),
  ('pv_team_v1', 'ai_tasks', true, 500, 'tasks/month'),
  ('pv_team_v1', 'csvVcardImport', true, NULL, ''),
  ('pv_team_v1', 'apiKeysWebhooks', true, NULL, ''),
  ('pv_team_v1', 'a2aGatewayAllowlist', true, NULL, ''),
  ('pv_team_v1', 'complianceWorkbench', false, NULL, ''),
  ('pv_team_v1', 'oidcSso', false, NULL, ''),
  ('pv_team_v1', 'samlScim', false, NULL, ''),
  ('pv_team_v1', 'curatedSalonsReferrals', false, NULL, ''),
  -- Network (grandfathered)
  ('pv_network_v1', 'max_seats', true, 200, 'seats'),
  ('pv_network_v1', 'active_standing_intents', true, 150, 'intents'),
  ('pv_network_v1', 'retention_days', true, 730, 'days'),
  ('pv_network_v1', 'active_agents', true, 25, 'agents'),
  ('pv_network_v1', 'discovery_runs', true, 1000, 'runs/month'),
  ('pv_network_v1', 'mutual_intros', true, 200, 'intros/month'),
  ('pv_network_v1', 'a2a_requests', true, 1000, 'requests/month'),
  ('pv_network_v1', 'ai_tasks', true, 2000, 'tasks/month'),
  ('pv_network_v1', 'csvVcardImport', true, NULL, ''),
  ('pv_network_v1', 'apiKeysWebhooks', true, NULL, ''),
  ('pv_network_v1', 'a2aGatewayAllowlist', true, NULL, ''),
  ('pv_network_v1', 'complianceWorkbench', true, NULL, ''),
  ('pv_network_v1', 'oidcSso', true, NULL, ''),
  ('pv_network_v1', 'samlScim', false, NULL, ''),
  ('pv_network_v1', 'curatedSalonsReferrals', true, NULL, ''),
  -- Enterprise (custom values can be overridden per contract)
  ('pv_enterprise_v1', 'max_seats', true, 1000, 'seats'),
  ('pv_enterprise_v1', 'active_standing_intents', true, NULL, 'intents'),
  ('pv_enterprise_v1', 'retention_days', true, 3653, 'days'),
  ('pv_enterprise_v1', 'active_agents', true, 50, 'agents'),
  ('pv_enterprise_v1', 'discovery_runs', true, 5000, 'runs/month'),
  ('pv_enterprise_v1', 'mutual_intros', true, 1000, 'intros/month'),
  ('pv_enterprise_v1', 'a2a_requests', true, 5000, 'requests/month'),
  ('pv_enterprise_v1', 'ai_tasks', true, 10000, 'tasks/month'),
  ('pv_enterprise_v1', 'csvVcardImport', true, NULL, ''),
  ('pv_enterprise_v1', 'apiKeysWebhooks', true, NULL, ''),
  ('pv_enterprise_v1', 'a2aGatewayAllowlist', true, NULL, ''),
  ('pv_enterprise_v1', 'complianceWorkbench', true, NULL, ''),
  ('pv_enterprise_v1', 'oidcSso', true, NULL, ''),
  ('pv_enterprise_v1', 'samlScim', true, NULL, ''),
  ('pv_enterprise_v1', 'curatedSalonsReferrals', true, NULL, '')
ON CONFLICT (plan_version_id, feature_key) DO NOTHING;

INSERT INTO public.usage_meters (feature_key, unit, credit_cost, overage_price_minor, allow_overage, active) VALUES
  ('active_agents', 'agents', 0, 0, false, true),
  ('discovery_runs', 'runs', 1, 0, false, true),
  ('mutual_intros', 'intros', 1, 0, false, true),
  ('a2a_requests', 'requests', 1, 0, false, true),
  ('ai_tasks', 'tasks', 1, 0, false, true),
  ('api_requests', 'requests', 0, 0, false, true)
ON CONFLICT (feature_key) DO NOTHING;

INSERT INTO public.currency_rates (currency, rate_from_usd, minor_factor, provider_supported, active) VALUES
  ('USD', 1, 100, true, true),
  ('NGN', 1580, 100, true, true),
  ('GHS', 15.2, 100, true, true),
  ('KES', 129, 100, true, true),
  ('ZAR', 18.4, 100, true, true),
  ('GBP', 0.79, 100, false, true),
  ('EUR', 0.93, 100, false, true)
ON CONFLICT (currency) DO NOTHING;
