import assert from 'node:assert/strict';
import test from 'node:test';
import { apiFetch } from './firebase.ts';

function response(status: number): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
  } as Response;
}

test('apiFetch retries safe GET requests on transient failures', async () => {
  const originalFetch = globalThis.fetch;
  const originalRandom = Math.random;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return calls < 3 ? response(503) : response(200);
  }) as typeof fetch;
  Math.random = () => 0;
  try {
    const res = await apiFetch('/api/v1/notifications');
    assert.equal(res.status, 200);
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
    Math.random = originalRandom;
  }
});

test('apiFetch echoes the CSRF cookie on mutations', async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = (globalThis as { document?: unknown }).document;
  let sentHeader: string | null = null;
  (globalThis as { document?: unknown }).document = { cookie: 'tessera_csrf=csrf-token-1234567890' };
  globalThis.fetch = (async (_input: string, init?: RequestInit) => {
    sentHeader = new Headers(init?.headers).get('X-CSRF-Token');
    return response(200);
  }) as typeof fetch;
  try {
    await apiFetch('/api/v1/org/teams', { method: 'POST', body: JSON.stringify({ name: 'Probe' }) });
    assert.equal(sentHeader, 'csrf-token-1234567890');
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as { document?: unknown }).document = originalDocument;
  }
});

test('apiFetch never retries POST mutations', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return response(503);
  }) as typeof fetch;
  try {
    const res = await apiFetch('/api/v1/notifications/read-all', { method: 'POST' });
    assert.equal(res.status, 503);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
