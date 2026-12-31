# BUSINESS_MODULES_AUDIT.md — Commercial operating-system module audit

> **Later status (2026-12-31, follow-up pass):** This file is the original gap plan from before implementation. Its "missing" items were subsequently implemented and hardened in commit `296cf9a` and later changes. Do not treat the status table below as current state; see [COMMERCIAL_HARDENING_AUDIT_2026-12-31.md](./COMMERCIAL_HARDENING_AUDIT_2026-12-31.md), [COMMERCIAL_FINANCIAL_CORRECTIONS_2026-12-31.md](./COMMERCIAL_FINANCIAL_CORRECTIONS_2026-12-31.md) and [SECURITY_REVIEW_2026-12-31.md](./SECURITY_REVIEW_2026-12-31.md) for historical status, verification and remaining conditions. Credit allocations are now enforced member/team budgets. Marketplace listings have explicit manual or automatic plan-feature fulfilment; third-party connector delivery without an adapter remains manual.

**Date:** 2026-12-31  
**Scope:** commercial/business modules in `src/db/schema.ts`, `src/server/routes/*`, `src/server/services/commercial/*`, `src/pages/org/*`, and `src/pages/platform/*`.  
**Method:** repository inspection; no external services mutated for this audit.

## 1. Module status

| Area | Current state | Missing / broken | Plan step |
|---|---|---|---|
| Plans & entitlements | Plans, versions, public catalog, feature gates, usage limits, upgrade checkout, Network plan, admin plan visibility/version creation | Pricing rules and currency-rate administration are read-only; `pricing_rules` has no consumer | Steps 1–2 |
| Add-ons | Static `BILLING_ADDONS`; checkout accepts add-on keys; `add_on_purchases` written on settlement | No `add_ons` catalog table/CRUD; no admin add-on management; no subscription/invoice line items | Steps 1–3 |
| Checkout settlement | Paystack checkout, quote/proration, subscription activation, invoice row | No `invoice_items`, no `subscription_items`, no `promotion_redemptions`, no `payment_methods` write, no ledger posting; tax config is required for live checkout but never applied | Step 3 |
| Payment methods | Only `billing_profiles.lastCardBrand/last4` | `payment_methods` table unused; no list/default/remove API or UI | Steps 3–4 |
| Credits | Wallet, grant, consume, expire, packages, customer wallet UI, admin grants | No admin credit-package CRUD; `credit_allocations` unused; no team/user allocation surface | Steps 2, 4 |
| Enterprise commerce | Contract create/activate, partner create/commission/payout, marketplace listing/approve | No contract lifecycle update; `purchase_orders`, `cost_centers`, `spending_approvals`, `workspace_licenses`, `white_label_licenses` unused; no customer procurement UI | Steps 2, 5 |
| Partners/referrals | Personal referral links; manual partner commission/payout creation | No partner referral code/attribution; `referral_events.partner_id` unused; no automatic commission accrual on paid invoice | Steps 1, 6 |
| Marketplace | Admin listing/approve and purchase read-only list | No customer purchase flow; `marketplace_purchases` never created | Step 6 |
| Cancellations/lifecycle | Cancellation stores free-text reason and offered alternatives; health scores computed | No structured reason-code survey/analytics; `lifecycle_campaigns` unused; no campaign execution | Step 7 |
| Acquisition/analytics | `acquisition_costs` read by analytics; `/platform/commercial/analytics` exists | No acquisition-cost admin API/UI; analytics omits add-ons, enterprise contract value, credit liability, partner commissions, cancellation/dunning summaries | Steps 2, 7–8 |
| Admin UI | Plans, subscriptions, invoices, credits, tax/coupons, enterprise, partners, marketplace, dunning/webhooks, ledger | Missing tabs/forms for add-ons, credit packages, currencies/pricing rules, procurement, lifecycle, acquisition costs, cancellations, analytics | Step 8 |
| Customer billing UI | Plan, usage, credits, invoices, profile, cancel | Missing add-ons, payment methods, procurement, marketplace, structured cancellation survey | Steps 4–7 |

## 2. Commercial table inventory

