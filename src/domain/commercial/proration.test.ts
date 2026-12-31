import test from 'node:test';
import assert from 'node:assert/strict';
import { BILLING_PLANS, calculateBillingQuote } from '../billingAndTools.ts';

test('Free plan quotes to zero and never invents a minimum charge', () => {
  const quote = calculateBillingQuote({
    planKey: 'free',
    billingCycle: 'monthly',
    currency: 'USD',
    plan: BILLING_PLANS.free,
  });
  assert.equal(quote.totalUsd, 0);
  assert.equal(quote.totalMinor, 0);
});

test('a database plan version controls price and annual discount', () => {
  const quote = calculateBillingQuote({
    planKey: 'professional',
    billingCycle: 'annual',
    currency: 'USD',
    plan: { ...BILLING_PLANS.professional, name: 'Pro', monthlyUsd: 120 },
    annualDiscountPercent: 10,
  });
  assert.equal(quote.planName, 'Pro');
  assert.equal(quote.subtotalUsd, 1440);
  assert.equal(quote.annualDiscountUsd, 144);
  assert.equal(quote.totalUsd, 1296);
});

test('Network is a self-serve paid tier with the same quote rules as Pro and Business', () => {
  const quote = calculateBillingQuote({
    planKey: 'network',
    billingCycle: 'monthly',
    currency: 'USD',
    plan: BILLING_PLANS.network,
  });
  assert.equal(quote.planName, 'Network');
  assert.equal(quote.baseMonthlyUsd, 1400);
  assert.equal(quote.totalUsd, 1400);
  assert.equal(quote.totalSeats, 50);
});

test('tax is applied to the post-discount amount and inclusive tax extracts from the total', () => {
  const exclusive = calculateBillingQuote({
    planKey: 'professional',
    billingCycle: 'monthly',
    currency: 'USD',
    plan: BILLING_PLANS.professional,
    taxConfig: { countryCode: 'NG', taxName: 'VAT', ratePercent: 7.5, inclusive: false },
  });
  assert.equal(exclusive.taxMinor, 713);
  assert.equal(exclusive.totalMinor, 10213);
  const inclusive = calculateBillingQuote({
    planKey: 'professional',
    billingCycle: 'monthly',
    currency: 'USD',
    plan: BILLING_PLANS.professional,
    taxConfig: { countryCode: 'NG', taxName: 'VAT', ratePercent: 7.5, inclusive: true },
  });
  assert.ok(inclusive.taxMinor > 0);
  assert.equal(inclusive.totalMinor, 9500);
});

test('minimum charge rule overrides the default floor', () => {
  const quote = calculateBillingQuote({
    planKey: 'professional',
    billingCycle: 'monthly',
    currency: 'USD',
    plan: BILLING_PLANS.professional,
    promoDiscountPercent: 100,
    minimumChargeUsd: 25,
  });
  assert.equal(quote.totalUsd, 25);
  assert.equal(quote.totalMinor, 2500);
});

test('mid-cycle upgrade credits unused value and previews the amount due', () => {
  const renewsAt = new Date(Date.now() + 15 * 86_400_000);
  const quote = calculateBillingQuote({
    planKey: 'team',
    billingCycle: 'monthly',
    currency: 'USD',
    currentMonthlyUsd: 95,
    currentRenewsAt: renewsAt,
    currentBillingCycle: 'monthly',
    currentPlanKey: 'professional',
    currentExtraSeats: 0,
    currentAddons: [],
  });
  assert.ok(quote.prorationCreditUsd > 0);
  assert.ok(quote.totalUsd < 490);
});
