# Tessera — Project Index

Generated: 2027-01-01T06:28:40.495Z

## Summary

- Routes: 327
- Tables: 145 (7 schema-only)
- Domain modules: 27
- Service modules: 47
- Pages: 28
- Tests: 76
- Migrations: 48

## NPM scripts

- `dev`: `tsx server.ts`
- `start`: `tsx server.ts`
- `build`: `node scripts/build.mjs`
- `build:client`: `node scripts/build.mjs --client`
- `build:ssr`: `node scripts/build.mjs --ssr`
- `preview`: `vite preview`
- `verify:ssr`: `node scripts/verify-ssr.mjs`
- `clean`: `rm -rf dist server.js`
- `lint`: `tsc --noEmit`
- `test`: `npx --yes tsx --test --test-concurrency=1 src/domain/commercial/subscriptionState.test.ts src/domain/commercial/tax.test.ts src/domain/commercial/proration.test.ts src/domain/domain.test.ts src/domain/agentTaskRetry.test.ts src/domain/edgeFallbacks.test.ts src/domain/mfaTotp.test.ts src/domain/commercialOps.test.ts src/domain/adversarialPrivacy.test.ts src/domain/secretRotation.test.ts src/domain/entitlements.test.ts src/domain/securityGuards.test.ts src/seo/site.test.ts src/server/config.test.ts src/server/middleware/rateLimit.test.ts src/server/middleware/rateLimit.store.test.ts src/server/middleware/rateLimit.postgres.test.ts src/server/services/adminBootstrap.test.ts src/server/services/a2aOauth.test.ts src/server/services/apiKeyOwner.test.ts src/server/services/contactImport.test.ts src/server/services/email.test.ts src/server/services/emailOutbox.test.ts src/server/services/emailOutbox.db.test.ts src/server/services/emailOutbox.integration.test.ts src/server/services/localAuth.test.ts src/server/services/piiFieldEncryption.test.ts src/server/services/betterAuthTokenProtection.test.ts src/server/services/passkeyEnrollment.test.ts src/server/services/lockout.test.ts src/server/services/mfaChallenge.store.test.ts src/server/services/securityStateMaintenance.test.ts scripts/migration-baseline.test.mjs scripts/csv-escape.test.mjs scripts/release-version.test.mjs scripts/oci-publish.test.mjs scripts/paystack-certify.test.mjs src/server/services/entitlements.seats.test.ts scripts/check-secrets.test.mjs src/server/services/commercial/usageLedger.db.test.ts src/server/services/commercial/businessModules.db.test.ts src/server/services/commercial/financialCorrections.db.test.ts src/server/services/commercial/creditsConsumption.db.test.ts src/server/services/commercial/creditBudgets.db.test.ts src/server/services/commercial/marketplaceFulfilment.db.test.ts src/server/services/commercial/marketplaceConnector.test.ts src/server/services/commercial/marketplaceConnector.db.test.ts src/server/services/commercial/commercialUniqueKeys.db.test.ts src/server/services/commercial/autoTopup.db.test.ts src/server/services/commercial/analyticsWindow.db.test.ts src/server/services/commercial/subscriptionMovements.db.test.ts src/server/services/commercial/lifecycleDunning.db.test.ts src/server/services/commercial/subscriptionFees.db.test.ts src/server/services/commercial/recognitionSettlement.db.test.ts src/server/services/commercial/creditRecognition.db.test.ts src/server/services/commercial/cohortSnapshots.test.ts src/server/services/commercial/cohortSnapshots.db.test.ts src/server/services/commercial/refundPolicy.test.ts src/server/services/commercial/reconciliationOps.test.ts src/server/services/commercial/reconciliationOps.db.test.ts src/server/services/commercial/reconciliationRuns.db.test.ts src/server/routes/localAuth.signup.test.ts src/server/routes/contactImport.suppression.db.test.ts src/server/routes/commercialAdmin.test.ts src/server/routes/commercialAdmin.creditNotes.db.test.ts src/server/middleware/adminGate.test.ts src/server/middleware/safeRouter.test.ts src/server/pagination.test.ts src/server/services/retry.test.ts src/server/services/agentTaskRetry.consumer.test.ts src/server/services/backgroundLeader.test.ts src/server/services/mcpLayer.budget.test.ts src/lib/firebase.test.ts src/server/cookies.test.ts src/lib/chunkLoadRecovery.test.ts src/server/staticAssets.test.ts src/server/services/commercial/catalog.test.ts src/domain/supportAccess.test.ts src/server/routes/supportAccess.db.test.ts src/domain/intelligenceEngines.test.ts src/server/routes/intelligence.db.test.ts`
- `lifecycle:run`: `npx --yes tsx scripts/run-lifecycle.ts`
- `db:migrate`: `node scripts/migrate.mjs`
- `db:apply-rls`: `node scripts/apply-rls.mjs`
- `db:verify-rls`: `node scripts/verify-rls.mjs`
- `secrets:reencrypt`: `npx --yes tsx scripts/reencrypt-secrets.ts`
- `finance:reconcile`: `npx --yes tsx scripts/reconcile-paystack.ts`
- `certify:paystack`: `node scripts/paystack-certify.mjs`
- `release:version`: `node scripts/release-version.mjs`
- `finance:export`: `npx --yes tsx scripts/finance-export.ts`
- `slo:report`: `node scripts/slo-report.mjs`
- `smoke:prod`: `node scripts/smoke-prod.mjs`
- `smoke:views`: `node scripts/smoke-views.mjs`
- `verify:dsar-e2e`: `npx --yes tsx scripts/verify-dsar-e2e.ts`
- `verify:commercial`: `npx --yes tsx scripts/verify-commercial-e2e.ts`
- `perf:lighthouse`: `node scripts/lighthouse-audit.mjs`
- `security:scan`: `node scripts/check-secrets.mjs`
- `sbom`: `npm sbom --omit=dev --sbom-format=cyclonedx > docs/commercial-readiness/evidence/engineering/sbom.cdx.json`
- `check`: `npm run lint && npm test && npm run build`
- `index:project`: `node scripts/project-index.mjs`

