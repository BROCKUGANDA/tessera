import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { tenantAls } from '../../db/index.ts';
import { RequestSlotLimiter } from '../../db/requestSlots.ts';
import { createMemoryRateLimitStore, createPostgresRateLimitStore, rateLimit } from './rateLimit.js';

interface Result {
  statusCode: number;
  headers: Map<string, string>;
  nextCalled: boolean;
  body?: unknown;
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
    json(body: unknown) {
      result.body = body;
      return this;
    },
  } as unknown as Response;
  const next = (() => { result.nextCalled = true; }) as NextFunction;
  await limiter(req, res, next);
  return result;
}

test('two limiters sharing one store enforce one shared bucket budget (CR-012)', async () => {
  const shared = createMemoryRateLimitStore();
  const first = rateLimit({ name: 'api.v1', capacity: 1, refillPerSecond: 1 }, shared);
  const second = rateLimit({ name: 'api.v1', capacity: 1, refillPerSecond: 1 }, shared);

  assert.equal((await send(first, { ip: '203.0.113.201' })).statusCode, 200);
  const blocked = await send(second, { ip: '203.0.113.201' });
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.headers.get('retry-after'), '1');
});

test('request slot limiter queues excess waiters and hands released slots to them in order', async () => {
  const limiter = new RequestSlotLimiter(2);
  assert.equal(await limiter.acquire(100), true);
  assert.equal(await limiter.acquire(100), true);
  assert.equal(limiter.activeCount, 2);

  const order: number[] = [];
  const first = limiter.acquire(1_000).then((granted) => {
    order.push(1);
    return granted;
  });
  const second = limiter.acquire(1_000).then((granted) => {
    order.push(2);
    return granted;
  });
  assert.equal(limiter.waitingCount, 2);
  assert.equal(limiter.activeCount, 2);

  limiter.release();
  assert.equal(await first, true);
  assert.equal(limiter.activeCount, 2);
  limiter.release();
  assert.equal(await second, true);
  assert.deepEqual(order, [1, 2]);
  assert.equal(limiter.waitingCount, 0);

  limiter.release();
  limiter.release();
  assert.equal(limiter.activeCount, 0);
});

test('request slot limiter fails fast on timeout and keeps counts consistent', async () => {
  const limiter = new RequestSlotLimiter(1);
  assert.equal(await limiter.acquire(100), true);

  const startedAt = Date.now();
  assert.equal(await limiter.acquire(25), false);
  assert.ok(Date.now() - startedAt < 1_000);
  assert.equal(limiter.waitingCount, 0);
  assert.equal(limiter.activeCount, 1);

  limiter.release();
  assert.equal(limiter.activeCount, 0);
  // A slot released after a waiter timed out must not be double-granted.
  assert.equal(await limiter.acquire(100), true);
  limiter.release();
  assert.equal(limiter.activeCount, 0);
});

test('request slot limiter rejects a non-positive limit', () => {
  assert.throws(() => new RequestSlotLimiter(0), /positive integer/);
  assert.throws(() => new RequestSlotLimiter(1.5), /positive integer/);
});

test('Postgres rate-limit store reuses the checked-out request client instead of the pool', async () => {
  const queries: string[] = [];
  const fakeClient = {
    query: async (text: string) => {
      queries.push(text);
      return { rows: [{ allowed: true, retry_after_seconds: 0, remaining: 2 }] };
    },
  };
  const store = createPostgresRateLimitStore();
  const decision = await tenantAls.run(
    { client: fakeClient as never, db: null as never, tenantId: 'org_test', platformAdmin: false },
    () => store.consume('tenant-reuse', { capacity: 3, refillPerSecond: 1 }),
  );
  assert.equal(decision.allowed, true);
  assert.equal(decision.remaining, 2);
  assert.equal(queries.length, 1);
  assert.match(queries[0]!, /consume_rate_limit_bucket/);
});