| Table | Routes/Services | Admin UI | Customer UI | Status | Missing behavior | Plan step |
|---|---|---|---|---|---|---|
| `plans` / `plan_versions` / `plan_features` | `catalog.ts`, `commercialAdmin.ts`, `billing.ts` | Plans & Pricing | Pricing/checkout | complete | pricing-rule consumer | 2 |
| `usage_meters` / `usage_events` / `usage_records` | `usageLedger.ts`, `entitlements.ts` | Usage meters in overview | Usage | complete | — | 8 |
| `credit_packages` | `credits.ts`, `billing.ts` | read-only list | Credits | partial | admin CRUD | 2 |
| `credit_wallets` / `credit_transactions` | `credits.ts`, `billing.ts` | Credits | Credits | complete | — | 4 |
| `credit_allocations` | schema only | none | none | schema-only | allocation API/UI | 4 |
| `payment_methods` | schema only | none | none | schema-only | write on settlement, list/default/remove | 3–4 |
| `dunning_attempts` | `dunning.ts`, `lifecycle.ts` | Operations | — | complete | — | — |
| `credit_notes` | `invoicing.ts` | none | invoice PDF | partial | create on processed refund | 3 |
| `financial_ledger_entries` | `ledger.ts`, `invoicing.ts` | Ledger | — | partial | checkout/seat/credit posting | 3 |
| `entitlements` | `commercial/entitlements.ts` | — | — | complete | — | — |
| `acquisition_costs` | `analytics.ts` | none | — | partial | admin CRUD | 2, 7 |
| `invoice_items` | `invoicing.ts` | none | invoice PDF | partial | checkout settlement lines | 3 |
| `promotion_redemptions` | schema only | none | — | schema-only | write on settlement | 3 |
| `customer_health_scores` | `health.ts`, `lifecycle.ts` | none | — | complete | analytics summary | 8 |
| `add_on_purchases` | `paystack.ts` | none | none | partial | catalog, customer add-ons UI | 2–4 |
| `enterprise_contracts` | `commercialAdmin.ts` | Enterprise Contracts | none | partial | lifecycle update, procurement UI | 2, 5 |
| `purchase_orders` | schema only | none | none | schema-only | admin/org APIs/UI | 2, 5 |
| `cost_centers` | schema only | none | none | schema-only | admin/org APIs/UI | 2, 5 |
| `spending_approvals` | schema only | none | none | schema-only | admin/org APIs/UI + self-approval guard | 2, 5 |
| `workspace_licenses` | schema only | none | none | schema-only | admin/org APIs/UI | 2, 5 |
| `white_label_licenses` | schema only | none | none | schema-only | admin/org APIs/UI | 2, 5 |
| `partner_accounts` | `commercialAdmin.ts`, `referral.ts` | Partners | — | partial | referral code, status/commission updates | 1–2, 6 |
| `referral_events` | `referral.ts` | none | — | partial | partner attribution | 6 |
| `partner_commissions` | `commercialAdmin.ts` | Partners | — | partial | auto-accrual on paid invoice | 6 |
| `partner_payouts` | `commercialAdmin.ts` | Partners | — | complete | — | — |
| `marketplace_listings` | `commercialAdmin.ts` | Marketplace | none | partial | customer catalog | 6 |
| `marketplace_purchases` | read-only in overview | Marketplace | none | partial | checkout/webhook + UI | 6 |
| `cancellation_events` | `billing.ts` | none | Cancellation | partial | structured survey/analytics | 7 |
| `lifecycle_campaigns` | schema only | none | none | schema-only | admin CRUD + lifecycle execution | 2, 7 |
| `pricing_rules` | schema only | none | — | schema-only | minimum-charge rule + admin CRUD | 2 |
| `currency_rates` | `catalog.ts` | none | currency picker | partial | admin CRUD | 2 |
| `add_ons` | does not exist | none | none | missing | migration + catalog + admin CRUD | 1–2 |

## 3. Immediate implementation order

1. Migration/schema/RLS for `add_ons`, partner referral code, and Paystack transaction metadata.
2. Catalog/pricing-rule services and admin catalog APIs.
3. Checkout settlement completeness (tax, invoice/subscription lines, promo ledger, payment methods, ledger, credit notes, partner commission).
4. Credits/payment methods customer and admin surfaces.
5. Enterprise procurement and contract lifecycle.
6. Partner attribution/commissions and marketplace purchases.
7. Structured cancellation survey, lifecycle campaigns, acquisition costs.
8. Analytics and commercial admin UI completion.
9. Tests and local/production verification.