## Schema-only tables

- `agent_tool_calls` (`agentToolCalls`) — 3 reference(s)
- `auth_lockout_records` (`authLockoutRecords`) — 1 reference(s)
- `better_auth_verification` (`betterAuthVerifications`) — 2 reference(s)
- `mfa_challenge_consumed` (`mfaChallengeConsumed`) — 1 reference(s)
- `rate_limit_buckets` (`rateLimitBuckets`) — 1 reference(s)
- `service_health_samples` (`serviceHealthSamples`) — 3 reference(s)
- `totp_step_watermarks` (`totpStepWatermarks`) — 1 reference(s)

## Domain modules

- `src/domain/agentTaskRetryPolicy.ts`
- `src/domain/aiPricing.ts`
- `src/domain/backoff.ts`
- `src/domain/billingAndTools.ts`
- `src/domain/discoveryModes.ts`
- `src/domain/edgeFallbacks.ts`
- `src/domain/entitlements.ts`
- `src/domain/financeReconciliation.ts`
- `src/domain/graphEngine.ts`
- `src/domain/healthAlert.ts`
- `src/domain/identifyUrl.ts`
- `src/domain/intentValidator.ts`
- `src/domain/introductionStateMachine.ts`
- `src/domain/matchEngine.ts`
- `src/domain/matchQuality.ts`
- `src/domain/mfaTotp.ts`
- `src/domain/policyEngine.ts`
- `src/domain/rankingEngine.ts`
- `src/domain/rankingStructures.ts`
- `src/domain/refundPolicy.ts`
- `src/domain/relationshipEngine.ts`
- `src/domain/securityGuards.ts`
- `src/domain/signupIntent.ts`
- `src/domain/signupRoles.ts`
- `src/domain/subscriptionAccess.ts`
- `src/domain/supportSla.ts`
- `src/domain/textSimilarity.ts`

## Service modules

- `src/server/services/a2aGateway.ts`
- `src/server/services/a2aOauth.ts`
- `src/server/services/abuse.ts`
- `src/server/services/adminBootstrap.ts`
- `src/server/services/agentRegistry.ts`
- `src/server/services/agentTaskRetry.ts`
- `src/server/services/ai.ts`
- `src/server/services/apiKeyOwner.ts`
- `src/server/services/audit.ts`
- `src/server/services/backgroundLeader.ts`
- `src/server/services/betterAuthPassword.ts`
- `src/server/services/betterAuthTokenProtection.ts`
- `src/server/services/contactImport.ts`
- `src/server/services/email.ts`
- `src/server/services/emailOutbox.ts`
- `src/server/services/emailTransport.ts`
- `src/server/services/emailVerificationCodes.ts`
- `src/server/services/entitlements.ts`
- `src/server/services/fieldEncryption.ts`
- `src/server/services/healthMonitor.ts`
- `src/server/services/lifecycle.ts`
- `src/server/services/localAuth.ts`
- `src/server/services/lockout.ts`
- `src/server/services/matchAnalytics.ts`
- `src/server/services/mcpLayer.ts`
- `src/server/services/mfaChallenge.ts`
- `src/server/services/mfaSecrets.ts`
- `src/server/services/mfaStepUp.ts`
- `src/server/services/notifications.ts`
- `src/server/services/openapi.ts`
- `src/server/services/passkeyEnrollment.ts`
- `src/server/services/passwordCredentials.ts`
- `src/server/services/paystack.ts`
- `src/server/services/piiFieldEncryption.ts`
- `src/server/services/portfolios.ts`
- `src/server/services/ranking.ts`
- `src/server/services/referral.ts`
- `src/server/services/relationshipGraph.ts`
- `src/server/services/retry.ts`
- `src/server/services/search.ts`
- `src/server/services/secretReencryption.ts`
- `src/server/services/securityStateMaintenance.ts`
- `src/server/services/sessionJwt.ts`
- `src/server/services/subscriptionGate.ts`
- `src/server/services/supportAccess.ts`
- `src/server/services/webhookDispatcher.ts`
- `src/server/services/webhookSecrets.ts`

## Pages

- `src/pages/app/AgentControlPage.tsx`
- `src/pages/app/AnalyticsPage.tsx`
- `src/pages/app/DiscoverPage.tsx`
- `src/pages/app/ExtensionsPage.tsx`
- `src/pages/app/HomeDashboard.tsx`
- `src/pages/app/IntegrationsPage.tsx`
- `src/pages/app/IntentionsPage.tsx`
- `src/pages/app/IntroductionsPage.tsx`
- `src/pages/app/MatchesPage.tsx`
- `src/pages/app/NetworkPage.tsx`
- `src/pages/app/NotificationsSettingsPage.tsx`
- `src/pages/app/PortfoliosPage.tsx`
- `src/pages/app/PrivacyPage.tsx`
- `src/pages/app/ProfilePage.tsx`
- `src/pages/app/RelationshipsPage.tsx`
- `src/pages/app/WorkspaceHubsPage.tsx`
- `src/pages/auth/AuthPages.tsx`
- `src/pages/auth/OnboardingPage.tsx`
- `src/pages/org/BillingSettingsPage.tsx`
- `src/pages/org/CheckoutPage.tsx`
- `src/pages/org/OrgEnterpriseTabs.tsx`
- `src/pages/org/OrgWorkspacePage.tsx`
- `src/pages/platform/CommercialAdminPage.tsx`
- `src/pages/platform/PlatformOpsPage.tsx`
- `src/pages/public/ContactPage.tsx`
- `src/pages/public/HomePage.tsx`
- `src/pages/public/PublicExtrasPage.tsx`
- `src/pages/public/SubPages.tsx`

## Migrations

