import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  encryptMfaSecret,
  decryptMfaSecret,
  mfaSecretNeedsReencrypt,
  mfaSecretState,
} from '../server/services/mfaSecrets.ts';
import {
  encryptWebhookSecret,
  decryptWebhookSecret,
  webhookSecretNeedsReencrypt,
  webhookSecretState,
  WEBHOOK_SIGNING_SECRET_PURPOSE,
  OAUTH_CLIENT_SECRET_PURPOSE,
} from '../server/services/webhookSecrets.ts';
import { encryptOauthClientSecret, decryptOauthClientSecret } from '../server/services/a2aOauth.ts';
import { decryptFieldV2, encryptFieldV2 } from '../server/services/fieldEncryption.ts';
import { dataAtRestState } from '../server/services/fieldEncryption.ts';
import { rotateSecrets, rotationHasProblems, type QueryClient } from '../server/services/secretReencryption.ts';
import {
  paymentMethodLookupKey,
  protectPaymentMethodRef,
  protectSubscriptionCredentials,
  resolvePaymentMethodRef,
  resolveSubscriptionCodeAndToken,
  resolveSubscriptionEmailToken,
  subscriptionEmailTokenHash,
} from '../server/services/commercial/paystackCredentials.ts';
import { mintSessionJwt, verifySessionJwt } from '../server/services/sessionJwt.ts';
import {
  mintMfaChallenge,
  verifyMfaChallenge,
} from '../server/services/mfaChallenge.ts';

const KEYS = [
  'MFA_SECRET_ENCRYPTION_KEY',
  'MFA_SECRET_ENCRYPTION_KEY_PREVIOUS',
  'WEBHOOK_SECRET_ENCRYPTION_KEY',
  'WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS',
  'SESSION_SECRET',
  'SESSION_SECRET_PREVIOUS',
] as const;

