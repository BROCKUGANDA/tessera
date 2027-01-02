import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from './rateLimit.js';

interface Result {
  statusCode: number;
  headers: Map<string, string>;
  nextCalled: boolean;
}

async function send(limiter: ReturnType<typeof rateLimit>, overrides: Partial<Request> = {}): Promise<Result> {
  const result: Result = { statusCode: 200, headers: new Map(), nextCalled: false };
  const req = {
    ip: '203.0.113.10',
    method: 'GET',
    baseUrl: '/api/v1',
    path: '/profile',
    socket: { remoteAddress: '203.0.113.10' },
    ...overrides,
  } as Request;
  if (typeof overrides.ip === 'string' && !overrides.socket) {
    (req as { socket?: { remoteAddress?: string } }).socket = { remoteAddress: overrides.ip };
  }
  const res = {
    setHeader(name: string, value: string) {
      result.headers.set(name.toLowerCase(), value);
      return this;
    },
    status(code: number) {
      result.statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  const next = (() => { result.nextCalled = true; }) as NextFunction;
  await limiter(req, res, next);
  return result;
}

test('rate-limit policies keep independent token buckets', async () => {
  const firstPolicy = rateLimit({ capacity: 1, refillPerSecond: 1 });
  const secondPolicy = rateLimit({ capacity: 1, refillPerSecond: 1 });

  const client = { ip: '203.0.113.41' };
  assert.equal((await send(firstPolicy, client)).statusCode, 200);
  assert.equal((await send(secondPolicy, client)).statusCode, 200);
  assert.equal((await send(firstPolicy, client)).statusCode, 429);
});

test('requests at different paths share the mounted limiter budget', async () => {
  const limiter = rateLimit({ capacity: 1, refillPerSecond: 1 });

  const client = { ip: '203.0.113.42' };
  assert.equal((await send(limiter, { ...client, path: '/profile' })).statusCode, 200);
  assert.equal((await send(limiter, { ...client, path: '/settings', route: { path: '/settings' } as Request['route'] })).statusCode, 429);
});

test('rate-limit tokens refill at the configured rate', async () => {
  const limiter = rateLimit({ capacity: 1, refillPerSecond: 1 });
  const originalNow = Date.now;
  let now = 10_000;
  Date.now = () => now;

  try {
    const client = { ip: '203.0.113.43' };
    assert.equal((await send(limiter, client)).statusCode, 200);
    assert.equal((await send(limiter, client)).statusCode, 429);
    now += 1_000;
    assert.equal((await send(limiter, client)).statusCode, 200);
  } finally {
    Date.now = originalNow;
  }
});

test('rate-limit bucket capacity never evicts an active client budget', async () => {
  const limiter = rateLimit({ capacity: 1, refillPerSecond: 1 });
  const originalNow = Date.now;
  let now = 20_000;
  Date.now = () => now;

  try {
    assert.equal((await send(limiter, { ip: '198.51.100.1' })).statusCode, 200);
    for (let index = 2; index <= 20_001; index += 1) {
      await send(limiter, { ip: `198.51.${Math.floor(index / 256)}.${index % 256}` });
    }

    const activeClient = await send(limiter, { ip: '198.51.100.1' });
    assert.equal(activeClient.statusCode, 429);
    assert.equal(activeClient.nextCalled, false);

    const newClient = await send(limiter, { ip: '192.0.2.200' });
    assert.equal(newClient.statusCode, 429);
    assert.equal(newClient.headers.get('x-ratelimit-remaining'), '0');

    now += 1_000;
    assert.equal((await send(limiter, { ip: '192.0.2.201' })).statusCode, 200);
  } finally {
    Date.now = originalNow;
  }
});
