import assert from 'node:assert/strict';
import test from 'node:test';
import { startRetryConsumer } from './agentTaskRetry.ts';

test('retry consumer stays off unless a real executor is supplied (R3-E-01)', () => {
  const handle = startRetryConsumer();
  try {
    assert.equal(handle.running, false);
  } finally {
    handle.stop();
  }
});
