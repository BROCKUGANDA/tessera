
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  delayBeforeAttemptMs,
  isTaskInFlight,
  isTaskRedispatchable,
  isTaskTerminal,
  maxAttempts,
  nextAttemptAt,
  retryDelaysMs,
  shouldScheduleRetry,
  timeoutMsFor,
} from './agentTaskRetryPolicy.ts';

function withEnv(env: Record<string, string | undefined>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('retry delays default to 30s/2m/10m and are env-configurable', () => {
  withEnv({ AGENT_TASK_RETRY_DELAYS_MS: undefined }, () => {
    assert.deepEqual(retryDelaysMs(), [30000, 120000, 600000]);
  });
  withEnv({ AGENT_TASK_RETRY_DELAYS_MS: '5000,10000' }, () => {
    assert.deepEqual(retryDelaysMs(), [5000, 10000]);
  });
  withEnv({ AGENT_TASK_RETRY_DELAYS_MS: 'junk,7000' }, () => {
    assert.deepEqual(retryDelaysMs(), [0, 7000]);
  });
});

test('delay before attempt follows the configured schedule and repeats the last delay', () => {
  withEnv({ AGENT_TASK_RETRY_DELAYS_MS: '30000,120000,600000' }, () => {
    assert.equal(delayBeforeAttemptMs(1), 0);
    assert.equal(delayBeforeAttemptMs(2), 30000);
    assert.equal(delayBeforeAttemptMs(3), 120000);
    assert.equal(delayBeforeAttemptMs(4), 600000);
    assert.equal(delayBeforeAttemptMs(9), 600000);
  });
});

test('nextAttemptAt adds the backoff delay for the upcoming attempt', () => {
  withEnv({ AGENT_TASK_RETRY_DELAYS_MS: '30000,120000' }, () => {
    const base = new Date('2026-12-19T10:00:00Z');
    assert.equal(nextAttemptAt(base, 2).toISOString(), new Date(base.getTime() + 30000).toISOString());
    assert.equal(nextAttemptAt(base, 3).toISOString(), new Date(base.getTime() + 120000).toISOString());
    assert.equal(nextAttemptAt(base, 1).getTime(), base.getTime());
  });
});

test('max attempts caps at 3 by default and clamps to 1..10', () => {
  withEnv({ AGENT_TASK_MAX_ATTEMPTS: undefined }, () => assert.equal(maxAttempts(), 3));
  withEnv({ AGENT_TASK_MAX_ATTEMPTS: '5' }, () => assert.equal(maxAttempts(), 5));
  withEnv({ AGENT_TASK_MAX_ATTEMPTS: '0' }, () => assert.equal(maxAttempts(), 1));
  withEnv({ AGENT_TASK_MAX_ATTEMPTS: '99' }, () => assert.equal(maxAttempts(), 10));
});

test('retry budget schedules retries below cap and dead-letters at cap', () => {
  withEnv({ AGENT_TASK_MAX_ATTEMPTS: '3' }, () => {
    assert.equal(shouldScheduleRetry(1), true);
    assert.equal(shouldScheduleRetry(2), true);
    assert.equal(shouldScheduleRetry(3), false);
    assert.equal(shouldScheduleRetry(4), false);
  });
  withEnv({ AGENT_TASK_MAX_ATTEMPTS: '1' }, () => {
    assert.equal(shouldScheduleRetry(1), false);
  });
});

test('timeout policy defaults to 30s with per-task-type env override', () => {
  withEnv({ AGENT_TASK_TIMEOUT_MS: undefined, AGENT_TASK_TIMEOUT_MS__FEDERATED_DISCOVERY: undefined }, () => {
    assert.equal(timeoutMsFor('federated_discovery'), 30000);
  });
  withEnv({ AGENT_TASK_TIMEOUT_MS: '45000' }, () => {
    assert.equal(timeoutMsFor('room_brief'), 45000);
  });
  withEnv({ AGENT_TASK_TIMEOUT_MS: '45000', AGENT_TASK_TIMEOUT_MS__ROOM_BRIEF: '7000' }, () => {
    assert.equal(timeoutMsFor('room-brief'), 7000);
    assert.equal(timeoutMsFor('other_type'), 45000);
  });
  withEnv({ AGENT_TASK_TIMEOUT_MS: 'abc' }, () => {
    assert.equal(timeoutMsFor('x'), 30000);
  });
});

test('task status classification drives idempotent re-delivery', () => {
  assert.equal(isTaskRedispatchable('failed'), true);
  assert.equal(isTaskRedispatchable('queued'), true);
  assert.equal(isTaskRedispatchable('running'), false);
  assert.equal(isTaskRedispatchable('completed'), false);
  assert.equal(isTaskInFlight('running'), true);
  assert.equal(isTaskInFlight('failed'), false);
  assert.equal(isTaskTerminal('completed'), true);
  assert.equal(isTaskTerminal('cancelled'), true);
  assert.equal(isTaskTerminal('denied'), true);
  assert.equal(isTaskTerminal('failed'), false);
});
