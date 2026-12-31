import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConfigKey,
  clearSavedLiveSession,
  customerFacingPaymentError,
  paymentUnavailableMessage,
  readOnboardingReference,
  readSavedLiveSession,
  rememberOnboardingReference,
  safePaystackCheckoutUrl,
  saveLiveSession,
  type CheckoutConfigSnapshot,
  type SavedLiveSession,
} from './CheckoutSession.ts';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

test('safePaystackCheckoutUrl accepts only HTTPS Paystack-owned hosts', () => {
  assert.equal(
    safePaystackCheckoutUrl('https://checkout.paystack.com/abc123?x=1'),
    'https://checkout.paystack.com/abc123?x=1',
  );
  assert.equal(safePaystackCheckoutUrl('https://paystack.com/compliance'), 'https://paystack.com/compliance');
  assert.equal(safePaystackCheckoutUrl('https://paystack.com:443/pay'), 'https://paystack.com/pay');
  assert.equal(safePaystackCheckoutUrl('https://CHECKOUT.PAYSTACK.COM/abc'), 'https://checkout.paystack.com/abc');
  assert.equal(safePaystackCheckoutUrl('https://checkout.paystack.com./abc'), 'https://checkout.paystack.com./abc');

  // Wrong scheme / host / credentials / custom port.
  assert.equal(safePaystackCheckoutUrl('http://checkout.paystack.com/abc'), null);
  assert.equal(safePaystackCheckoutUrl('javascript:alert(1)'), null);
  assert.equal(safePaystackCheckoutUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(safePaystackCheckoutUrl('https://paystack.com.evil.example/abc'), null);
  assert.equal(safePaystackCheckoutUrl('https://evilpaystack.com/abc'), null);
  assert.equal(safePaystackCheckoutUrl('https://checkout.paystack.com.evil.example/abc'), null);
  assert.equal(safePaystackCheckoutUrl('https://evil.example/checkout.paystack.com'), null);
  assert.equal(safePaystackCheckoutUrl('https://user:pass@checkout.paystack.com/abc'), null);
  assert.equal(safePaystackCheckoutUrl('https://checkout.paystack.com:8443/abc'), null);
  assert.equal(safePaystackCheckoutUrl('not a url'), null);
  assert.equal(safePaystackCheckoutUrl(''), null);
  assert.equal(safePaystackCheckoutUrl(null), null);
  assert.equal(safePaystackCheckoutUrl(undefined), null);
  assert.equal(safePaystackCheckoutUrl(42), null);
});

const baseConfig: CheckoutConfigSnapshot = {
  planKey: 'professional',
  billingCycle: 'monthly',
  currency: 'USD',
  extraSeats: 0,
  addonKeys: [],
  appliedPromo: null,
  channel: 'card',
};

test('buildConfigKey is order-insensitive for add-ons and changes with checkout inputs', () => {
  const first = buildConfigKey({ ...baseConfig, addonKeys: ['a2a_relay', 'audit_archive_7y'] });
  const reversed = buildConfigKey({ ...baseConfig, addonKeys: ['audit_archive_7y', 'a2a_relay'] });
  assert.equal(first, reversed);
  assert.notEqual(first, buildConfigKey({ ...baseConfig, addonKeys: ['a2a_relay'] }));
  assert.notEqual(first, buildConfigKey({ ...baseConfig, addonKeys: ['a2a_relay', 'audit_archive_7y'], channel: 'bank_transfer' }));
  assert.notEqual(first, buildConfigKey({ ...baseConfig, addonKeys: ['a2a_relay', 'audit_archive_7y'], planKey: 'team' }));
  assert.notEqual(first, buildConfigKey({ ...baseConfig, addonKeys: ['a2a_relay', 'audit_archive_7y'], appliedPromo: 'TESSERA20' }));
});

test('customerFacingPaymentError never leaks credential or environment details', () => {
  const support = 'founder@aiazimara.com';
  const secretKeyError = new Error('Live Paystack billing is not configured in this environment, so no payment was initialized.');
  const generic = customerFacingPaymentError(secretKeyError, support, 'initialize');
  assert.match(generic, /Secure payments are temporarily unavailable\. No charge was made\./);
  assert.match(generic, /founder@aiazimara\.com/);
  assert.doesNotMatch(generic, /secret|environment|configured|PAYSTACK/i);

  const verifyError = customerFacingPaymentError(
    new Error('Paystack verification requires the Paystack secret key to be configured.'),
    support,
    'verify',
  );
  assert.match(verifyError, /do not pay again/i);
  assert.match(verifyError, /payment reference/i);
  assert.doesNotMatch(verifyError, /secret|configured|PAYSTACK/i);

  const taxError = customerFacingPaymentError(
    new Error('Tax configuration is required for Nigeria before live checkout can start. An administrator must configure the applicable tax rate.'),
    support,
    'initialize',
  );
  assert.match(taxError, /Secure payments are temporarily unavailable\. No charge was made\./);
  assert.doesNotMatch(taxError, /configuration|administrator/i);

  // Ordinary business errors remain useful to the buyer.
  const businessError = customerFacingPaymentError(
    new Error('This subscription is already active. Use billing management to change or renew it.'),
    support,
    'initialize',
  );
  assert.equal(businessError, 'This subscription is already active. Use billing management to change or renew it.');
  assert.match(paymentUnavailableMessage(support), /No charge was made/);
});

test('saved live session only restores for its own reference and safe Paystack URL', () => {
  const storage = memoryStorage();
  (globalThis as { window?: unknown }).window = { sessionStorage: storage };

  const session: SavedLiveSession = {
    reference: 'TSR-PAY-202601-ABCD',
    authorizationUrl: 'https://checkout.paystack.com/secure-token',
    configKey: buildConfigKey({ ...baseConfig, planKey: 'team', currency: 'NGN', extraSeats: 3 }),
    config: { ...baseConfig, planKey: 'team', currency: 'NGN', extraSeats: 3, addonKeys: ['a2a_relay'] },
    onboarding: true,
  };
  saveLiveSession(session);

  const restored = readSavedLiveSession(session.reference);
  assert.ok(restored);
  assert.equal(restored.reference, session.reference);
  assert.equal(restored.authorizationUrl, session.authorizationUrl);
  assert.equal(restored.config.planKey, 'team');
  assert.equal(restored.config.currency, 'NGN');
  assert.equal(restored.config.extraSeats, 3);
  assert.equal(restored.onboarding, true);
  assert.equal(restored.configKey, buildConfigKey(restored.config));
  assert.equal(readOnboardingReference(), session.reference);
  assert.equal(readSavedLiveSession('TSR-PAY-OTHER'), null);

  // Clearing the pending session keeps the onboarding reference for a receipt reload.
  clearSavedLiveSession();
  assert.equal(readSavedLiveSession(session.reference), null);
  assert.equal(readOnboardingReference(), session.reference);

  // A non-onboarding session clears any prior onboarding reference.
  saveLiveSession({ ...session, reference: 'TSR-PAY-202601-EFGH', onboarding: false });
  assert.equal(readOnboardingReference(), null);

  // Unsafe URLs and malformed records are never persisted or restored.
  clearSavedLiveSession();
  saveLiveSession({ ...session, reference: 'TSR-PAY-BAD', authorizationUrl: 'https://evil.example/pay' });
  assert.equal(readSavedLiveSession('TSR-PAY-BAD'), null);
  assert.equal(storage.getItem('tessera.checkout.liveSession.v1'), null);
  storage.setItem('tessera.checkout.liveSession.v1', '{not json');
  assert.equal(readSavedLiveSession(session.reference), null);

  rememberOnboardingReference('TSR-PAY-202601-ABCD', true);
  assert.equal(readOnboardingReference(), 'TSR-PAY-202601-ABCD');
  rememberOnboardingReference('TSR-PAY-202601-ABCD', false);
  assert.equal(readOnboardingReference(), null);

  delete (globalThis as { window?: unknown }).window;
});
