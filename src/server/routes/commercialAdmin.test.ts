import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthActor, AuthedRequest } from '../middleware/auth.ts';
import {
  CONTRACT_TRANSITIONS,
  MARKETPLACE_PURCHASE_TRANSITIONS,
  PURCHASE_ORDER_TRANSITIONS,
  WHITE_LABEL_LICENSE_TRANSITIONS,
  WORKSPACE_LICENSE_TRANSITIONS,
  actionUrlSchema,
  contractFeatures,
  currencyCodeSchema,
  customDomainSchema,
  int32Schema,
  invalidTransitionBody,
  isAllowedStatusTransition,
  isSafeActionUrl,
  isSafeHttpsUrl,
  isValidCustomDomain,
  optionalHttpsUrlSchema,
  rejectSandboxPlatformWrite,
  supportedCurrencySchema,
} from './commercialAdmin.ts';

test('currency schemas normalize case and only accept configured currencies', () => {
  assert.equal(currencyCodeSchema.parse(' usd '), 'USD');
  assert.equal(currencyCodeSchema.safeParse('US').success, false);
  assert.equal(currencyCodeSchema.safeParse('USDT').success, false);
  assert.equal(currencyCodeSchema.safeParse('123').success, false);

  assert.equal(supportedCurrencySchema.parse('ngn'), 'NGN');
  assert.equal(supportedCurrencySchema.parse('KES'), 'KES');
  assert.equal(supportedCurrencySchema.default('USD').parse(undefined), 'USD');
  assert.equal(supportedCurrencySchema.safeParse('XYZ').success, false);
  assert.equal(supportedCurrencySchema.safeParse('US').success, false);
});

test('integer bound matches the Postgres integer range', () => {
  assert.equal(int32Schema.safeParse(0).success, true);
  assert.equal(int32Schema.safeParse(2_147_483_647).success, true);
  assert.equal(int32Schema.safeParse(-1).success, false);
  assert.equal(int32Schema.safeParse(2_147_483_648).success, false);
  assert.equal(int32Schema.safeParse(1.5).success, false);
  assert.equal(int32Schema.safeParse(Number.MAX_SAFE_INTEGER).success, false);
});

