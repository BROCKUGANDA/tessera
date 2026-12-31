
import test from 'node:test';
import assert from 'node:assert/strict';
import http, { type Server } from 'node:http';
import {
  encryptOauthClientSecret,
  decryptOauthClientSecret,
  oauthCacheGet,
  oauthCachePut,
  oauthCacheInvalidate,
  oauthCacheSize,
  fetchA2aOauthToken,
  resolveOauthBearer,
} from './a2aOauth.ts';

const ORG_A = 'org_a';
const ORG_B = 'org_b';
const REMOTE = 'ra_test';

async function startLoopback(server: Server): Promise<{ baseUrl: string; restore: () => Promise<void> }> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  // The internal test-agent URL allowlist is anchored to this env var; point it
  // at this test's ephemeral port instead of requiring a fixed :3000 listener.
  const previous = process.env['A2A_TEST_AGENT_BASE_URL'];
  process.env['A2A_TEST_AGENT_BASE_URL'] = baseUrl;
  return {
    baseUrl,
    restore: async () => {
      if (previous === undefined) delete process.env['A2A_TEST_AGENT_BASE_URL'];
      else process.env['A2A_TEST_AGENT_BASE_URL'] = previous;
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function fakeAuditLog(): { calls: any[]; audit: (p: any) => Promise<string> } {
  const calls: any[] = [];
  return {
    calls,
    audit: async (p: any) => {
      calls.push(p);
      return 'aud_1';
    },
  };
}

function makeEntry(token = 'tok_1', ttlMs = 60_000): any {
  return { accessToken: token, tokenType: 'Bearer', expiresAtMs: Date.now() + ttlMs, scope: null, fetchedAtMs: Date.now() };
}

test('oauth secret envelope encrypts only when WEBHOOK_SECRET_ENCRYPTION_KEY is set', () => {
  const saved = process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
  process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'] = '';
  try {
    const raw = encryptOauthClientSecret('s3cret');
    assert.equal(raw, 's3cret');
    assert.equal(decryptOauthClientSecret('s3cret'), 's3cret');
  } finally {
    process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'] = saved;
  }
});

test('oauth secret envelope roundtrips with the encryption key configured', () => {
  const saved = process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'];
  process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'] = 'unit-test-key';
  try {
    const enc = encryptOauthClientSecret('s3cret');
    assert.ok(enc.startsWith('enc:v1:'), enc);
    assert.notEqual(enc, 's3cret');
    assert.equal(decryptOauthClientSecret(enc), 's3cret');
    // legacy raw rows pass through untouched
    assert.equal(decryptOauthClientSecret('legacy-raw'), 'legacy-raw');
  } finally {
    process.env['WEBHOOK_SECRET_ENCRYPTION_KEY'] = saved;
  }
});

test('token cache is tenant-scoped and expires entries by TTL', () => {
  oauthCachePut(ORG_A, REMOTE, null, makeEntry('a_tok', 60_000));
  oauthCachePut(ORG_B, REMOTE, null, makeEntry('b_tok', 60_000));
  assert.equal(oauthCacheGet(ORG_A, REMOTE, null)?.accessToken, 'a_tok');
  assert.equal(oauthCacheGet(ORG_B, REMOTE, null)?.accessToken, 'b_tok');
  oauthCachePut(ORG_A, REMOTE, 'sector_only', makeEntry('scoped_tok', 60_000));
  assert.equal(oauthCacheGet(ORG_A, REMOTE, 'sector_only')?.accessToken, 'scoped_tok');
  assert.equal(oauthCacheGet(ORG_A, REMOTE, null)?.accessToken, 'a_tok');
  oauthCachePut(ORG_A, REMOTE, null, makeEntry('expired', -5_000));
  assert.equal(oauthCacheGet(ORG_A, REMOTE, null), undefined);
  oauthCacheInvalidate(ORG_B, REMOTE);
  assert.equal(oauthCacheGet(ORG_B, REMOTE, null), undefined);
  assert.ok(oauthCacheSize() >= 0);
});

test('oauthCacheInvalidate drops every scope variant of one peer only', () => {
  oauthCachePut(ORG_A, REMOTE, null, makeEntry('x'));
  oauthCachePut(ORG_A, REMOTE, 'a', makeEntry('y'));
  oauthCachePut(ORG_A, 'ra_other', null, makeEntry('z'));
  oauthCacheInvalidate(ORG_A, REMOTE);
  assert.equal(oauthCacheGet(ORG_A, REMOTE, null), undefined);
  assert.equal(oauthCacheGet(ORG_A, REMOTE, 'a'), undefined);
  assert.equal(oauthCacheGet(ORG_A, 'ra_other', null)?.accessToken, 'z');
  oauthCacheInvalidate(ORG_A, 'ra_other');
});

test('fetchA2aOauthToken rejects incomplete config before any network call', async () => {
  const log = fakeAuditLog();
  const res = await fetchA2aOauthToken({
    organizationId: ORG_A,
    actorLabel: 'tester',
    remoteAgentId: REMOTE,
    remoteName: 'Peer',
    isInternalTestAgent: false,
    config: { clientId: 'cid', clientSecretStored: undefined, tokenEndpoint: undefined, scopes: [] },
    audit: log.audit,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
  assert.equal(log.calls.length, 0);
});

test('fetchA2aOauthToken blocks loopback token endpoints unless internal test agent', async () => {
  const log = fakeAuditLog();
  const res = await fetchA2aOauthToken({
    organizationId: ORG_A,
    actorLabel: 'tester',
    remoteAgentId: REMOTE,
    remoteName: 'Peer',
    isInternalTestAgent: false,
    config: { clientId: 'cid', clientSecretStored: 'raw-secret', tokenEndpoint: 'http://127.0.0.1:3000/api/a2a/remote-test-agent/oauth-dummy/token', scopes: [] },
    audit: log.audit,
  });
  assert.equal(res.ok, false);
  assert.equal(log.calls.length, 0);
});

test('fetchA2aOauthToken exchanges client credentials against the token endpoint', async () => {
  const log = fakeAuditLog();
  let seen: { authorization?: string; body?: string; contentType?: string } = {};
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen = { authorization: String(req.headers['authorization'] ?? ''), contentType: String(req.headers['content-type'] ?? ''), body: raw };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ access_token: 'dummy_token_123', token_type: 'Bearer', expires_in: 300, scope: 'sector_only' }));
    });
  });
  const { baseUrl, restore } = await startLoopback(server);
  try {
    const res = await fetchA2aOauthToken({
      organizationId: ORG_A,
      actorLabel: 'tester',
      remoteAgentId: REMOTE,
      remoteName: 'Peer',
      isInternalTestAgent: true,
      config: { clientId: 'cid', clientSecretStored: encryptOauthClientSecret('s3cret'), tokenEndpoint: `${baseUrl}/api/a2a/remote-test-agent/oauth-dummy/token`, scopes: ['sector_only'] },
      scope: 'sector_only',
      audit: log.audit,
    });
    assert.equal(res.ok, true);
    assert.equal(res.accessToken, 'dummy_token_123');
    assert.equal(res.tokenType, 'Bearer');
    assert.ok(res.expiresAtMs && res.expiresAtMs > Date.now());
    assert.equal(res.scope, 'sector_only');
    assert.ok(seen.authorization?.startsWith('Basic '));
    const basic = Buffer.from(seen.authorization!.slice(6), 'base64').toString('utf8');
    assert.equal(basic, 'cid:s3cret');
    assert.ok(seen.body!.includes('grant_type=client_credentials'));
    assert.ok(seen.body!.includes('scope=sector_only'));
    assert.ok(String(seen.contentType).includes('application/x-www-form-urlencoded'));
    assert.equal(log.calls.length, 1);
    assert.equal(log.calls[0].action, 'oauth.token_exchanged');
    assert.equal(log.calls[0].outcome, 'allowed');
    assert.equal(log.calls[0].resourceId, REMOTE);
    assert.ok(!JSON.stringify(log.calls).includes('dummy_token_123'));
  } finally {
    await restore();
  }
});

