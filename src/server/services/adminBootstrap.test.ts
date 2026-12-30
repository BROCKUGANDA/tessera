import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldBootstrapPlatformAdmin } from './adminBootstrap.ts';

test('administrator bootstrap is disabled when the configured identity is missing or blank', () => {
  assert.equal(shouldBootstrapPlatformAdmin('owner@example.com', true, undefined), false);
  assert.equal(shouldBootstrapPlatformAdmin('owner@example.com', true, '  '), false);
});

test('administrator bootstrap rejects an unverified or mismatched email', () => {
  assert.equal(shouldBootstrapPlatformAdmin('owner@example.com', false, 'owner@example.com'), false);
  assert.equal(shouldBootstrapPlatformAdmin('other@example.com', true, 'owner@example.com'), false);
  assert.equal(shouldBootstrapPlatformAdmin(undefined, true, 'owner@example.com'), false);
});

test('administrator bootstrap normalizes an explicitly configured verified email', () => {
  assert.equal(shouldBootstrapPlatformAdmin(' OWNER@EXAMPLE.COM ', true, 'owner@example.com'), true);
});

test('administrator bootstrap only applies while no platform admin exists (R3-B-09)', () => {
  assert.equal(shouldBootstrapPlatformAdmin('owner@example.com', true, 'owner@example.com', false), false);
  assert.equal(shouldBootstrapPlatformAdmin('owner@example.com', true, 'owner@example.com', true), true);
});