function withEnv(vars: Partial<Record<(typeof KEYS)[number], string | undefined>>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of KEYS) saved[key] = process.env[key];
  try {
    for (const key of KEYS) {
      if (vars[key] === undefined) delete process.env[key];
      else process.env[key] = vars[key];
    }
    fn();
  } finally {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('MFA key rotation: previous key decrypts old seeds, new key encrypts, re-encrypt clears the legacy envelope', () => {
  const oldKey = 'old-mfa-key-0123456789abcdef0123456789';
  const newKey = 'new-mfa-key-fedcba9876543210fedcba9876';
  const seed = 'JBSWY3DPEHPK3PXP';
  let oldEnvelope = '';
  withEnv({ MFA_SECRET_ENCRYPTION_KEY: oldKey }, () => {
    oldEnvelope = encryptMfaSecret(seed);
    assert.ok(oldEnvelope.startsWith('mfav2:'));
  });

  // Old envelope is unreadable once the key changes without *_PREVIOUS (no silent weakening).
  withEnv({ MFA_SECRET_ENCRYPTION_KEY: newKey }, () => {
    assert.throws(() => decryptMfaSecret(oldEnvelope));
    assert.equal(mfaSecretNeedsReencrypt(oldEnvelope), false);
  });

  withEnv({ MFA_SECRET_ENCRYPTION_KEY: newKey, MFA_SECRET_ENCRYPTION_KEY_PREVIOUS: oldKey }, () => {
    assert.equal(decryptMfaSecret(oldEnvelope), seed);
    assert.equal(mfaSecretNeedsReencrypt(oldEnvelope), true);
    const newEnvelope = encryptMfaSecret(seed);
    assert.notEqual(newEnvelope, oldEnvelope);
    assert.equal(mfaSecretNeedsReencrypt(newEnvelope), false);
    assert.equal(decryptMfaSecret(newEnvelope), seed);
  });

  // After rotation completes, the new envelope needs no legacy key.
  withEnv({ MFA_SECRET_ENCRYPTION_KEY: newKey }, () => {
    const newEnvelope = encryptMfaSecret(seed);
    assert.equal(decryptMfaSecret(newEnvelope), seed);
    assert.equal(mfaSecretNeedsReencrypt(newEnvelope), false);
  });
});

test('webhook/OAuth key rotation: previous key decrypts old envelopes and re-encrypt flags legacy rows', () => {
  const oldKey = 'old-webhook-key-0123456789abcdef0123456';
  const newKey = 'new-webhook-key-fedcba9876543210fedcba98';
  const secret = 'whsec_example_signing_secret_value';
  let oldEnvelope = '';
  withEnv({ WEBHOOK_SECRET_ENCRYPTION_KEY: oldKey }, () => {
    oldEnvelope = encryptWebhookSecret(secret);
    assert.ok(oldEnvelope.startsWith('enc:v2:'));
  });

  withEnv({ WEBHOOK_SECRET_ENCRYPTION_KEY: newKey }, () => {
    // Undecryptable envelope fails closed: null, never the ciphertext as the secret.
    assert.equal(decryptWebhookSecret(oldEnvelope), null);
    assert.equal(webhookSecretNeedsReencrypt(oldEnvelope), false);
  });

  withEnv({ WEBHOOK_SECRET_ENCRYPTION_KEY: newKey, WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS: oldKey }, () => {
    assert.equal(decryptWebhookSecret(oldEnvelope), secret);
    assert.equal(webhookSecretNeedsReencrypt(oldEnvelope), true);
    const newEnvelope = encryptWebhookSecret(secret);
    assert.notEqual(newEnvelope, oldEnvelope);
    assert.equal(webhookSecretNeedsReencrypt(newEnvelope), false);
    assert.equal(decryptWebhookSecret(newEnvelope), secret);
  });
});

test('SESSION_SECRET rotation: sessions and MFA challenges signed with the old secret verify during the overlap window', () => {
  const oldSecret = 'old-session-secret-0123456789abcdef0123456789abcdef';
  const newSecret = 'new-session-secret-fedcba9876543210fedcba9876543210';
  const claims = { sub: 'usr_1', org: 'org_1', role: 'org_admin', name: 'Elena', email: 'elena@example.test' };
  let oldJwt = '';
  let oldChallenge = '';
  withEnv({ SESSION_SECRET: oldSecret }, () => {
    oldJwt = mintSessionJwt(claims, 3600);
    oldChallenge = mintMfaChallenge('usr_1') || '';
    assert.ok(oldJwt && oldChallenge);
  });

  // New secret alone rejects the old token.
  withEnv({ SESSION_SECRET: newSecret }, () => {
    assert.equal(verifySessionJwt(oldJwt), null);
    assert.equal(verifyMfaChallenge(oldChallenge), null);
  });

  // Overlap window accepts both, and new tokens are minted with the new secret.
  withEnv({ SESSION_SECRET: newSecret, SESSION_SECRET_PREVIOUS: oldSecret }, () => {
    assert.equal(verifySessionJwt(oldJwt)?.sub, 'usr_1');
    assert.equal(verifyMfaChallenge(oldChallenge)?.sub, 'usr_1');
    const newJwt = mintSessionJwt(claims, 3600);
    assert.notEqual(newJwt, oldJwt);
    assert.equal(verifySessionJwt(newJwt)?.org, 'org_1');
  });

  // After the overlap window ends, old tokens are rejected again.
  withEnv({ SESSION_SECRET: newSecret }, () => {
    assert.equal(verifySessionJwt(oldJwt), null);
  });

  // Tampered tokens are rejected even in the overlap window.
  withEnv({ SESSION_SECRET: newSecret, SESSION_SECRET_PREVIOUS: oldSecret }, () => {
    assert.equal(verifySessionJwt(`${oldJwt}x`), null);
    assert.equal(verifyMfaChallenge(`${oldChallenge}x`), null);
  });
});

function legacyEnvelope(prefix: string, plaintext: string, rootKey: string): string {
  const key = crypto.createHash('sha256').update(rootKey).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${prefix}${Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64')}`;
}

test('field encryption v2 uses unique IVs, purpose key separation and AAD binding', () => {
  const rootKey = 'unit-test-field-root-key-0123456789abcdef0123456789abcdef';
  const ctx = { rootKey, purpose: 'purpose-a', aad: 'table:row:1:column' };
  const first = encryptFieldV2('same-plaintext', ctx);
  const second = encryptFieldV2('same-plaintext', ctx);
  assert.ok(first.startsWith('v2:'));
  assert.notEqual(first, second, 'random IV must make identical plaintext ciphertexts differ');
  assert.equal(decryptFieldV2(first, ctx), 'same-plaintext');
  assert.throws(() => decryptFieldV2(first, { ...ctx, aad: 'table:row:2:column' }));
  assert.throws(() => decryptFieldV2(first, { ...ctx, purpose: 'purpose-b' }));
  assert.throws(() => decryptFieldV2(`${first.slice(0, -2)}xx`, ctx));
  assert.throws(() => decryptFieldV2('v2:', ctx));
  assert.throws(() => encryptFieldV2('x', { rootKey: '', purpose: 'purpose-a' }));
});

test('legacy v1 envelopes remain readable and are flagged for upgrade without bypassing fail-closed behavior', () => {
  const mfaKey = 'legacy-mfa-key-0123456789abcdef0123456789';
  const webhookKey = 'legacy-webhook-key-0123456789abcdef0123456';
  withEnv({ MFA_SECRET_ENCRYPTION_KEY: mfaKey, WEBHOOK_SECRET_ENCRYPTION_KEY: webhookKey }, () => {
    const legacyMfa = legacyEnvelope('mfav1:', 'JBSWY3DPEHPK3PXP', mfaKey);
    assert.equal(decryptMfaSecret(legacyMfa), 'JBSWY3DPEHPK3PXP');
    assert.equal(mfaSecretState(legacyMfa), 'v1');
    assert.equal(mfaSecretNeedsReencrypt(legacyMfa), true);

    const legacyWebhook = legacyEnvelope('enc:v1:', 'whsec_legacy', webhookKey);
    assert.equal(decryptWebhookSecret(legacyWebhook), 'whsec_legacy');
    assert.equal(webhookSecretState(legacyWebhook), 'v1');
    assert.equal(webhookSecretNeedsReencrypt(legacyWebhook), true);
  });
});

test('v2 purpose-separated envelopes reject cross-purpose ciphertext swaps', () => {
  const key = 'purpose-test-key-0123456789abcdef0123456789abcdef';
  withEnv({ WEBHOOK_SECRET_ENCRYPTION_KEY: key }, () => {
    const webhookCipher = encryptWebhookSecret('whsec_purpose', WEBHOOK_SIGNING_SECRET_PURPOSE);
    const oauthCipher = encryptOauthClientSecret('oauth_purpose_secret');
    assert.ok(webhookCipher.startsWith('enc:v2:'));
    assert.ok(oauthCipher.startsWith('enc:v2:'));
    assert.equal(decryptWebhookSecret(webhookCipher, WEBHOOK_SIGNING_SECRET_PURPOSE), 'whsec_purpose');
    assert.equal(decryptOauthClientSecret(oauthCipher), 'oauth_purpose_secret');
    // A ciphertext sealed for one purpose cannot be opened as the other.
    assert.equal(decryptWebhookSecret(webhookCipher, OAUTH_CLIENT_SECRET_PURPOSE), null);
    assert.equal(decryptWebhookSecret(oauthCipher, WEBHOOK_SIGNING_SECRET_PURPOSE), null);
    assert.equal(webhookSecretState(webhookCipher, OAUTH_CLIENT_SECRET_PURPOSE), 'undecryptable');
    assert.equal(webhookSecretNeedsReencrypt(webhookCipher, OAUTH_CLIENT_SECRET_PURPOSE), false);
  });
});

test('rotation service upgrades v1, prior-key, raw and previous_signing_secret values and reports undecryptable rows', async () => {
  const oldMfa = 'old-mfa-key-0123456789abcdef0123456789';
  const newMfa = 'new-mfa-key-fedcba9876543210fedcba9876';
  const oldWebhook = 'old-webhook-key-0123456789abcdef0123456';
  const newWebhook = 'new-webhook-key-fedcba9876543210fedcba98';

  let oldMfaEnvelope = '';
  let oldWebhookEnvelope = '';
  let oldOauthEnvelope = '';
  withEnv({ MFA_SECRET_ENCRYPTION_KEY: oldMfa, WEBHOOK_SECRET_ENCRYPTION_KEY: oldWebhook }, () => {
    oldMfaEnvelope = encryptMfaSecret('MFA-OLD-SEED');
    oldWebhookEnvelope = encryptWebhookSecret('whsec-old-key');
    oldOauthEnvelope = encryptOauthClientSecret('oauth-old-secret');
  });
  const legacyMfa = legacyEnvelope('mfav1:', 'MFA-LEGACY-SEED', newMfa);
  const legacyWebhook = legacyEnvelope('enc:v1:', 'whsec-legacy-v1', newWebhook);
  const undecryptable = `mfav2:${Buffer.alloc(44, 7).toString('base64url')}`;
  const tables: Record<string, Array<Record<string, unknown>>> = {
    users: [{ id: 'u1', mfa_secret: oldMfaEnvelope, mfa_pending_secret: null }, { id: 'u2', mfa_secret: legacyMfa, mfa_pending_secret: null }, { id: 'u3', mfa_secret: 'MFA-RAW-LEGACY', mfa_pending_secret: null }],
    webhook_endpoints: [{ id: 'e1', signing_secret: oldWebhookEnvelope, previous_signing_secret: 'whsec-raw-previous' }, { id: 'e2', signing_secret: legacyWebhook, previous_signing_secret: null }],
    remote_agents: [{ id: 'r1', oauth_client_secret: oldOauthEnvelope }],
  };
  const fakeClient: QueryClient = {
    async query(sql: string, params?: unknown[]) {
      const select = sql.match(/^SELECT id, (\w+) AS value FROM public\.(\w+) WHERE \1 IS NOT NULL$/);
      if (select) {
        const [, column, table] = select;
        return { rows: tables[table]!.filter((row) => row[column] != null).map((row) => ({ id: row.id, value: row[column] })) };
      }
      const update = sql.match(/^UPDATE public\.(\w+) SET (\w+) = \$1 WHERE id = \$2$/);
      if (update) {
        const [, table, column] = update;
        const row = tables[table]!.find((candidate) => candidate.id === params?.[1]);
        if (!row) throw new Error('missing row');
        row[column] = params?.[0];
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
  // Add an undecryptable MFA row (wrong key, no matching previous key).
  tables['users']!.push({ id: 'u4', mfa_secret: undecryptable, mfa_pending_secret: null });

  let report!: Awaited<ReturnType<typeof rotateSecrets>>;
  await withEnvAsync(
    { MFA_SECRET_ENCRYPTION_KEY: newMfa, MFA_SECRET_ENCRYPTION_KEY_PREVIOUS: oldMfa, WEBHOOK_SECRET_ENCRYPTION_KEY: newWebhook, WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS: oldWebhook },
    async () => {
      report = await rotateSecrets(fakeClient, { apply: true });
    },
  );

  assert.deepEqual(report.users_mfa_secret, { scanned: 4, alreadyCurrent: 0, reencrypted: 3, undecryptable: 1, rawLegacy: 1 });
  assert.equal(report.users_mfa_pending_secret.scanned, 0);
  assert.equal(report.webhook_endpoints_signing_secret.reencrypted, 2);
  assert.equal(report.webhook_endpoints_previous_signing_secret.scanned, 1);
  assert.equal(report.webhook_endpoints_previous_signing_secret.reencrypted, 1);
  assert.equal(report.webhook_endpoints_previous_signing_secret.rawLegacy, 1);
  assert.equal(report.remote_agents_oauth_client_secret.reencrypted, 1);
  assert.equal(rotationHasProblems(report, { apply: true }), true, 'undecryptable row must keep the run non-clean');

  // After rotation the new key alone unwraps every upgraded value; the legacy
  // fallback columns (previous_signing_secret, OAuth) are now v2 envelopes too.
  withEnv({ MFA_SECRET_ENCRYPTION_KEY: newMfa, WEBHOOK_SECRET_ENCRYPTION_KEY: newWebhook }, () => {
    assert.equal(decryptMfaSecret(String(tables['users']!.find((r) => r.id === 'u1')!.mfa_secret)), 'MFA-OLD-SEED');
    assert.equal(decryptMfaSecret(String(tables['users']!.find((r) => r.id === 'u2')!.mfa_secret)), 'MFA-LEGACY-SEED');
    assert.equal(decryptMfaSecret(String(tables['users']!.find((r) => r.id === 'u3')!.mfa_secret)), 'MFA-RAW-LEGACY');
    const e1 = tables['webhook_endpoints']!.find((r) => r.id === 'e1')!;
    assert.ok(String(e1.signing_secret).startsWith('enc:v2:'));
    assert.ok(String(e1.previous_signing_secret).startsWith('enc:v2:'));
    assert.equal(decryptWebhookSecret(String(e1.signing_secret)), 'whsec-old-key');
    assert.equal(decryptWebhookSecret(String(e1.previous_signing_secret)), 'whsec-raw-previous');
    assert.equal(decryptWebhookSecret(String(tables['webhook_endpoints']!.find((r) => r.id === 'e2')!.signing_secret)), 'whsec-legacy-v1');
    assert.equal(decryptOauthClientSecret(String(tables['remote_agents']!.find((r) => r.id === 'r1')!.oauth_client_secret)), 'oauth-old-secret');
  });
});

async function withEnvAsync(
  vars: Partial<Record<(typeof KEYS)[number], string | undefined>>,
  fn: () => Promise<void>,
): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const key of KEYS) saved[key] = process.env[key];
  try {
    for (const key of KEYS) {
      if (vars[key] === undefined) delete process.env[key];
      else process.env[key] = vars[key];
    }
    await fn();
  } finally {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('Paystack credentials encrypt at rest with lookup hashes and legacy dual-read', () => {
  const savedDataKey = process.env['DATA_ENCRYPTION_KEY'];
  const savedWebhookKey = process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
  const org = 'org_paystack_test';
  const methodRef = `paystack:${org}:AUTH_1234567890abcdef`;
  try {
    delete process.env['DATA_ENCRYPTION_KEY'];
    delete process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
    // Without a key (local/test), legacy raw storage is preserved and readable.
    assert.deepEqual(protectPaymentMethodRef(methodRef, org), { lookup: methodRef, encrypted: null });
    assert.equal(resolvePaymentMethodRef({ organizationId: org, providerMethodRef: methodRef, providerMethodRefEnc: null }), methodRef);

    process.env['DATA_ENCRYPTION_KEY'] = 'unit-test-data-key-0123456789abcdef0123456789';
    const protectedRef = protectPaymentMethodRef(methodRef, org);
    assert.ok(protectedRef.lookup.startsWith('pmh_'));
    assert.notEqual(protectedRef.lookup, methodRef);
    assert.ok(protectedRef.encrypted?.startsWith('enc:v2:'));
    assert.ok(!protectedRef.encrypted?.includes('AUTH_'));
    assert.equal(protectedRef.lookup, paymentMethodLookupKey(methodRef), 'lookup hash is stable');
    assert.equal(resolvePaymentMethodRef({ organizationId: org, providerMethodRef: protectedRef.lookup, providerMethodRefEnc: protectedRef.encrypted }), methodRef);
    // AAD binds to the owning organization; swapping org or cross-org ciphertext fails.
    assert.throws(() => resolvePaymentMethodRef({ organizationId: 'org_other', providerMethodRef: protectedRef.lookup, providerMethodRefEnc: protectedRef.encrypted }));
    assert.throws(() => resolvePaymentMethodRef({ organizationId: org, providerMethodRef: protectedRef.lookup, providerMethodRefEnc: null }));

    const subCode = 'SUB_abc123';
    const emailToken = 'email-token-secret-xyz';
    const creds = protectSubscriptionCredentials(subCode, emailToken);
    assert.equal(creds.paystackSubscriptionCode, subCode);
    assert.ok(creds.paystackEmailTokenEnc?.startsWith('enc:v2:'));
    assert.ok(!creds.paystackEmailTokenEnc?.includes(emailToken));
    assert.equal(creds.paystackEmailTokenHash, subscriptionEmailTokenHash(emailToken));
    assert.equal(creds.paystackEmailTokenHash?.startsWith('sut_'), true);
    assert.equal(resolveSubscriptionEmailToken(creds), emailToken);
    assert.deepEqual(resolveSubscriptionCodeAndToken(creds), { code: subCode, token: emailToken });
    // Legacy packed row remains dual-readable.
    assert.deepEqual(resolveSubscriptionCodeAndToken({ paystackSubscriptionCode: `${subCode}|${emailToken}` }), { code: subCode, token: emailToken });
    assert.equal(resolveSubscriptionEmailToken({ paystackSubscriptionCode: `${subCode}|${emailToken}` }), emailToken);
  } finally {
    if (savedDataKey === undefined) delete process.env['DATA_ENCRYPTION_KEY'];
    else process.env['DATA_ENCRYPTION_KEY'] = savedDataKey;
    if (savedWebhookKey === undefined) delete process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
    else process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'] = savedWebhookKey;
  }
});

test('data-at-rest encryption accepts the previous data key during rotation', () => {
  const saved = {
    DATA_ENCRYPTION_KEY: process.env['DATA_ENCRYPTION_KEY'],
    DATA_ENCRYPTION_KEY_PREVIOUS: process.env['DATA_ENCRYPTION_KEY_PREVIOUS'],
    WEBHOOK_SECRET_ENCRYPTION_KEY: process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'],
    WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS: process.env['WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS'],
  };
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    delete process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
    delete process.env['WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS'];
    delete process.env['DATA_ENCRYPTION_KEY_PREVIOUS'];
    process.env['DATA_ENCRYPTION_KEY'] = 'old-data-key-0123456789abcdef0123456789';
    const org = 'org_rotation_test';
    const ref = `paystack:${org}:AUTH_ROTATION`;
    const oldCipher = protectPaymentMethodRef(ref, org);
    assert.ok(oldCipher.encrypted?.startsWith('enc:v2:'));
    process.env['DATA_ENCRYPTION_KEY'] = 'new-data-key-0123456789abcdef0123456789';
    process.env['DATA_ENCRYPTION_KEY_PREVIOUS'] = 'old-data-key-0123456789abcdef0123456789';
    assert.equal(dataAtRestState(oldCipher.encrypted, 'paystack-payment-method-ref', org), 'previous');
    assert.equal(resolvePaymentMethodRef({ organizationId: org, providerMethodRef: oldCipher.lookup, providerMethodRefEnc: oldCipher.encrypted }), ref);
    delete process.env['DATA_ENCRYPTION_KEY_PREVIOUS'];
    assert.equal(dataAtRestState(oldCipher.encrypted, 'paystack-payment-method-ref', org), 'undecryptable');
    assert.throws(() => resolvePaymentMethodRef({ organizationId: org, providerMethodRef: oldCipher.lookup, providerMethodRefEnc: oldCipher.encrypted }));
  } finally {
    restore();
  }
});
