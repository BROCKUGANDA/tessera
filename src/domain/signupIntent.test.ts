import test from 'node:test';
import assert from 'node:assert/strict';
import { isSelectableSignupCurrency, isSelectableSignupPlan } from './signupIntent.ts';

test('signup plan picker accepts only allowlisted self-serve plans with valid prices', () => {
  assert.equal(isSelectableSignupPlan({ key: 'free', monthlyUsd: 0 }), true);
  assert.equal(isSelectableSignupPlan({ key: 'professional', monthlyUsd: 95 }), true);
  assert.equal(isSelectableSignupPlan({ key: 'enterprise', monthlyUsd: 500 }), false);
  assert.equal(isSelectableSignupPlan({ key: 'future_plan', monthlyUsd: 50 }), false);
  assert.equal(isSelectableSignupPlan({ key: 'team', monthlyUsd: null }), false);
  assert.equal(isSelectableSignupPlan({ key: 'network', monthlyUsd: Number.NaN }), false);
  assert.equal(isSelectableSignupPlan({ key: 'network', monthlyUsd: -1 }), false);
  assert.equal(isSelectableSignupPlan(null), false);
});

test('signup currency picker accepts only supported currencies with positive numeric conversion data', () => {
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: 1, minorFactor: 100 }), true);
  assert.equal(isSelectableSignupCurrency({ code: 'NGN', rateFromUsd: 1580, minorFactor: 100 }), true);
  assert.equal(isSelectableSignupCurrency({ code: 'BTC', rateFromUsd: 1, minorFactor: 100 }), false);
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: null, minorFactor: 100 }), false);
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: '1', minorFactor: 100 }), false);
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: 0, minorFactor: 100 }), false);
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: -1, minorFactor: 100 }), false);
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: Number.POSITIVE_INFINITY, minorFactor: 100 }), false);
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: 1, minorFactor: 0 }), false);
  assert.equal(isSelectableSignupCurrency({ code: 'USD', rateFromUsd: 1, minorFactor: 1.5 }), false);
  assert.equal(isSelectableSignupCurrency(null), false);
});