- `scripts/migrations/20261219_000000_baseline_schema.sql`
- `scripts/migrations/20261222_billing_adjustments_health_samples.sql`
- `scripts/migrations/20261222_local_password_auth.sql`
- `scripts/migrations/20261222_webauthn_challenges.sql`
- `scripts/migrations/20261226_password_reset_single_use.sql`
- `scripts/migrations/20261226_users_email_unique.sql`
- `scripts/migrations/20261226_webhook_secret_rotation_grace.sql`
- `scripts/migrations/20261227_ai_cost_events.sql`
- `scripts/migrations/20261227_audit_expected_count.sql`
- `scripts/migrations/20261227_contact_requests_tenant_column.sql`
- `scripts/migrations/20261227_trial_two_day_columns.sql`
- `scripts/migrations/20261227_webhook_retry_queue.sql`
- `scripts/migrations/20261231_commercial_core.sql`
- `scripts/migrations/20261231_commercial_expansion.sql`
- `scripts/migrations/20261231_commercial_ledger.sql`
- `scripts/migrations/20261231_shared_runtime_state.sql`
- `scripts/migrations/20261231_usage_unique_period.sql`
- `scripts/migrations/20261231_z_commercial_catalog_seed.sql`
- `scripts/migrations/20261231_zz_network_public_plan.sql`
- `scripts/migrations/20270101_commercial_business_modules.sql`
- `scripts/migrations/20270102_commercial_integrity.sql`
- `scripts/migrations/20270103_financial_corrections.sql`
- `scripts/migrations/20270104_invoice_payment_link.sql`
- `scripts/migrations/20270105_credit_note_immutability.sql`
- `scripts/migrations/20270106_billing_adjustment_provider_object.sql`
- `scripts/migrations/20270107_finance_reconciliation.sql`
- `scripts/migrations/20270108_credit_allocation_enforcement.sql`
- `scripts/migrations/20270109_marketplace_fulfilment.sql`
- `scripts/migrations/20270110_commercial_business_key_uniqueness.sql`
- `scripts/migrations/20270111_credit_auto_topup.sql`
- `scripts/migrations/20270112_auto_topup_resolution.sql`
- `scripts/migrations/20270113_subscription_movements.sql`
- `scripts/migrations/20270114_paystack_fee_evidence.sql`
- `scripts/migrations/20270115_auto_topup_fee_evidence.sql`
- `scripts/migrations/20270116_provider_reconciliation_runs.sql`
- `scripts/migrations/20270117_revenue_recognition.sql`
- `scripts/migrations/20270118_credit_note_recognition_allocation.sql`
- `scripts/migrations/20270119_schedule_zero_after_full_refund.sql`
- `scripts/migrations/20270120_credit_recognition_schedules.sql`
- `scripts/migrations/20270121_customer_cohort_snapshots.sql`
- `scripts/migrations/20270122_manual_invoice_service_periods.sql`
- `scripts/migrations/20270123_credit_note_allocation_policy.sql`
- `scripts/migrations/20270124_better_auth_core.sql`
- `scripts/migrations/20270125_marketplace_connector_fulfilment.sql`
- `scripts/migrations/20270126_at_rest_credentials.sql`
- `scripts/migrations/20270127_email_verification_codes.sql`
- `scripts/migrations/20270128_support_access_grants.sql`
- `scripts/migrations/20270129_intelligence_engines.sql`

## Route inventory

