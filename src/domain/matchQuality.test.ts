import test from 'node:test';
import assert from 'node:assert/strict';
import { precisionProxy, rate, wilsonLowerBound } from './matchQuality.ts';

test('wilsonLowerBound handles zero total and is monotonic', () => {
  assert.equal(wilsonLowerBound(0, 0), 0);
  const low = wilsonLowerBound(1, 10);
  const high = wilsonLowerBound(8, 10);
  assert.ok(low >= 0 && low <= 1);
  assert.ok(high >= 0 && high <= 1);
  assert.ok(high > low);
});

test('precisionProxy and rate handle zero denominators', () => {
  assert.equal(precisionProxy(0, 0), 0);
  assert.equal(precisionProxy(3, 1), 0.75);
  assert.equal(rate(1, 0), 0);
  assert.equal(rate(1, 4), 0.25);
});
