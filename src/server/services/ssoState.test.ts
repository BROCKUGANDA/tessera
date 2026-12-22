import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import test from 'node:test';
import { createWorkosSsoRouter } from '../routes/workosSso.ts';

const COOKIE_NAME = 'tessera_sso_state';
const STATE_TTL_MS = 10 * 60 * 1000;

type TestDependencies = {
  isConfigured: () => boolean;
  buildAuthorizationUrl: (params: { state?: string }) => { configured: boolean; url: string | null };
  exchangeCode: (code: string) => Promise<{ configured: boolean; profile: { id: string; email: string; firstName?: string; lastName?: string } | null }>;
  establishSession: () => Promise<{
    mfaRequired: false;
    token: string;
    userId: string;
    organizationId: string;
    role: string;
    displayName: string;
    email: string;
  }>;
  now: () => number;
};

function makeDependencies(now: () => number = Date.now) {
  const exchanges: string[] = [];
  const dependencies: TestDependencies = {
    isConfigured: () => true,
    buildAuthorizationUrl: ({ state }) => ({
      configured: true,
      url: `https://idp.example/authorize?state=${encodeURIComponent(state ?? '')}`,
    }),
    exchangeCode: async (code) => {
      exchanges.push(code);
      return {
        configured: true,
        profile: { id: 'workos_test_user', email: 'member@example.com', firstName: 'Test', lastName: 'Member' },
      };
    },
    establishSession: async () => ({
      mfaRequired: false,
      token: 'test-session-token',
      userId: 'usr_test',
      organizationId: 'org_test',
      role: 'member',
      displayName: 'Test Member',
      email: 'member@example.com',
    }),
    now,
  };
  return { dependencies, exchanges };
}

async function withRouter<T>(
  dependencies: TestDependencies,
  action: (baseUrl: string) => Promise<T>,
  production = false,
): Promise<{ value: T; providerCalls: number }> {
  const previousNodeEnv = process.env['NODE_ENV'];
  const previousAppUrl = process.env['APP_URL'];
  const previousFetch = globalThis.fetch;
  let providerCalls = 0;
  process.env['NODE_ENV'] = production ? 'production' : 'test';
  process.env['APP_URL'] = 'http://localhost:3000';
  globalThis.fetch = (async (input, init) => {
    if (String(input).startsWith('http://127.0.0.1:')) return previousFetch(input, init);
    providerCalls += 1;
    return new Response(JSON.stringify({ error: 'unexpected provider request' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const app = express();
  app.use('/api/v1', createWorkosSsoRouter(dependencies as never));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port.');

  try {
    const result = await action(`http://127.0.0.1:${address.port}`);
    return { value: result, providerCalls };
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    globalThis.fetch = previousFetch;
    if (previousNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = previousNodeEnv;
    if (previousAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = previousAppUrl;
  }
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get('set-cookie');
  assert.ok(setCookie, 'authorization response should set the state cookie');
  return setCookie.split(';', 1)[0]!;
}

async function beginAuthorization(baseUrl: string, nextPath = '/app/home') {
  const response = await fetch(
    `${baseUrl}/api/v1/auth/workos/authorize?connection=conn_test&state=${encodeURIComponent(nextPath)}`,
  );
  assert.equal(response.status, 200, await response.clone().text());
  const payload = (await response.json()) as { url: string };
  const state = new URL(payload.url).searchParams.get('state');
  assert.ok(state);
  return { state, cookie: cookiePair(response), setCookie: response.headers.get('set-cookie')! };
}

async function callback(baseUrl: string, state: string, cookie?: string) {
  return fetch(`${baseUrl}/api/v1/auth/workos/callback?code=auth_code&state=${encodeURIComponent(state)}`, {
    headers: cookie ? { cookie } : undefined,
    redirect: 'manual',
  });
}

test('authorize creates a fresh browser-bound state cookie with production security attributes', async () => {
  const { dependencies } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const started = await beginAuthorization(baseUrl, '/app/projects');
    assert.notEqual(started.state, '/app/projects');
    assert.match(started.setCookie, /HttpOnly/i);
    assert.match(started.setCookie, /SameSite=Lax/i);
    assert.match(started.setCookie, /Secure/i);
    assert.match(started.setCookie, /Path=\/api\/v1\/auth\/workos\/callback/i);
    assert.match(started.setCookie, /Max-Age=600/i);
    assert.ok(started.cookie.startsWith(`${COOKIE_NAME}=`));
  }, true);
});

test('valid callback state exchanges once and preserves the safe next path', async () => {
  const { dependencies, exchanges } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const started = await beginAuthorization(baseUrl, '/app/projects');
    const response = await callback(baseUrl, started.state, started.cookie);
    assert.equal(response.status, 302);
    assert.equal(exchanges.length, 1);
    assert.equal(exchanges[0], 'auth_code');
    assert.match(response.headers.get('location') ?? '', /\/auth\/sso-complete#token=test-session-token&next=%2Fapp%2Fprojects/);
    assert.match(response.headers.get('set-cookie') ?? '', /Expires=Thu, 01 Jan 1970/i);
  });
});

test('callback attempts consume the state cookie even when the provider omits its code', async () => {
  const { dependencies, exchanges } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const started = await beginAuthorization(baseUrl, '/app/no-code');
    const response = await fetch(
      `${baseUrl}/api/v1/auth/workos/callback?state=${encodeURIComponent(started.state)}`,
      { headers: { cookie: started.cookie }, redirect: 'manual' },
    );
    assert.match(response.headers.get('location') ?? '', /sso=missing_code/);
    assert.match(response.headers.get('set-cookie') ?? '', /Expires=Thu, 01 Jan 1970/i);
    assert.equal(exchanges.length, 0);
  });
});

test('rate-limited callback attempts still clear the browser state cookie', async () => {
  const { dependencies, exchanges } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const responses = await Promise.all(
      Array.from({ length: 31 }, () => callback(baseUrl, 'invalid-state', `${COOKIE_NAME}=invalid-state`)),
    );
    const rejected = responses.find((response) => response.status === 429);
    assert.ok(rejected, 'the callback rate limit should reject the request over capacity');
    assert.match(rejected.headers.get('set-cookie') ?? '', /Expires=Thu, 01 Jan 1970/i);
    assert.equal(exchanges.length, 0);
  });
});

