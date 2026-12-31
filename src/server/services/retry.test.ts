import assert from 'node:assert/strict';
import test from 'node:test';
import { backoffDelayMs } from '../../domain/backoff.ts';
import { isRetryableHttpStatus, withRetry } from './retry.ts';

test('backoff grows exponentially and caps', () => {
  assert.equal(backoffDelayMs(1, 100, 1000, false), 100);
  assert.equal(backoffDelayMs(2, 100, 1000, false), 200);
  assert.equal(backoffDelayMs(3, 100, 1000, false), 400);
  assert.equal(backoffDelayMs(10, 100, 1000, false), 1000);
});

test('withRetry retries retryable failures and succeeds on a later attempt', async () => {
  let attempts = 0;
  const result = await withRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) throw Object.assign(new Error('busy'), { status: 503 });
      return 'ok';
    },
    { attempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: false },
  );
  assert.equal(result, 'ok');
  assert.equal(attempts, 3);
});

test('withRetry does not retry non-retryable errors', async () => {
  let attempts = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          attempts += 1;
          throw Object.assign(new Error('bad request'), { status: 400 });
        },
        { attempts: 3, baseDelayMs: 1, maxDelayMs: 2, jitter: false },
      ),
    /bad request/,
  );
  assert.equal(attempts, 1);
});

test('withRetry stops immediately when the signal is aborted', async () => {
  const controller = new AbortController();
  controller.abort();
  let attempts = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          attempts += 1;
          return 'never';
        },
        { attempts: 3, baseDelayMs: 1, maxDelayMs: 2, signal: controller.signal },
      ),
    (error: unknown) => (error as Error).name === 'AbortError',
  );
  assert.equal(attempts, 0);
});

test('retryable HTTP statuses cover transient classes only', () => {
  for (const status of [408, 425, 429, 500, 502, 503, 599]) {
    assert.equal(isRetryableHttpStatus(status), true, String(status));
  }
  for (const status of [200, 301, 400, 401, 403, 404, 422]) {
    assert.equal(isRetryableHttpStatus(status), false, String(status));
  }
});
