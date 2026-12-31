import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getMarketplaceConnectorAdapter,
  isValidConnectorAdapterKey,
  listMarketplaceConnectorAdapterKeys,
  registerMarketplaceConnectorAdapter,
} from './marketplaceConnector.ts';

test('connector adapter registry validates keys and rejects duplicates', () => {
  assert.equal(isValidConnectorAdapterKey('crm-sync_1'), true);
  assert.equal(isValidConnectorAdapterKey('a'), false, 'keys need at least 2 characters');
  assert.equal(isValidConnectorAdapterKey('Has Space'), false);
  assert.equal(isValidConnectorAdapterKey(''), false);
  assert.equal(isValidConnectorAdapterKey('x'.repeat(65)), false);

  const key = `pure-test-${Date.now()}`;
  registerMarketplaceConnectorAdapter({ key, deliver: async () => ({ reference: 'ext-1' }) });
  assert.ok(getMarketplaceConnectorAdapter(key));
  assert.ok(getMarketplaceConnectorAdapter(` ${key} `), 'lookup trims whitespace');
  assert.ok(listMarketplaceConnectorAdapterKeys().includes(key));
  assert.throws(
    () => registerMarketplaceConnectorAdapter({ key, deliver: async () => ({ reference: 'ext-2' }) }),
    /already registered/,
  );
  assert.throws(
    () => registerMarketplaceConnectorAdapter({ key: 'bad key!', deliver: async () => ({ reference: 'x' }) }),
    /Invalid connector adapter key/,
  );
  assert.throws(
    () => registerMarketplaceConnectorAdapter({ key: `pure-nofn-${Date.now()}`, deliver: undefined as never }),
    /must implement deliver/,
  );
});
