# Historical implementation audits

These reports were consolidated from the repository root to keep the top level navigable. They are historical snapshots, not fresh assessments; their claims and verification counts have not been independently repeated merely by moving them. Use `docs/commercial-readiness/` for the maintained readiness register and current evidence.

| Report | Scope |
|---|---|
| [A2A OAuth](./AUDIT_A2AOAUTH.md) | Remote-agent OAuth and token handling |
| [Commercial hardening (2026-12-31)](./COMMERCIAL_HARDENING_AUDIT_2026-12-31.md) | Commercial billing/credits/admin hardening, migration/RLS, UX and final gates |
| [Commercial financial corrections (2026-12-31)](./COMMERCIAL_FINANCIAL_CORRECTIONS_2026-12-31.md) | Refund/dispute corrections, credit-note integrity, transactional ledger posting, repeat-delivery safety and invoice visibility |
| [Credit budget enforcement (2026-12-31)](./CREDIT_BUDGET_ENFORCEMENT_2026-12-31.md) | Enforced member/team budgets in atomic credit-funded overage, refund release, API/UI consumption visibility and verification |
| [Marketplace fulfilment (2026-12-31)](./MARKETPLACE_FULFILMENT_2026-12-31.md) | Explicit manual/automatic fulfilment, verified-settlement feature grants, refund revocation, transition guards and delivery UI |
| [Commercial business-key uniqueness (2026-12-31)](./COMMERCIAL_BUSINESS_KEYS_2026-12-31.md) | Database uniqueness for PO numbers, custom domains and referral codes; duplicate-safe migration behavior |
| [Credit auto top-up (2026-12-31)](./CREDIT_AUTO_TOPUP_2026-12-31.md) | Explicit-consent saved-card automatic top-up, spend/attempt limits, gated worker and ambiguous-outcome blocking |
| [Revenue Intelligence measurement window (2026-12-31)](./REVENUE_INTELLIGENCE_WINDOW_2026-12-31.md) | Consistent 30-day feature analytics, demo exclusion, adoption and unit economics, ARPA, and explicit metric limits |
| [Subscription movement ledger (2026-12-31)](./SUBSCRIPTION_MOVEMENTS_2026-12-31.md) | Transactional before/after MRR facts from central lifecycle paths, month-to-date waterfall and explicit partial-coverage limits |
| [Provider fee-aware reconciliation (2026-12-31)](./PROVIDER_FEE_RECONCILIATION_2026-12-31.md) | Fee evidence comparison, missing-fee detection, verified-unknown reporting and reconciliation CLI coverage |
| [Persisted reconciliation reports (2026-12-31)](./RECONCILIATION_REPORTS_2026-12-31.md) | Platform-only report table, CLI persistence, fee/coverage visibility and admin reconciliation tab |
| [Reconciliation operations (2026-12-31)](./RECONCILIATION_OPS_2026-12-31.md) | Shared reconciliation core, retention purge with latest-per-provider protection, env-gated daily scheduling, deduped mismatch alerting and CSV export |
| [Straight-line revenue recognition (2026-12-31)](./REVENUE_RECOGNITION_2026-12-31.md) | Subscription deferred-revenue schedule, lifecycle release worker, idempotency, cancellation and explicit accounting limits |
| [Recognition settlement and deferred roll-forward (2026-12-31)](./RECOGNITION_SETTLEMENT_2026-12-31.md) | Credit-note tax/deferred/earned allocation and schedule adjustment, zero-pool settlement, and month-to-date deferred roll-forward analytics/UI |
| [Purchased-credit recognition (2026-12-31)](./CREDIT_RECOGNITION_2026-12-31.md) | Per-lot credit deferred schedules, consumption/expiry recognition, usage-refund reversal and re-recognition |
| [Deferred roll-forward breakdown (2026-12-31)](./DEFERRED_ROLLFORWARD_BREAKDOWN_2026-12-31.md) | Per-currency raw roll-forward, per-workspace USD-normalized roll-forward, admin visibility and verification |
| [Cohort retention baselines (2026-12-31)](./COHORT_RETENTION_2026-12-31.md) | Monthly per-workspace MRR snapshots, first-capture-wins capture, closed-period-only NRR/GRR and admin visibility |
| [Manual-invoice recognition (2026-12-31)](./MANUAL_INVOICE_RECOGNITION_2026-12-31.md) | Explicit invoice service periods, schedule creation at manual issue, straight-line release and unearned-first credit-note clearing for non-subscription invoices |
| [Marketplace connector adapters (2026-12-31)](./MARKETPLACE_CONNECTOR_ADAPTERS_2026-12-31.md) | Connector fulfilment mode, adapter registry, claim-then-deliver worker with stable idempotency keys, attempt/error tracking |
| [Lifecycle dunning E2E (2026-12-31)](./LIFECYCLE_DUNNING_2026-12-31.md) | Period-end past_due scheduling, recovery resolution of pending attempts, worker guard against stale reminders, scripted lifecycle E2E |
| [WP2 Paystack preflight (2026-12-31)](./WP2_PAYSTACK_PREFLIGHT_2026-12-31.md) | Read-only live-key probe evidence (21 abandoned / 0 settled / 0 transfers), exact test-mode vs live unblock steps for provider certification |
| [RLS re-proof on a fresh database (2026-12-31)](./RLS_REPROOF_LOCAL_2026-12-31.md) | From-scratch migrations + HEAD apply-rls/verify-rls as a least-privilege role: 142 tables, 123 RLS-enabled, 124 policies, 87 tenant + 20 child tables checked, zero failures |
| [Hosted CI run evidence (2026-12-31)](./CI_RUN_EVIDENCE_2026-12-31.md) | First self-hosted main runs: green commercial-db gate, one environment-specific MFA test failure, release job correctly gated, startup-failure pattern under concurrency backlog |
| [Business modules audit](./BUSINESS_MODULES_AUDIT.md) | Original commercial module gap plan (superseded by the hardening audit) |
| [Security review (2026-12-31)](./SECURITY_REVIEW_2026-12-31.md) | Independent adversarial commercial-launch review (snapshot + final addendum) |
| [Commercial readiness](./AUDIT_COMMERCIAL_READINESS.md) | Broad application hardening and residual prerequisites |
| [Database layer](./AUDIT_DBLAYER.md) | Database access and query behavior |
| [End-to-end](./AUDIT_E2E.md) | User-flow and API validation |
| [Edge cases](./AUDIT_EDGE.md) | Domain and boundary-condition hardening |
| [Email flows](./AUDIT_EMAILFLOWS.md) | Transactional email behavior |
| [Entitlements](./AUDIT_ENTITLEMENTS.md) | Plans and entitlement enforcement |
| [Frontend](./AUDIT_FRONTEND.md) | Frontend behavior and usability |
| [Infrastructure](./AUDIT_INFRA.md) | Deployment and runtime configuration |
| [MFA](./AUDIT_MFA.md) | Multi-factor authentication |
| [Monitoring](./AUDIT_MONITORING.md) | Health and operational monitoring |
| [Performance](./AUDIT_PERF.md) | Performance observations |
| [Retry handling](./AUDIT_RETRY.md) | Agent task retries and dead-letter behavior |
| [Row-level security](./AUDIT_RLS.md) | Tenant RLS controls |
| [RLS least privilege](./AUDIT_RLS_LEASTPRIV.md) | Runtime database role and policy checks |
| [Accessibility](./AUDIT_WCAG.md) | WCAG review |
| [Accessibility fixes](./AUDIT_WCAGFIX.md) | Follow-up remediation |
