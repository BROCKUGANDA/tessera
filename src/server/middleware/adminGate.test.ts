import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Response } from 'express';
import type { AuthedRequest, AuthActor } from './auth.ts';
import { adminSessionCookie, requireAdminSurface } from './adminGate.ts';

function actor(role: AuthActor['role'], platformRole: AuthActor['platformRole'] = 'user', isSandbox = false): AuthActor {
  return {
    userId: 'usr_test',
    uid: 'test',
    email: 'test@example.com',
    displayName: 'Test User',
    organizationId: 'org_test',
    role,
    platformRole,
    isSandbox,
    accountStatus: 'active',
  };
}

async function run(
  surface: 'org' | 'platform',
  actorValue: AuthActor,
  path = '/api/v1/org/overview',
): Promise<{ status: number; nextCalled: boolean; error: string | null }> {
  const result = { status: 200, nextCalled: false, error: null as string | null };
  const req = {
    method: 'GET',
    originalUrl: path,
    path,
    actor: actorValue,
  } as unknown as AuthedRequest;
  const res = {
    status(code: number) {
      result.status = code;
      return this;
    },
    json(body: { error?: string }) {
      result.error = body?.error ?? null;
      return this;
    },
  } as unknown as Response;
  const next = (() => {
    result.nextCalled = true;
  }) as NextFunction;
  requireAdminSurface(surface)(req, res, next);
  return result;
}

test('normal members cannot pass organization or platform admin surfaces', async () => {
  for (const role of ['member', 'relationship_manager'] as const) {
    const org = await run('org', actor(role));
    assert.equal(org.status, 403);
    assert.equal(org.nextCalled, false);
    const platform = await run('platform', actor(role), '/api/v1/platform/overview');
    assert.equal(platform.status, 403);
    assert.equal(platform.nextCalled, false);
  }
});

test('organization admins pass the org surface but not platform', async () => {
  const org = await run('org', actor('org_admin'));
  assert.equal(org.status, 200);
  assert.equal(org.nextCalled, true);
  const platform = await run('platform', actor('org_admin'), '/api/v1/platform/overview');
  assert.equal(platform.status, 403);
  assert.equal(platform.nextCalled, false);
});

test('platform admins pass both surfaces', async () => {
  const org = await run('org', actor('platform_admin', 'platform_admin'));
  assert.equal(org.status, 200);
  assert.equal(org.nextCalled, true);
  const platform = await run('platform', actor('platform_admin', 'platform_admin'), '/api/v1/platform/overview');
  assert.equal(platform.status, 200);
  assert.equal(platform.nextCalled, true);
});

test('admin surface responses refresh the session cookie and issue a CSRF cookie', () => {
  const headers: Array<[string, string]> = [];
  const req = {
    headers: { cookie: 'tessera_csrf=existing-token-1234567890' },
    actor: { ...actor('org_admin'), authSource: 'cookie' as const, sessionToken: 'session.jwt.value', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() },
    sessionToken: 'session.jwt.value',
  } as unknown as AuthedRequest;
  const res = {
    append(name: string, value: string) {
      headers.push([name, value]);
    },
  } as unknown as Response;
  let nextCalled = false;
  adminSessionCookie(req, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.ok(headers.some(([name, value]) => name === 'Set-Cookie' && value.startsWith('tessera_session=session.jwt.value')));
  assert.ok(headers.some(([name, value]) => name === 'Set-Cookie' && value.startsWith('tessera_csrf=existing-token-1234567890')));
});

test('admin session cookie middleware skips non-admin actors', () => {
  const headers: Array<[string, string]> = [];
  const req = { headers: {}, actor: actor('member') } as unknown as AuthedRequest;
  const res = { append(name: string, value: string) { headers.push([name, value]); } } as unknown as Response;
  let nextCalled = false;
  adminSessionCookie(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(headers.length, 0);
});

test('sandbox platform personas stay restricted to platform preview paths', async () => {
  const sandbox = actor('platform_admin', 'user', true);
  const org = await run('org', sandbox);
  assert.equal(org.status, 403);
  assert.equal(org.nextCalled, false);
  const platform = await run('platform', sandbox, '/api/v1/platform/overview');
  assert.equal(platform.status, 200);
  assert.equal(platform.nextCalled, true);
});