test('notification action URLs allow a single-slash internal path or https only', () => {
  for (const value of ['/org/billing', '/app/addons?tab=1', 'https://example.com/billing', '']) {
    assert.equal(actionUrlSchema.safeParse(value).success, true, `expected ${JSON.stringify(value)} to be allowed`);
  }
  for (const value of ['http://example.com', '//evil.example/path', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.example', 'org/billing']) {
    assert.equal(actionUrlSchema.safeParse(value).success, false, `expected ${JSON.stringify(value)} to be rejected`);
  }
  assert.equal(isSafeActionUrl('https://example.com/x'), true);
  assert.equal(isSafeActionUrl('/x'), true);
  assert.equal(isSafeActionUrl('//evil.example'), false);
  assert.equal(isSafeActionUrl('https://user:pass@example.com'), true);
});

test('stored logo/document URLs must be https or empty', () => {
  const logo = optionalHttpsUrlSchema(400);
  assert.equal(logo.safeParse('').success, true);
  assert.equal(logo.safeParse('https://cdn.example.com/logo.png').success, true);
  assert.equal(logo.safeParse('http://cdn.example.com/logo.png').success, false);
  assert.equal(logo.safeParse('javascript:alert(1)').success, false);
  assert.equal(logo.safeParse(`https://example.com/${'a'.repeat(400)}`).success, false);
  assert.equal(isSafeHttpsUrl('https://example.com'), true);
  assert.equal(isSafeHttpsUrl('http://example.com'), false);
});

test('custom domains must be bare hostnames', () => {
  for (const value of ['brand.example.com', 'example.co.uk', 'sub-1.brand.example', '']) {
    assert.equal(customDomainSchema.safeParse(value).success, true, `expected ${JSON.stringify(value)} to be allowed`);
  }
  for (const value of ['https://brand.example.com', 'brand.example.com/path', 'brand.example.com:443', 'user@example.com', 'localhost', '-bad.example.com', 'bad-.example.com', 'brand..example.com']) {
    assert.equal(customDomainSchema.safeParse(value).success, false, `expected ${JSON.stringify(value)} to be rejected`);
  }
  assert.equal(isValidCustomDomain('brand.example.com'), true);
  assert.equal(isValidCustomDomain('https://brand.example.com'), false);
});

test('status machines reject reopening terminal financial records', () => {
  assert.equal(isAllowedStatusTransition('received', 'approved', PURCHASE_ORDER_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('approved', 'paid', PURCHASE_ORDER_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('approved', 'received', PURCHASE_ORDER_TRANSITIONS), false);
  assert.equal(isAllowedStatusTransition('paid', 'cancelled', PURCHASE_ORDER_TRANSITIONS), false);
  assert.equal(isAllowedStatusTransition('cancelled', 'approved', PURCHASE_ORDER_TRANSITIONS), false);
  assert.equal(isAllowedStatusTransition('paid', 'paid', PURCHASE_ORDER_TRANSITIONS), true);

  assert.equal(isAllowedStatusTransition('active', 'suspended', WORKSPACE_LICENSE_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('suspended', 'active', WORKSPACE_LICENSE_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('expired', 'active', WORKSPACE_LICENSE_TRANSITIONS), false);

  assert.equal(isAllowedStatusTransition('pending', 'active', WHITE_LABEL_LICENSE_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('active', 'suspended', WHITE_LABEL_LICENSE_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('rejected', 'active', WHITE_LABEL_LICENSE_TRANSITIONS), false);

  assert.equal(isAllowedStatusTransition('draft', 'active', CONTRACT_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('active', 'cancelled', CONTRACT_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('expired', 'active', CONTRACT_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('cancelled', 'active', CONTRACT_TRANSITIONS), false);

  assert.equal(isAllowedStatusTransition('pending', 'active', MARKETPLACE_PURCHASE_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('pending', 'fulfilled', MARKETPLACE_PURCHASE_TRANSITIONS), false, 'fulfilment requires an active paid purchase');
  assert.equal(isAllowedStatusTransition('active', 'fulfilled', MARKETPLACE_PURCHASE_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('active', 'refunded', MARKETPLACE_PURCHASE_TRANSITIONS), true);
  assert.equal(isAllowedStatusTransition('refunded', 'fulfilled', MARKETPLACE_PURCHASE_TRANSITIONS), false);
  assert.equal(isAllowedStatusTransition('fulfilled', 'pending', MARKETPLACE_PURCHASE_TRANSITIONS), false);
});

test('invalid transition responses carry a stable code and never echo raw input', () => {
  assert.deepEqual(invalidTransitionBody('refunded', 'fulfilled'), {
    error: 'Cannot change status from refunded to fulfilled.',
    code: 'INVALID_STATE_TRANSITION',
    current: 'refunded',
    requested: 'fulfilled',
  });
});

test('contract feature overrides are parsed defensively from persisted metadata', () => {
  assert.deepEqual(
    contractFeatures({
      features: [
        { featureKey: 'ai_tasks', limitValue: 5000, enabled: false },
        { featureKey: 'discovery_runs', unit: 'runs' },
        { featureKey: '', limitValue: 1 },
        { featureKey: 'x'.repeat(81) },
        { featureKey: 'bad_limit', limitValue: 1.5 },
        null,
        'not-an-object',
      ],
    }),
    [
      { featureKey: 'ai_tasks', enabled: false, limitValue: 5000, unit: undefined },
      { featureKey: 'discovery_runs', enabled: undefined, limitValue: null, unit: 'runs' },
      { featureKey: 'bad_limit', enabled: undefined, limitValue: null, unit: undefined },
    ],
  );
  assert.deepEqual(contractFeatures(null), []);
  assert.deepEqual(contractFeatures({ features: 'not-an-array' }), []);
  assert.equal(contractFeatures({ features: Array.from({ length: 150 }, (_, index) => ({ featureKey: `f_${index}` })) }).length, 100);
});

function actor(isSandbox: boolean): AuthActor {
  return {
    userId: 'usr_test',
    uid: 'test',
    email: 'test@example.com',
    displayName: 'Test User',
    organizationId: 'org_test',
    role: 'platform_admin',
    platformRole: 'platform_admin',
    isSandbox,
    accountStatus: 'active',
  };
}

function mockResponse(): { res: { status: (code: number) => { json: (body: unknown) => void } }; result: { status: number; body: unknown } } {
  const result: { status: number; body: unknown } = { status: 200, body: null };
  const res = {
    status(code: number) {
      result.status = code;
      return res;
    },
    json(body: unknown) {
      result.body = body;
      return res;
    },
  };
  return { res, result };
}

test('sandbox platform_admin personas are refused platform writes explicitly', () => {
  const sandboxReq = { actor: actor(true) } as unknown as AuthedRequest;
  const sandbox = mockResponse();
  assert.equal(rejectSandboxPlatformWrite(sandboxReq, sandbox.res), false);
  assert.equal(sandbox.result.status, 403);
  assert.deepEqual(sandbox.result.body, { error: 'Sandbox preview is read-only for platform administration.', code: 'SANDBOX_READ_ONLY' });

  const realReq = { actor: actor(false) } as unknown as AuthedRequest;
  const real = mockResponse();
  assert.equal(rejectSandboxPlatformWrite(realReq, real.res), true);
  assert.equal(real.result.body, null);
});
