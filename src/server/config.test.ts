import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProductionConfig } from './config.ts';

const validProductionConfig = {
  NODE_ENV: 'production',
  SQL_HOST: 'db.internal',
  SQL_USER: 'tessera_app',
  SQL_PASSWORD: 'local-test-password',
  SQL_DB_NAME: 'tessera',
  SESSION_SECRET: 'test-session-secret-with-at-least-32-chars',
  APP_URL: 'https://tessera.aiazimara.com',
  APP_BASE_URL: 'https://tessera.aiazimara.com',
  AUTH0_DOMAIN: 'dev-tenant.example.auth0.com',
  AUTH0_CLIENT_ID: 'test-client-id',
  AUTH0_CLIENT_SECRET: 'test-client-secret',
  AUTH0_SECRET: 'test-auth0-secret-with-at-least-32-chars',
  CORS_ORIGIN: 'https://tessera.aiazimara.com,https://admin.aiazimara.com',
  WEBAUTHN_RP_ID: 'aiazimara.com',
  WEBAUTHN_ORIGIN: 'https://tessera.aiazimara.com',
  MFA_SECRET_ENCRYPTION_KEY: 'test-mfa-key',
  WEBHOOK_SECRET_ENCRYPTION_KEY: 'test-webhook-key',
};

test('production configuration accepts complete HTTPS origins and a matching WebAuthn RP ID', () => {
  assert.deepEqual(validateProductionConfig(validProductionConfig), []);
});

test('production configuration rejects missing required settings without exposing values', () => {
  const errors = validateProductionConfig({ NODE_ENV: 'production' });
  const message = errors.join('\n');

  assert.ok(message.includes('SQL_HOST'));
  assert.ok(message.includes('SESSION_SECRET'));
  assert.ok(message.includes('AUTH0_DOMAIN'));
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

test('production configuration requires the Auth0 base URL to match the HTTPS app origin', () => {
  const errors = validateProductionConfig({
    ...validProductionConfig,
    APP_BASE_URL: 'https://other.aiazimara.com',
    AUTH0_SECRET: 'short',
  }).join('\n');

  assert.ok(errors.includes('APP_BASE_URL must match APP_URL'));
  assert.ok(errors.includes('AUTH0_SECRET must be at least 32 characters'));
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

test('non-production configuration retains local development defaults', () => {
  assert.deepEqual(validateProductionConfig({
    NODE_ENV: 'development',
    APP_URL: 'http://localhost:3000',
    CORS_ORIGIN: 'http://localhost:3000',
    WEBAUTHN_RP_ID: 'localhost',
    WEBAUTHN_ORIGIN: 'http://localhost:3000',
  }), []);
});
