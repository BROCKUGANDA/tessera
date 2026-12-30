import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { createMemoryRateLimitStore, rateLimit } from './rateLimit.js';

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