| Method | Path | File |
|---|---|---|
| GET | `/org/audit` | `src/server/routes/admin.ts` |
| POST | `/org/audit/verify` | `src/server/routes/admin.ts` |
| POST | `/org/billing/plan` | `src/server/routes/admin.ts` |
| POST | `/org/deletion/cancel` | `src/server/routes/admin.ts` |
| POST | `/org/deletion/request` | `src/server/routes/admin.ts` |
| GET | `/org/export` | `src/server/routes/admin.ts` |
| GET | `/org/overview` | `src/server/routes/admin.ts` |
| PATCH | `/org/policies` | `src/server/routes/admin.ts` |
| GET | `/org/procurement` | `src/server/routes/admin.ts` |
| POST | `/org/procurement/cost-centers` | `src/server/routes/admin.ts` |
| POST | `/org/procurement/purchase-orders` | `src/server/routes/admin.ts` |
| POST | `/org/procurement/spending-approvals` | `src/server/routes/admin.ts` |
| PATCH | `/org/procurement/spending-approvals/:id` | `src/server/routes/admin.ts` |
| POST | `/org/procurement/white-label-licenses` | `src/server/routes/admin.ts` |
| POST | `/org/procurement/workspace-licenses` | `src/server/routes/admin.ts` |
| GET | `/org/support` | `src/server/routes/admin.ts` |
| POST | `/org/support` | `src/server/routes/admin.ts` |
| POST | `/org/teams` | `src/server/routes/admin.ts` |
| PATCH | `/platform/compliance-requests/:id` | `src/server/routes/admin.ts` |
| PATCH | `/platform/contact-requests/:id` | `src/server/routes/admin.ts` |
| GET | `/platform/costs` | `src/server/routes/admin.ts` |
| PATCH | `/platform/flags/:id` | `src/server/routes/admin.ts` |
| GET | `/platform/metrics` | `src/server/routes/admin.ts` |
| GET | `/platform/overview` | `src/server/routes/admin.ts` |
| PATCH | `/platform/support/:id` | `src/server/routes/admin.ts` |
| POST | `/a2a/discover` | `src/server/routes/agents.ts` |
| GET | `/a2a/remote-agents` | `src/server/routes/agents.ts` |
| POST | `/a2a/remote-agents` | `src/server/routes/agents.ts` |
| POST | `/a2a/remote-agents/:id/trust` | `src/server/routes/agents.ts` |
| GET | `/agents` | `src/server/routes/agents.ts` |
| PATCH | `/agents/:id` | `src/server/routes/agents.ts` |
| POST | `/agents/:id/capabilities` | `src/server/routes/agents.ts` |
| GET | `/agents/:id/versions` | `src/server/routes/agents.ts` |
| POST | `/agents/:id/versions` | `src/server/routes/agents.ts` |
| PATCH | `/agents/authorizations/:authId` | `src/server/routes/agents.ts` |
| PATCH | `/agents/capabilities/:capabilityId` | `src/server/routes/agents.ts` |
| DELETE | `/agents/memories/:id` | `src/server/routes/agents.ts` |
| GET | `/agents/memories/:id` | `src/server/routes/agents.ts` |
| POST | `/agents/tasks/:id/cancel` | `src/server/routes/agents.ts` |
| GET | `/integrations` | `src/server/routes/agents.ts` |
| DELETE | `/integrations/:providerKey` | `src/server/routes/agents.ts` |
| POST | `/integrations/:providerKey/configure` | `src/server/routes/agents.ts` |
| POST | `/integrations/:providerKey/sync` | `src/server/routes/agents.ts` |
| POST | `/mcp/execute` | `src/server/routes/agents.ts` |
| GET | `/mcp/tools` | `src/server/routes/agents.ts` |
| POST | `/privacy/account/deletion-cancel` | `src/server/routes/agents.ts` |
| POST | `/privacy/account/deletion-request` | `src/server/routes/agents.ts` |
| POST | `/privacy/blocks` | `src/server/routes/agents.ts` |
| DELETE | `/privacy/blocks/:id` | `src/server/routes/agents.ts` |
| POST | `/privacy/consents/:id/revoke` | `src/server/routes/agents.ts` |
| GET | `/privacy/export` | `src/server/routes/agents.ts` |
| GET | `/privacy/overview` | `src/server/routes/agents.ts` |
| POST | `/billing/checkout/initialize` | `src/server/routes/billing.ts` |
| POST | `/billing/checkout/sandbox-complete` | `src/server/routes/billing.ts` |
| POST | `/billing/checkout/verify` | `src/server/routes/billing.ts` |
| GET | `/billing/credits` | `src/server/routes/billing.ts` |
| GET | `/billing/credits/auto-topup` | `src/server/routes/billing.ts` |
| PUT | `/billing/credits/auto-topup` | `src/server/routes/billing.ts` |
| POST | `/billing/credits/packages/:id/checkout` | `src/server/routes/billing.ts` |
| GET | `/billing/invoices` | `src/server/routes/billing.ts` |
| GET | `/billing/invoices/:id` | `src/server/routes/billing.ts` |
| GET | `/billing/invoices/:id/pdf` | `src/server/routes/billing.ts` |
| POST | `/billing/invoices/:id/refund` | `src/server/routes/billing.ts` |
| GET | `/billing/marketplace` | `src/server/routes/billing.ts` |
| POST | `/billing/marketplace/listings/:id/checkout` | `src/server/routes/billing.ts` |
| GET | `/billing/marketplace/purchases` | `src/server/routes/billing.ts` |
| POST | `/billing/marketplace/purchases/sandbox-complete` | `src/server/routes/billing.ts` |
| GET | `/billing/overview` | `src/server/routes/billing.ts` |
| GET | `/billing/payment-methods` | `src/server/routes/billing.ts` |
| DELETE | `/billing/payment-methods/:id` | `src/server/routes/billing.ts` |
| PATCH | `/billing/payment-methods/:id/default` | `src/server/routes/billing.ts` |
| PUT | `/billing/profile` | `src/server/routes/billing.ts` |
| POST | `/billing/quote` | `src/server/routes/billing.ts` |
| POST | `/billing/seats/purchase` | `src/server/routes/billing.ts` |
| POST | `/billing/subscription/cancel` | `src/server/routes/billing.ts` |
| POST | `/billing/subscription/resume` | `src/server/routes/billing.ts` |
| GET | `/org/billing/credits/allocations` | `src/server/routes/billing.ts` |
| POST | `/org/billing/credits/allocations` | `src/server/routes/billing.ts` |
| GET | `/org/abuse-reports` | `src/server/routes/business.ts` |
| POST | `/org/abuse-reports` | `src/server/routes/business.ts` |
| GET | `/platform/abuse-reports` | `src/server/routes/business.ts` |
| PATCH | `/platform/abuse-reports/:id` | `src/server/routes/business.ts` |
| GET | `/portfolios` | `src/server/routes/business.ts` |
| POST | `/portfolios` | `src/server/routes/business.ts` |
| DELETE | `/portfolios/:id` | `src/server/routes/business.ts` |
| PATCH | `/portfolios/:id` | `src/server/routes/business.ts` |
| GET | `/portfolios/:id/coverage` | `src/server/routes/business.ts` |
| POST | `/portfolios/:id/items` | `src/server/routes/business.ts` |
| DELETE | `/portfolios/:id/items/:itemId` | `src/server/routes/business.ts` |
| POST | `/platform/commercial/acquisition-costs` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/addons` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/addons/:key` | `src/server/routes/commercialAdmin.ts` |
| GET | `/platform/commercial/analytics` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/auto-topup/attempts/:id/resolve` | `src/server/routes/commercialAdmin.ts` |
| GET | `/platform/commercial/cancellations` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/contracts` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/contracts/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/cost-centers` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/cost-centers/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/coupons` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/credit-grants` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/credit-packages` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/credit-packages/:id` | `src/server/routes/commercialAdmin.ts` |
| PUT | `/platform/commercial/currencies/:code` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/finance-resolutions` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/finance-resolutions/:id/decision` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/health/recompute` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/invoices/:id/credit-notes` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/invoices/:id/refund` | `src/server/routes/commercialAdmin.ts` |
| GET | `/platform/commercial/lifecycle-campaigns` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/lifecycle-campaigns` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/lifecycle-campaigns/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/marketplace/listings` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/marketplace/listings/:id/approve` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/marketplace/purchases/:id` | `src/server/routes/commercialAdmin.ts` |
| GET | `/platform/commercial/overview` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/partners` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/partners/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/partners/:id/commissions` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/partners/:id/payouts` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/plans/:key` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/plans/:key/versions` | `src/server/routes/commercialAdmin.ts` |
| GET | `/platform/commercial/pricing-rules` | `src/server/routes/commercialAdmin.ts` |
| PUT | `/platform/commercial/pricing-rules/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/purchase-orders` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/purchase-orders/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/spending-approvals` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/spending-approvals/:id` | `src/server/routes/commercialAdmin.ts` |
| PUT | `/platform/commercial/tax/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/white-label-licenses` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/white-label-licenses/:id` | `src/server/routes/commercialAdmin.ts` |
| POST | `/platform/commercial/workspace-licenses` | `src/server/routes/commercialAdmin.ts` |
| PATCH | `/platform/commercial/workspace-licenses/:id` | `src/server/routes/commercialAdmin.ts` |
| GET | `/analytics` | `src/server/routes/core.ts` |
| POST | `/auth/logout` | `src/server/routes/core.ts` |
| GET | `/home` | `src/server/routes/core.ts` |
| POST | `/home/summary` | `src/server/routes/core.ts` |
| GET | `/intents` | `src/server/routes/core.ts` |
| POST | `/intents` | `src/server/routes/core.ts` |
| DELETE | `/intents/:id` | `src/server/routes/core.ts` |
| PATCH | `/intents/:id` | `src/server/routes/core.ts` |
| POST | `/intents/extract` | `src/server/routes/core.ts` |
| GET | `/me` | `src/server/routes/core.ts` |
| POST | `/me/onboarding` | `src/server/routes/core.ts` |
| POST | `/me/profile` | `src/server/routes/core.ts` |
| POST | `/me/verify-email/resend` | `src/server/routes/core.ts` |
| GET | `/notifications` | `src/server/routes/core.ts` |
| POST | `/notifications/:id/read` | `src/server/routes/core.ts` |
| GET | `/offers` | `src/server/routes/core.ts` |
| POST | `/offers` | `src/server/routes/core.ts` |
| DELETE | `/offers/:id` | `src/server/routes/core.ts` |
| GET | `/opportunities` | `src/server/routes/core.ts` |
| POST | `/opportunities` | `src/server/routes/core.ts` |
| DELETE | `/opportunities/:id` | `src/server/routes/core.ts` |
| PATCH | `/opportunities/:id` | `src/server/routes/core.ts` |
| GET | `/relationships` | `src/server/routes/core.ts` |
| PATCH | `/relationships/:id` | `src/server/routes/core.ts` |
| PATCH | `/settings/notifications` | `src/server/routes/core.ts` |
| GET | `/discover` | `src/server/routes/discovery.ts` |
| POST | `/discover/run` | `src/server/routes/discovery.ts` |
| GET | `/matches` | `src/server/routes/discovery.ts` |
| POST | `/matches/:id/explain` | `src/server/routes/discovery.ts` |
| POST | `/matches/:id/feedback` | `src/server/routes/discovery.ts` |
| GET | `/matches/analytics` | `src/server/routes/discovery.ts` |
| GET | `/network` | `src/server/routes/discovery.ts` |
| GET | `/network/insights` | `src/server/routes/discovery.ts` |
| GET | `/network/paths/:personId` | `src/server/routes/discovery.ts` |
| POST | `/compliance/requests` | `src/server/routes/enterprise.ts` |
| GET | `/exports/contacts-template.csv` | `src/server/routes/enterprise.ts` |
| GET | `/exports/contacts.csv` | `src/server/routes/enterprise.ts` |
| GET | `/Groups` | `src/server/routes/enterprise.ts` |
| POST | `/Groups` | `src/server/routes/enterprise.ts` |
| GET | `/Groups/:id` | `src/server/routes/enterprise.ts` |
| POST | `/imports/contacts` | `src/server/routes/enterprise.ts` |
| GET | `/integrations/:providerKey/oauth-url` | `src/server/routes/enterprise.ts` |
| GET | `/integrations/readiness` | `src/server/routes/enterprise.ts` |
| PATCH | `/integrations/scopes/:scopeId` | `src/server/routes/enterprise.ts` |
| POST | `/invitations/:token/accept` | `src/server/routes/enterprise.ts` |
| POST | `/org/api-keys` | `src/server/routes/enterprise.ts` |
| DELETE | `/org/api-keys/:id` | `src/server/routes/enterprise.ts` |
| GET | `/org/audit/export` | `src/server/routes/enterprise.ts` |
| GET | `/org/compliance` | `src/server/routes/enterprise.ts` |
| PATCH | `/org/compliance/controls/:id` | `src/server/routes/enterprise.ts` |
| GET | `/org/compliance/questionnaire` | `src/server/routes/enterprise.ts` |
| PATCH | `/org/compliance/requests/:id` | `src/server/routes/enterprise.ts` |
| GET | `/org/developers` | `src/server/routes/enterprise.ts` |
| POST | `/org/domain/verify` | `src/server/routes/enterprise.ts` |
| GET | `/org/invitations` | `src/server/routes/enterprise.ts` |
| POST | `/org/invitations` | `src/server/routes/enterprise.ts` |
| DELETE | `/org/invitations/:id` | `src/server/routes/enterprise.ts` |
| GET | `/org/members` | `src/server/routes/enterprise.ts` |
| PATCH | `/org/members/:memberId` | `src/server/routes/enterprise.ts` |
| GET | `/org/scim` | `src/server/routes/enterprise.ts` |
| POST | `/org/scim/tokens` | `src/server/routes/enterprise.ts` |
| DELETE | `/org/scim/tokens/:id` | `src/server/routes/enterprise.ts` |
| GET | `/org/sso` | `src/server/routes/enterprise.ts` |
| PATCH | `/org/sso` | `src/server/routes/enterprise.ts` |
| GET | `/org/sso/metadata.xml` | `src/server/routes/enterprise.ts` |
| GET | `/org/suppressions` | `src/server/routes/enterprise.ts` |
| POST | `/org/suppressions` | `src/server/routes/enterprise.ts` |
| DELETE | `/org/suppressions/:id` | `src/server/routes/enterprise.ts` |
| POST | `/org/webhooks` | `src/server/routes/enterprise.ts` |
| DELETE | `/org/webhooks/:id` | `src/server/routes/enterprise.ts` |
| PATCH | `/org/webhooks/:id` | `src/server/routes/enterprise.ts` |
| POST | `/org/webhooks/:id/rotate-secret` | `src/server/routes/enterprise.ts` |
| POST | `/org/webhooks/:id/test` | `src/server/routes/enterprise.ts` |
| GET | `/Users` | `src/server/routes/enterprise.ts` |
| POST | `/Users` | `src/server/routes/enterprise.ts` |
| DELETE | `/Users/:id` | `src/server/routes/enterprise.ts` |
| GET | `/Users/:id` | `src/server/routes/enterprise.ts` |
| PATCH | `/Users/:id` | `src/server/routes/enterprise.ts` |
| PUT | `/Users/:id` | `src/server/routes/enterprise.ts` |
| GET | `/extensions/activity` | `src/server/routes/extensions.ts` |
| GET | `/extensions/audit-summary` | `src/server/routes/extensions.ts` |
| GET | `/extensions/audit-verify` | `src/server/routes/extensions.ts` |
| POST | `/extensions/batch` | `src/server/routes/extensions.ts` |
| GET | `/extensions/bulk-export` | `src/server/routes/extensions.ts` |
| GET | `/extensions/capabilities` | `src/server/routes/extensions.ts` |
| GET | `/extensions/consent-count` | `src/server/routes/extensions.ts` |
| GET | `/extensions/discovery-history` | `src/server/routes/extensions.ts` |
| POST | `/extensions/email-test` | `src/server/routes/extensions.ts` |
| GET | `/extensions/export-meta` | `src/server/routes/extensions.ts` |
| GET | `/extensions/favorites` | `src/server/routes/extensions.ts` |
| POST | `/extensions/favorites` | `src/server/routes/extensions.ts` |
| POST | `/extensions/feature-flag` | `src/server/routes/extensions.ts` |
| POST | `/extensions/feedback` | `src/server/routes/extensions.ts` |
| GET | `/extensions/health-score` | `src/server/routes/extensions.ts` |
| GET | `/extensions/invoices` | `src/server/routes/extensions.ts` |
| GET | `/extensions/match-feedback-summary` | `src/server/routes/extensions.ts` |
| GET | `/extensions/notification-digest` | `src/server/routes/extensions.ts` |
| GET | `/extensions/notification-prefs` | `src/server/routes/extensions.ts` |
| POST | `/extensions/notification-prefs` | `src/server/routes/extensions.ts` |
| GET | `/extensions/onboarding-status` | `src/server/routes/extensions.ts` |
| GET | `/extensions/recommendations` | `src/server/routes/extensions.ts` |
| GET | `/extensions/relationship-health` | `src/server/routes/extensions.ts` |
| GET | `/extensions/saved-views` | `src/server/routes/extensions.ts` |
| POST | `/extensions/saved-views` | `src/server/routes/extensions.ts` |
| GET | `/extensions/search` | `src/server/routes/extensions.ts` |
| GET | `/extensions/search-suggestions` | `src/server/routes/extensions.ts` |
| GET | `/extensions/subscription-summary` | `src/server/routes/extensions.ts` |
| POST | `/extensions/support-case` | `src/server/routes/extensions.ts` |
| GET | `/extensions/tenant-insights` | `src/server/routes/extensions.ts` |
| GET | `/extensions/tenant-settings` | `src/server/routes/extensions.ts` |
| GET | `/extensions/usage-summary` | `src/server/routes/extensions.ts` |
| GET | `/introductions` | `src/server/routes/introductions.ts` |
| POST | `/introductions` | `src/server/routes/introductions.ts` |
| GET | `/introductions/:id` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/approve` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/block` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/brief` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/cancel` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/contact-share` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/decline` | `src/server/routes/introductions.ts` |
| PATCH | `/introductions/:id/edit` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/fail` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/feedback` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/messages` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/schedule` | `src/server/routes/introductions.ts` |
| POST | `/introductions/:id/withdraw` | `src/server/routes/introductions.ts` |
| POST | `/forgot-password` | `src/server/routes/localAuth.ts` |
| POST | `/reset-password` | `src/server/routes/localAuth.ts` |
| POST | `/sign-in` | `src/server/routes/localAuth.ts` |
| POST | `/sign-up` | `src/server/routes/localAuth.ts` |
| POST | `/verify-email` | `src/server/routes/localAuth.ts` |
| POST | `/verify-email/code` | `src/server/routes/localAuth.ts` |
| POST | `/verify-email/resend` | `src/server/routes/localAuth.ts` |
| POST | `/me/mfa/disable` | `src/server/routes/mfa.ts` |
| POST | `/me/mfa/enroll` | `src/server/routes/mfa.ts` |
| POST | `/me/mfa/enroll/cancel` | `src/server/routes/mfa.ts` |
| GET | `/me/mfa/status` | `src/server/routes/mfa.ts` |
| POST | `/me/mfa/verify` | `src/server/routes/mfa.ts` |
| GET | `/integrations/:providerKey/callback` | `src/server/routes/oauthCallback.ts` |
| POST | `/auth/passkeys/options` | `src/server/routes/passkeys.ts` |
| POST | `/auth/passkeys/verify` | `src/server/routes/passkeys.ts` |
| GET | `/me/passkeys` | `src/server/routes/passkeys.ts` |
| DELETE | `/me/passkeys/:id` | `src/server/routes/passkeys.ts` |
| POST | `/me/passkeys/register/options` | `src/server/routes/passkeys.ts` |
| POST | `/me/passkeys/register/verify` | `src/server/routes/passkeys.ts` |
| POST | `/acs/:orgId` | `src/server/routes/saml.ts` |
| GET | `/metadata/:orgId` | `src/server/routes/saml.ts` |
| GET | `/org/support-access` | `src/server/routes/supportAccess.ts` |
| POST | `/org/support-access/:id/decision` | `src/server/routes/supportAccess.ts` |
| GET | `/platform/support-access/grants` | `src/server/routes/supportAccess.ts` |
| POST | `/platform/support-access/grants/:id/post-review` | `src/server/routes/supportAccess.ts` |
| POST | `/platform/support-access/grants/:id/revoke` | `src/server/routes/supportAccess.ts` |
| GET | `/platform/support-access/orgs/:organizationId/context` | `src/server/routes/supportAccess.ts` |
| POST | `/platform/support-access/orgs/:organizationId/notes` | `src/server/routes/supportAccess.ts` |
| POST | `/platform/support-access/requests` | `src/server/routes/supportAccess.ts` |
| POST | `/platform/support-access/requests/:id/approve` | `src/server/routes/supportAccess.ts` |
| POST | `/platform/support-access/requests/:id/deny` | `src/server/routes/supportAccess.ts` |
| GET | `/platform/support-access/review` | `src/server/routes/supportAccess.ts` |
| POST | `/ai/draft-message` | `src/server/routes/workspace.ts` |
| POST | `/ai/meeting-prep` | `src/server/routes/workspace.ts` |
| POST | `/endorsements` | `src/server/routes/workspace.ts` |
| DELETE | `/endorsements/:id` | `src/server/routes/workspace.ts` |
| GET | `/events` | `src/server/routes/workspace.ts` |
| POST | `/events` | `src/server/routes/workspace.ts` |
| POST | `/events/:id/create-intent` | `src/server/routes/workspace.ts` |
| POST | `/events/:id/rsvp` | `src/server/routes/workspace.ts` |
| GET | `/me/sessions` | `src/server/routes/workspace.ts` |
| DELETE | `/me/sessions/:id` | `src/server/routes/workspace.ts` |
| GET | `/meetings` | `src/server/routes/workspace.ts` |
| POST | `/meetings` | `src/server/routes/workspace.ts` |
| DELETE | `/meetings/:id` | `src/server/routes/workspace.ts` |
| PATCH | `/meetings/:id` | `src/server/routes/workspace.ts` |
| GET | `/meetings/:id/ics` | `src/server/routes/workspace.ts` |
| DELETE | `/notifications/:id` | `src/server/routes/workspace.ts` |
| POST | `/notifications/read-all` | `src/server/routes/workspace.ts` |
| GET | `/referrals` | `src/server/routes/workspace.ts` |
| POST | `/referrals` | `src/server/routes/workspace.ts` |
| GET | `/relationships/:id/notes` | `src/server/routes/workspace.ts` |
| POST | `/relationships/:id/notes` | `src/server/routes/workspace.ts` |
| GET | `/relationships/health` | `src/server/routes/workspace.ts` |
| DELETE | `/relationships/notes/:noteId` | `src/server/routes/workspace.ts` |
| GET | `/saved-views` | `src/server/routes/workspace.ts` |
| POST | `/saved-views` | `src/server/routes/workspace.ts` |
| DELETE | `/saved-views/:id` | `src/server/routes/workspace.ts` |
| GET | `/search` | `src/server/routes/workspace.ts` |
| GET | `/tasks` | `src/server/routes/workspace.ts` |
| POST | `/tasks` | `src/server/routes/workspace.ts` |
| DELETE | `/tasks/:id` | `src/server/routes/workspace.ts` |
| PATCH | `/tasks/:id` | `src/server/routes/workspace.ts` |
| GET | `/templates` | `src/server/routes/workspace.ts` |
| POST | `/templates` | `src/server/routes/workspace.ts` |
| DELETE | `/templates/:id` | `src/server/routes/workspace.ts` |
| PATCH | `/templates/:id` | `src/server/routes/workspace.ts` |
| POST | `/templates/:id/duplicate` | `src/server/routes/workspace.ts` |

