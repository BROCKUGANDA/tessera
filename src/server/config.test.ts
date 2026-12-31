import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrustProxy, validateProductionConfig } from './config.ts';
import { resolvePgSsl } from '../db/ssl.ts';

const validProductionConfig = {
  NODE_ENV: 'production',
  SQL_HOST: 'db.internal',
  SQL_USER: 'tessera_app',
  SQL_PASSWORD: 'local-test-password',
  SQL_DB_NAME: 'tessera',
  SQL_SSL: 'require',
  SESSION_SECRET: 'test-session-secret-with-at-least-32-chars',
  APP_URL: 'https://tessera.aiazimara.com',
  CORS_ORIGIN: 'https://tessera.aiazimara.com,https://admin.aiazimara.com',
  WEBAUTHN_RP_ID: 'aiazimara.com',
  WEBAUTHN_ORIGIN: 'https://tessera.aiazimara.com',
  MFA_SECRET_ENCRYPTION_KEY: 'test-mfa-key-with-at-least-32-characters-2026',
  WEBHOOK_SECRET_ENCRYPTION_KEY: 'test-webhook-key-with-at-least-32-characters',
  BETTER_AUTH_IDENTIFY_URL: 'https://kv.better-auth.com/api/v1/projects/test_project_123',
};

test('production configuration accepts complete HTTPS origins and a matching WebAuthn RP ID', () => {
  assert.deepEqual(validateProductionConfig(validProductionConfig), []);
});

test('production configuration rejects missing required settings without exposing values', () => {
  const errors = validateProductionConfig({ NODE_ENV: 'production' });
  const message = errors.join('\n');

  assert.ok(message.includes('SQL_HOST'));
  assert.ok(message.includes('SESSION_SECRET'));
  assert.ok(message.includes('WEBAUTHN_RP_ID'));
  assert.ok(message.includes('MFA_SECRET_ENCRYPTION_KEY'));
  assert.ok(!message.includes('local-test-password'));
});

test('production configuration rejects insecure or non-origin URL settings', () => {
  const errors = validateProductionConfig({
    ...validProductionConfig,
    APP_URL: 'http://tessera.aiazimara.com',
    CORS_ORIGIN: 'https://tessera.aiazimara.com,http://localhost:3000',
    WEBAUTHN_ORIGIN: 'https://tessera.aiazimara.com/path',
  }).join('\n');

  assert.ok(errors.includes('APP_URL'));
  assert.ok(errors.includes('CORS_ORIGIN'));
  assert.ok(errors.includes('WEBAUTHN_ORIGIN'));
});

test('production configuration requires the project-scoped Sentinel identify URL', () => {
  for (const identifyUrl of [undefined, '', 'https://kv.better-auth.com/api/v1', 'https://attacker.example/api/v1/projects/x', 'http://kv.better-auth.com/api/v1/projects/x']) {
    const errors = validateProductionConfig({
      ...validProductionConfig,
      ...(identifyUrl === undefined ? { BETTER_AUTH_IDENTIFY_URL: undefined } : { BETTER_AUTH_IDENTIFY_URL: identifyUrl }),
    }).join('\n');
    assert.ok(errors.includes('BETTER_AUTH_IDENTIFY_URL'), `identify URL ${String(identifyUrl)} should be rejected`);
  }
  assert.deepEqual(validateProductionConfig({ ...validProductionConfig, BETTER_AUTH_IDENTIFY_URL: 'https://kv.better-auth.com/api/v1/projects/abc123' }), []);
});

test('production configuration rejects a WebAuthn origin outside the relying-party domain', () => {
  const errors = validateProductionConfig({
    ...validProductionConfig,
    WEBAUTHN_RP_ID: 'aiazimara.com',
    WEBAUTHN_ORIGIN: 'https://attacker-example.com',
  });

  assert.ok(errors.some((error) => error.includes('WEBAUTHN_ORIGIN hostname')));
});

