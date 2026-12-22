import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encryptMfaSecret,
  decryptMfaSecret,
  mfaSecretNeedsReencrypt,
} from '../server/services/mfaSecrets.ts';
import {
  encryptWebhookSecret,
  decryptWebhookSecret,
  webhookSecretNeedsReencrypt,
} from '../server/services/webhookSecrets.ts';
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
    assert.ok(oldEnvelope.startsWith('mfav1:'));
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
    assert.ok(oldEnvelope.startsWith('enc:v1:'));
  });

  withEnv({ WEBHOOK_SECRET_ENCRYPTION_KEY: newKey }, () => {
    // Legacy behaviour on undecryptable envelope: returns stored string, never plaintext.
    assert.equal(decryptWebhookSecret(oldEnvelope), oldEnvelope);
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