test('fetchA2aOauthToken fails on rejected grant and audits error outcome', async () => {
  const log = fakeAuditLog();
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.statusCode = 401;
    res.end(JSON.stringify({ error: 'invalid_client' }));
  });
  const { baseUrl, restore } = await startLoopback(server);
  try {
    const res = await fetchA2aOauthToken({
      organizationId: ORG_A,
      actorLabel: 'tester',
      remoteAgentId: REMOTE,
      remoteName: 'Peer',
      isInternalTestAgent: true,
      config: { clientId: 'cid', clientSecretStored: 'raw-secret', tokenEndpoint: `${baseUrl}/api/a2a/remote-test-agent/oauth-dummy/token`, scopes: [] },
      audit: log.audit,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 401);
    assert.equal(log.calls.length, 1);
    assert.equal(log.calls[0].outcome, 'error');
    assert.ok(!JSON.stringify(log.calls).includes('raw-secret'));
  } finally {
    await restore();
  }
});

test('fetchA2aOauthToken fails when the endpoint returns no access_token', async () => {
  const log = fakeAuditLog();
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ token_type: 'Bearer' }));
  });
  const { baseUrl, restore } = await startLoopback(server);
  try {
    const res = await fetchA2aOauthToken({
      organizationId: ORG_A,
      actorLabel: 'tester',
      remoteAgentId: REMOTE,
      remoteName: 'Peer',
      isInternalTestAgent: true,
      config: { clientId: 'cid', clientSecretStored: 'raw-secret', tokenEndpoint: `${baseUrl}/api/a2a/remote-test-agent/oauth-dummy/token`, scopes: [] },
      audit: log.audit,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 502);
  } finally {
    await restore();
  }
});

test('resolveOauthBearer serves tenant-scoped cache and refreshes once on demand', async () => {
  const log = fakeAuditLog();
  let fetchCalls = 0;
  const fetchFn: typeof fetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ access_token: `tok_${fetchCalls}`, expires_in: 60 }), { headers: { 'content-type': 'application/json' } });
  };
  const base = {
    organizationId: ORG_A,
    actorLabel: 'tester',
    remoteAgentId: REMOTE,
    remoteName: 'Peer',
    isInternalTestAgent: true,
    config: { clientId: 'cid', clientSecretStored: 'raw-secret', tokenEndpoint: 'http://127.0.0.1:3000/api/a2a/remote-test-agent/oauth-dummy/token', scopes: ['sector_only'] },
    audit: log.audit,
    fetchFn,
  };
  const first = await resolveOauthBearer({ ...base, scope: 'sector_only' });
  assert.equal(first.ok, true);
  assert.equal(first.accessToken, 'tok_1');
  const second = await resolveOauthBearer({ ...base, scope: 'sector_only' });
  assert.equal(second.accessToken, 'tok_1');
  assert.equal(fetchCalls, 1);
  oauthCacheInvalidate(ORG_A, REMOTE);
  const refreshed = await resolveOauthBearer({ ...base, scope: 'sector_only', forceRefresh: true });
  assert.equal(refreshed.accessToken, 'tok_2');
  assert.equal(fetchCalls, 2);
  // a different tenant never sees this peer's cached token
  const otherTenant = await resolveOauthBearer({ ...base, organizationId: ORG_B, scope: 'sector_only' });
  assert.equal(otherTenant.accessToken, 'tok_3');
  assert.equal(fetchCalls, 3);
});