test('production configuration requires the application origin to be an expected WebAuthn origin', () => {
  const errors = validateProductionConfig({
    ...validProductionConfig,
    APP_URL: 'https://app.aiazimara.com',
  });

  assert.ok(errors.some((error) => error.includes('APP_URL must be included in WEBAUTHN_ORIGIN')));
});

test('production configuration rejects weak encryption keys (R3-A-10)', () => {
  const errors = validateProductionConfig({
    ...validProductionConfig,
    MFA_SECRET_ENCRYPTION_KEY: 'short',
    WEBHOOK_SECRET_ENCRYPTION_KEY: 'also-short',
  }).join('\n');
  assert.ok(errors.includes('MFA_SECRET_ENCRYPTION_KEY must be at least 32 characters'));
  assert.ok(errors.includes('WEBHOOK_SECRET_ENCRYPTION_KEY must be at least 32 characters'));
});

test('production configuration requires TLS for the database connection', () => {
  for (const value of [undefined, '', 'false', 'disable', 'prefer', 'invalid']) {
    const errors = validateProductionConfig({
      ...validProductionConfig,
      ...(value === undefined ? { SQL_SSL: undefined } : { SQL_SSL: value }),
    }).join('\n');
    assert.ok(errors.includes('SQL_SSL'), `SQL_SSL=${String(value)} should be rejected`);
  }
  for (const value of ['require', 'verify-ca', 'verify-full', 'VERIFY-FULL']) {
    assert.deepEqual(validateProductionConfig({ ...validProductionConfig, SQL_SSL: value }), [], value);
  }
});

test('production configuration rejects key reuse and short previous keys', () => {
  const reused = validateProductionConfig({
    ...validProductionConfig,
    MFA_SECRET_ENCRYPTION_KEY: validProductionConfig.WEBHOOK_SECRET_ENCRYPTION_KEY,
  }).join('\n');
  assert.ok(reused.includes('must be different values'));
  const shortPrevious = validateProductionConfig({
    ...validProductionConfig,
    WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS: 'short',
  }).join('\n');
  assert.ok(shortPrevious.includes('WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS must be at least 32 characters'));
});

test('non-production configuration retains local development defaults', () => {
  assert.deepEqual(validateProductionConfig({
    NODE_ENV: 'development',
    APP_URL: 'http://localhost:3000',
    CORS_ORIGIN: 'http://localhost:3000',
    WEBAUTHN_RP_ID: 'localhost',
    WEBAUTHN_ORIGIN: 'http://localhost:3000',
  }), []);
});

test('TRUST_PROXY parsing keeps false-like values disabled and only enables explicit hop counts or true (R3-A-05)', () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('FALSE'), false);
  assert.equal(parseTrustProxy('0'), false);
  assert.equal(parseTrustProxy('off'), false);
  assert.equal(parseTrustProxy('no'), false);
  assert.equal(parseTrustProxy('nonsense'), false);
  assert.equal(parseTrustProxy('-1'), false);
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('2'), 2);
  assert.equal(parseTrustProxy('true'), true);
  assert.equal(parseTrustProxy('TRUE'), true);
});

test('database TLS resolver requires TLS 1.2+ and honors certificate modes/CA', () => {
  assert.equal(resolvePgSsl(undefined), undefined);
  assert.equal(resolvePgSsl('false'), undefined);
  assert.equal(resolvePgSsl('disable'), undefined);
  const required = resolvePgSsl('require');
  assert.equal(required && required.rejectUnauthorized, false);
  assert.equal(required && required.minVersion, 'TLSv1.2');
  const verified = resolvePgSsl('verify-full');
  assert.equal(verified && verified.rejectUnauthorized, true);
  assert.equal(verified && verified.minVersion, 'TLSv1.2');
  assert.equal(verified && 'ca' in verified ? verified.ca : undefined, undefined);
  const withCa = resolvePgSsl('verify-ca', '-----BEGIN CERTIFICATE-----\\nTEST\\n-----END CERTIFICATE-----');
  assert.equal(withCa && withCa.rejectUnauthorized, true);
  assert.match(String(withCa && 'ca' in withCa ? withCa.ca : ''), /BEGIN CERTIFICATE/);
});
