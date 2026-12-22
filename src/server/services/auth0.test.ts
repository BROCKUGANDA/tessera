import assert from 'node:assert/strict';
import test from 'node:test';
import { auth } from 'express-openid-connect';
import { getAuth0Config, getAuth0IdentityKey, isTrustedMutationOrigin, sanitizeAuth0ReturnTo } from './auth0.ts';

const validAuth0Environment = {
  NODE_ENV: 'production',
  APP_BASE_URL: 'https://tessera.aiazimara.com',
  AUTH0_DOMAIN: 'dev-tenant.example.auth0.com',
  AUTH0_CLIENT_ID: 'test-client-id',
  AUTH0_CLIENT_SECRET: 'test-client-secret',
  AUTH0_SECRET: 'a'.repeat(64),
};

test('Auth0 config uses the configured regular-web client and registered routes', () => {
  const config = getAuth0Config(validAuth0Environment);

  assert.ok(config);
  assert.equal(config.issuerBaseURL, 'https://dev-tenant.example.auth0.com');
  assert.equal(config.baseURL, 'https://tessera.aiazimara.com');
  assert.equal(config.clientAuthMethod, 'client_secret_post');
  assert.equal(config.routes.login, false);
  assert.equal(config.routes.callback, '/auth/callback');
  assert.equal(config.routes.logout, '/auth/logout');
  assert.equal(config.routes.postLogoutRedirect, '/');
  assert.equal(config.session.cookie.httpOnly, true);
  assert.equal(config.session.cookie.sameSite, 'Lax');
  assert.equal(config.session.cookie.secure, true);
  assert.doesNotThrow(() => auth(config));
});

test('Auth0 config fails closed for partial values without echoing secret contents', () => {
  assert.equal(getAuth0Config({ NODE_ENV: 'development' }), null);

  assert.throws(
    () => getAuth0Config({ ...validAuth0Environment, AUTH0_CLIENT_SECRET: '' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /AUTH0_CLIENT_SECRET/);
      assert.doesNotMatch(error.message, /test-client-secret|a{32}/);
      return true;
    },
  );
});

test('Auth0 config stays disabled when only secret values are present', () => {
  assert.equal(getAuth0Config({
    NODE_ENV: 'development',
    AUTH0_CLIENT_SECRET: 'test-client-secret',
    AUTH0_SECRET: 'a'.repeat(64),
  }), null);
});

test('Auth0 config rejects insecure production origins and weak cookie secrets', () => {
  assert.throws(() => getAuth0Config({ ...validAuth0Environment, APP_BASE_URL: 'http://tessera.aiazimara.com' }), /HTTPS/);
  assert.throws(() => getAuth0Config({ ...validAuth0Environment, APP_BASE_URL: 'https://tessera.aiazimara.com:80' }), /HTTPS origin/);
  assert.throws(() => getAuth0Config({ ...validAuth0Environment, AUTH0_SECRET: 'short' }), /at least 32 characters/);
});

test('Auth0 user keys remain namespaced by issuer and subject, not email', () => {
  const first = getAuth0IdentityKey('https://tenant-one.auth0.com/', 'google-oauth2|same-user');
  const second = getAuth0IdentityKey('https://tenant-two.auth0.com/', 'google-oauth2|same-user');

  assert.equal(first, 'auth0:tenant-one.auth0.com:google-oauth2|same-user');
  assert.notEqual(first, second);
  assert.notEqual(first, getAuth0IdentityKey('https://tenant-one.auth0.com/', 'auth0|same-user'));
  assert.throws(() => getAuth0IdentityKey('http://tenant-one.auth0.com/', 'subject'), /HTTPS issuer/);
});

test('unsafe cookie-authenticated API requests require the exact configured origin', () => {
  assert.equal(isTrustedMutationOrigin('POST', 'https://tessera.aiazimara.com', 'https://tessera.aiazimara.com'), true);
  assert.equal(isTrustedMutationOrigin('DELETE', 'https://evil.example', 'https://tessera.aiazimara.com'), false);
  assert.equal(isTrustedMutationOrigin('POST', undefined, 'https://tessera.aiazimara.com'), false);
  assert.equal(isTrustedMutationOrigin('POST', 'https://tessera.aiazimara.com:444', 'https://tessera.aiazimara.com'), false);
  assert.equal(isTrustedMutationOrigin('GET', undefined, 'https://tessera.aiazimara.com'), true);
});

test('Auth0 login return paths remain local to the application', () => {
  assert.equal(sanitizeAuth0ReturnTo('/app/home?tab=overview'), '/app/home?tab=overview');
  assert.equal(sanitizeAuth0ReturnTo('//evil.example/path'), '/app/home');
  assert.equal(sanitizeAuth0ReturnTo('https://evil.example/path'), '/app/home');
  assert.equal(sanitizeAuth0ReturnTo('/\\evil.example/path'), '/app/home');
  assert.equal(sanitizeAuth0ReturnTo('/..//evil.example/path'), '/app/home');
});
