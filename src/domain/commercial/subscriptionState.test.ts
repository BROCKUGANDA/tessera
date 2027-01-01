import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransition,
  subscriptionKeepsAccess,
  subscriptionAllowsWrites,
  trialActive,
  trialExpired,
  trialWindowEndsAt,
  clampTrialEndsAt,
  trialEntitlementPlanKey,
} from './subscriptionState.ts';

test('subscription state machine permits only explicit lifecycle transitions', () => {
  assert.equal(canTransition('active', 'past_due'), true);
  assert.equal(canTransition('past_due', 'active'), true);
  assert.equal(canTransition('trialing', 'active'), true);
  assert.equal(canTransition('cancelled', 'active'), true);
  assert.equal(canTransition('active', 'trialing'), false);
  assert.equal(canTransition('expired', 'past_due'), false);
  assert.equal(canTransition('pending', 'paid'), false);
});

test('free active workspaces keep access without a renewal date', () => {
  assert.equal(subscriptionKeepsAccess({ status: 'active', renewsAt: null }), true);
  assert.equal(subscriptionAllowsWrites({ status: 'active', renewsAt: null }), true);
});

test('past_due keeps access only inside the dunning grace window', () => {
  const recent = new Date(Date.now() - 2 * 86_400_000);
  const stale = new Date(Date.now() - 30 * 86_400_000);
  assert.equal(subscriptionKeepsAccess({ status: 'past_due', renewsAt: recent }), true);
  assert.equal(subscriptionKeepsAccess({ status: 'past_due', renewsAt: stale }), false);
});

test('paused workspaces keep reads but not writes', () => {
  assert.equal(subscriptionKeepsAccess({ status: 'paused', renewsAt: null }), true);
  assert.equal(subscriptionAllowsWrites({ status: 'paused', renewsAt: null }), false);
});

test('trial windows are clamped to two days and expired trials are Free', () => {
  const start = new Date('2026-01-01T00:00:00Z');
  const renews = new Date('2026-01-10T00:00:00Z');
  const end = clampTrialEndsAt(start, renews);
  assert.equal(end?.toISOString(), '2026-01-03T00:00:00.000Z');
  assert.equal(trialWindowEndsAt({ status: 'trialing', trialStartAt: start, trialEndsAt: renews, renewsAt: renews })?.toISOString(), '2026-01-03T00:00:00.000Z');
  const expired = { status: 'trialing', trialStartAt: start, trialEndsAt: end, renewsAt: renews };
  assert.equal(trialActive(expired), false);
  assert.equal(trialExpired(expired), true);
  assert.equal(subscriptionKeepsAccess(expired), true);
  assert.equal(subscriptionAllowsWrites(expired), true);
  assert.equal(trialEntitlementPlanKey(expired), 'free');
  const active = {
    status: 'trialing',
    trialStartAt: new Date(),
    trialEndsAt: new Date(Date.now() + 86_400_000),
    renewsAt: new Date(Date.now() + 86_400_000),
  };
  assert.equal(trialEntitlementPlanKey(active), 'professional');
});
