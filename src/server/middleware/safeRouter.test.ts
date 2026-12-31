import assert from 'node:assert/strict';
import test from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createSafeRouter } from './safeRouter.ts';

test('safe router forwards sync throws and async rejections to the error handler', async () => {
  const app = express();
  const router = createSafeRouter();
  router.get('/sync', () => {
    throw new Error('sync boom');
  });
  router.get('/async', async () => {
    throw new Error('async boom');
  });
  app.use('/api', router);
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'caught', message: err instanceof Error ? err.message : 'unknown' });
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const sync = await fetch(`${base}/api/sync`);
    assert.equal(sync.status, 500);
    assert.deepEqual(await sync.json(), { error: 'caught', message: 'sync boom' });
    const asyncRes = await fetch(`${base}/api/async`);
    assert.equal(asyncRes.status, 500);
    assert.deepEqual(await asyncRes.json(), { error: 'caught', message: 'async boom' });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
