import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTax } from './tax.ts';

test('exclusive tax adds the configured rate to the subtotal', () => {
  const result = calculateTax(10000, { countryCode: 'NG', taxName: 'VAT', ratePercent: 7.5, inclusive: false });
  assert.equal(result.subtotalMinor, 10000);
  assert.equal(result.taxMinor, 750);
  assert.equal(result.totalMinor, 10750);
});

test('inclusive tax is extracted from the subtotal', () => {
  const result = calculateTax(10750, { countryCode: 'GB', taxName: 'VAT', ratePercent: 20, inclusive: true });
  assert.equal(result.totalMinor, 10750);
  assert.equal(result.taxMinor, 1792);
  assert.equal(result.subtotalMinor, 10750);
});

test('missing tax configuration returns zero tax without inventing a rate', () => {
  const result = calculateTax(5000, null);
  assert.equal(result.taxMinor, 0);
  assert.equal(result.totalMinor, 5000);
});
