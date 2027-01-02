import assert from 'node:assert/strict';
import test from 'node:test';
import { pageMeta, parsePageQuery } from './pagination.ts';

test('pagination defaults and clamps bounds', () => {
  assert.deepEqual(parsePageQuery({}), { ok: true, limit: 50, offset: 0 });
  assert.deepEqual(parsePageQuery({ limit: '999', offset: '10' }), { ok: true, limit: 200, offset: 10 });
  assert.deepEqual(parsePageQuery({ limit: '2.9', offset: '3.7' }), { ok: true, limit: 2, offset: 3 });
  assert.deepEqual(parsePageQuery({}, { defaultLimit: 100, maxLimit: 500 }), { ok: true, limit: 100, offset: 0 });
});

test('pagination rejects invalid values', () => {
  for (const raw of [
    { limit: 'nope' },
    { offset: 'nope' },
    { limit: '0' },
    { limit: '-1' },
    { offset: '-1' },
    { limit: 'Infinity' },
    { offset: '1000001' },
  ]) {
    assert.deepEqual(parsePageQuery(raw), { ok: false, error: 'Invalid pagination parameters.' });
  }
});

test('pageMeta reports truncation only when more rows remain', () => {
  assert.deepEqual(pageMeta(10, 5, 0, 5), { limit: 5, offset: 0, total: 10, truncated: true });
  assert.deepEqual(pageMeta(10, 5, 5, 5), { limit: 5, offset: 5, total: 10, truncated: false });
  assert.deepEqual(pageMeta(10, 5, 0, 4), { limit: 5, offset: 0, total: 10, truncated: true });
});