test('missing browser state rejects callback before provider exchange and clears the cookie', async () => {
  const { dependencies, exchanges } = makeDependencies();
  const result = await withRouter(dependencies, async (baseUrl) => {
    const response = await callback(baseUrl, 'v1.malformed.state');
    assert.equal(response.status, 302);
    assert.match(response.headers.get('location') ?? '', /sso=invalid_state/);
    assert.equal(exchanges.length, 0);
    assert.match(response.headers.get('set-cookie') ?? '', /Expires=Thu, 01 Jan 1970/i);
  });
  assert.equal(result.providerCalls, 0);
});

test('mismatched and malformed state values are rejected before exchange', async () => {
  const { dependencies, exchanges } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const first = await beginAuthorization(baseUrl, '/app/one');
    const second = await beginAuthorization(baseUrl, '/app/two');
    const mismatch = await callback(baseUrl, first.state, second.cookie);
    assert.match(mismatch.headers.get('location') ?? '', /sso=invalid_state/);
    const malformedCookie = `${COOKIE_NAME}=not-a-valid-state`;
    const malformed = await callback(baseUrl, 'not-a-valid-state', malformedCookie);
    assert.match(malformed.headers.get('location') ?? '', /sso=invalid_state/);
    assert.equal(exchanges.length, 0);
  });
});

test('expired state is rejected before exchange', async () => {
  let now = 1_800_000_000_000;
  const { dependencies, exchanges } = makeDependencies(() => now);
  await withRouter(dependencies, async (baseUrl) => {
    const started = await beginAuthorization(baseUrl, '/app/expired');
    now += STATE_TTL_MS + 1;
    const response = await callback(baseUrl, started.state, started.cookie);
    assert.match(response.headers.get('location') ?? '', /sso=invalid_state/);
    assert.equal(exchanges.length, 0);
  });
});

test('replayed callback without its consumed browser cookie is rejected', async () => {
  const { dependencies, exchanges } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const started = await beginAuthorization(baseUrl, '/app/replay');
    const first = await callback(baseUrl, started.state, started.cookie);
    assert.equal(first.status, 302);
    const replay = await callback(baseUrl, started.state);
    assert.match(replay.headers.get('location') ?? '', /sso=invalid_state/);
    assert.equal(exchanges.length, 1);
  });
});

test('unsafe next paths fall back to the application home route', async () => {
  const { dependencies } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const started = await beginAuthorization(baseUrl, '//attacker.example');
    const response = await callback(baseUrl, started.state, started.cookie);
    assert.match(response.headers.get('location') ?? '', /next=%2Fapp%2Fhome/);
  });
});

test('independent browser flows cannot use each other’s state cookies', async () => {
  const { dependencies, exchanges } = makeDependencies();
  await withRouter(dependencies, async (baseUrl) => {
    const browserA = await beginAuthorization(baseUrl, '/app/a');
    const browserB = await beginAuthorization(baseUrl, '/app/b');
    const crossed = await callback(baseUrl, browserA.state, browserB.cookie);
    assert.match(crossed.headers.get('location') ?? '', /sso=invalid_state/);
    assert.equal(exchanges.length, 0);
  });
});