## Table inventory

| Table | Symbol | Refs | Status |
|---|---|---|---|
| a2a_nonces | `a2aNonces` | 8 | wired |
| abuse_reports | `abuseReports` | 18 | wired |
| acquisition_costs | `acquisitionCosts` | 10 | wired |
| add_on_purchases | `addOnPurchases` | 19 | wired |
| add_ons | `addOns` | 13 | wired |
| agent_authorizations | `agentAuthorizations` | 14 | wired |
| agent_capabilities | `agentCapabilities` | 17 | wired |
| agent_memories | `agentMemories` | 21 | wired |
| agent_task_retries | `agentTaskRetries` | 27 | wired |
| agent_tasks | `agentTasks` | 63 | wired |
| agent_tool_calls | `agentToolCalls` | 3 | schema-only |
| agent_versions | `agentVersions` | 15 | wired |
| agents | `agents` | 231 | wired |
| ai_cost_events | `aiCostEvents` | 31 | wired |
| api_keys | `apiKeys` | 34 | wired |
| audit_events | `auditEvents` | 68 | wired |
| auth_lockout_records | `authLockoutRecords` | 1 | schema-only |
| better_auth_account | `betterAuthAccounts` | 25 | wired |
| better_auth_session | `betterAuthSessions` | 17 | wired |
| better_auth_verification | `betterAuthVerifications` | 2 | schema-only |
| billing_adjustments | `billingAdjustments` | 67 | wired |
| billing_profiles | `billingProfiles` | 45 | wired |
| blocks | `blocks` | 65 | wired |
| cancellation_events | `cancellationEvents` | 10 | wired |
| companies | `companies` | 64 | wired |
| compliance_controls | `complianceControls` | 12 | wired |
| compliance_requests | `complianceRequests` | 29 | wired |
| connected_integrations | `connectedIntegrations` | 36 | wired |
| consent_records | `consentRecords` | 47 | wired |
| consent_revocations | `consentRevocations` | 8 | wired |
| contact_requests | `contactRequests` | 22 | wired |
| cost_centers | `costCenters` | 31 | wired |
| credit_allocation_usages | `creditAllocationUsages` | 18 | wired |
| credit_allocations | `creditAllocations` | 27 | wired |
| credit_auto_topup_attempts | `creditAutoTopupAttempts` | 40 | wired |
| credit_auto_topup_mandates | `creditAutoTopupMandates` | 15 | wired |
| credit_notes | `creditNotes` | 38 | wired |
| credit_packages | `creditPackages` | 30 | wired |
| credit_recognition_schedules | `creditRecognitionSchedules` | 15 | wired |
| credit_transactions | `creditTransactions` | 67 | wired |
| credit_wallets | `creditWallets` | 38 | wired |
| currency_rates | `currencyRates` | 9 | wired |
| customer_cohort_snapshots | `customerCohortSnapshots` | 8 | wired |
| customer_health_scores | `customerHealthScores` | 4 | wired |
| discovery_runs | `discoveryRuns` | 16 | wired |
| dunning_attempts | `dunningAttempts` | 16 | wired |
| email_outbox | `emailOutbox` | 7 | wired |
| email_verification_codes | `emailVerificationCodes` | 29 | wired |
| endorsements | `endorsements` | 35 | wired |
| enterprise_contracts | `enterpriseContracts` | 32 | wired |
| entitlements | `entitlements` | 156 | wired |
| expertise_records | `expertiseRecords` | 5 | wired |
| feature_flags | `featureFlags` | 16 | wired |
| finance_resolution_requests | `financeResolutionRequests` | 19 | wired |
| financial_ledger_entries | `financialLedgerEntries` | 19 | wired |
| follow_up_tasks | `followUpTasks` | 19 | wired |
| integration_scopes | `integrationScopes` | 8 | wired |
| intent_constraints | `intentConstraints` | 7 | wired |
| intent_exclusions | `intentExclusions` | 7 | wired |
| intents | `intents` | 188 | wired |
| intro_templates | `introTemplates` | 23 | wired |
| introduction_approvals | `introductionApprovals` | 7 | wired |
| introduction_events | `introductionEvents` | 13 | wired |
| introduction_messages | `introductionMessages` | 8 | wired |
| introduction_participants | `introductionParticipants` | 90 | wired |
| introduction_proposals | `introductionProposals` | 128 | wired |
| introduction_rooms | `introductionRooms` | 18 | wired |
| invoice_items | `invoiceItems` | 8 | wired |
| invoices | `invoices` | 179 | wired |
| lifecycle_campaigns | `lifecycleCampaigns` | 15 | wired |
| marketplace_listings | `marketplaceListings` | 36 | wired |
| marketplace_purchases | `marketplacePurchases` | 62 | wired |
| match_candidates | `matchCandidates` | 105 | wired |
| match_explanations | `matchExplanations` | 7 | wired |
| match_feedback | `matchFeedback` | 20 | wired |
| meetings | `meetings` | 49 | wired |
| mfa_challenge_consumed | `mfaChallengeConsumed` | 1 | schema-only |
| notification_preferences | `notificationPreferences` | 24 | wired |
| notifications | `notifications` | 97 | wired |
| offers | `offers` | 69 | wired |
| opportunities | `opportunities` | 86 | wired |
| organization_members | `organizationMembers` | 172 | wired |
| organizations | `organizations` | 335 | wired |
| partner_accounts | `partnerAccounts` | 26 | wired |
| partner_commissions | `partnerCommissions` | 34 | wired |
| partner_payouts | `partnerPayouts` | 18 | wired |
| payment_methods | `paymentMethods` | 93 | wired |
| paystack_transactions | `paystackTransactions` | 98 | wired |
| people | `people` | 164 | wired |
| permissions | `permissions` | 11 | wired |
| plan_features | `planFeatures` | 16 | wired |
| plan_versions | `planVersions` | 59 | wired |
| plans | `plans` | 116 | wired |
| portfolio_items | `portfolioItems` | 17 | wired |
| portfolios | `portfolios` | 70 | wired |
| pricing_rules | `pricingRules` | 22 | wired |
| promo_codes | `promoCodes` | 13 | wired |
| promotion_redemptions | `promotionRedemptions` | 9 | wired |
| provider_reconciliation_runs | `providerReconciliationRuns` | 32 | wired |
| purchase_orders | `purchaseOrders` | 27 | wired |
| rate_limit_buckets | `rateLimitBuckets` | 1 | schema-only |
| referral_events | `referralEvents` | 36 | wired |
| referral_links | `referralLinks` | 31 | wired |
| relationship_evidence | `relationshipEvidence` | 5 | wired |
| relationship_notes | `relationshipNotes` | 22 | wired |
| relationship_paths | `relationshipPaths` | 14 | wired |
| relationships | `relationships` | 103 | wired |
| remote_agents | `remoteAgents` | 23 | wired |
| revenue_recognition_schedules | `revenueRecognitionSchedules` | 26 | wired |
| roles | `roles` | 24 | wired |
| salon_event_rsvps | `salonEventRsvps` | 18 | wired |
| salon_events | `salonEvents` | 16 | wired |
| saved_views | `savedViews` | 20 | wired |
| scim_sync_logs | `scimSyncLogs` | 11 | wired |
| scim_tokens | `scimTokens` | 31 | wired |
| security_events | `securityEvents` | 68 | wired |
| service_health_samples | `serviceHealthSamples` | 3 | schema-only |
| sessions | `sessions` | 95 | wired |
| skills | `skills` | 4 | wired |
| spending_approvals | `spendingApprovals` | 31 | wired |
| sso_configs | `ssoConfigs` | 11 | wired |
| subscription_items | `subscriptionItems` | 9 | wired |
| subscription_movements | `subscriptionMovements` | 10 | wired |
| subscriptions | `subscriptions` | 253 | wired |
| support_access_grants | `supportAccessGrants` | 44 | wired |
| support_cases | `supportCases` | 47 | wired |
| suppression_rules | `suppressionRules` | 57 | wired |
| sync_runs | `syncRuns` | 7 | wired |
| tax_configurations | `taxConfigurations` | 17 | wired |
| teams | `teams` | 48 | wired |
| totp_step_watermarks | `totpStepWatermarks` | 1 | schema-only |
| usage_events | `usageEvents` | 23 | wired |
| usage_meters | `usageMeters` | 7 | wired |
| usage_records | `usageRecords` | 33 | wired |
| user_profiles | `userProfiles` | 26 | wired |
| users | `users` | 373 | wired |
| webauthn_challenges | `webauthnChallenges` | 14 | wired |
| webauthn_credentials | `webauthnCredentials` | 33 | wired |
| webhook_deliveries | `webhookDeliveries` | 7 | wired |
| webhook_endpoints | `webhookEndpoints` | 78 | wired |
| webhook_events | `webhookEvents` | 51 | wired |
| webhook_retry_queue | `webhookRetryQueue` | 5 | wired |
| white_label_licenses | `whiteLabelLicenses` | 24 | wired |
| workspace_invitations | `workspaceInvitations` | 34 | wired |
| workspace_licenses | `workspaceLicenses` | 23 | wired |

