import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { createBackgroundLeader } from './backgroundLeader.ts';

/** A shared advisory-lock cluster: at most one client holds the session lock. */
class FakeCluster {
  holder: FakeLockClient | null = null;
  heartbeatFailuresRemaining = 0;
  connects = 0;
  connectGate: Promise<void> | null = null;

  tryLock(client: FakeLockClient): boolean {
    if (this.holder) return false;
    this.holder = client;
    return true;
  }

  unlock(client: FakeLockClient): void {
    if (this.holder === client) this.holder = null;
  }

  onRelease(client: FakeLockClient): void {
    this.unlock(client);
  }
}

class FakeLockClient extends EventEmitter {
  released = false;
  destroyed = false;
  queries: string[] = [];

  constructor(private readonly cluster: FakeCluster) {
    super();
  }

  async query(text: string): Promise<{ rows: unknown[] }> {
    this.queries.push(text);
    if (text.includes('pg_try_advisory_lock')) {
      return { rows: [{ acquired: this.cluster.tryLock(this) }] };
    }
    if (text.includes('pg_advisory_unlock')) {
      this.cluster.unlock(this);
      return { rows: [{ pg_advisory_unlock: true }] };
    }
    if (text === 'SELECT 1') {
      if (this.cluster.heartbeatFailuresRemaining > 0) {
        this.cluster.heartbeatFailuresRemaining -= 1;
        throw new Error('heartbeat connection lost');
      }
      return { rows: [{ '?column?': 1 }] };
    }
    return { rows: [] };
  }

  release(err?: Error | boolean): void {
    this.released = true;
    if (err) this.destroyed = true;
    this.cluster.onRelease(this);
  }
}

interface JobCounts {
  started: number;
  stopped: number;
}

function makeController(cluster: FakeCluster, instanceId: string, counts: JobCounts) {
  return createBackgroundLeader({
    connect: async () => {
      cluster.connects += 1;
      if (cluster.connectGate) await cluster.connectGate;
      return new FakeLockClient(cluster) as unknown as PoolClient;
    },
    startJobs: () => {
      counts.started += 1;
    },
    stopJobs: () => {
      counts.stopped += 1;
    },
    instanceId,
    pollIntervalMs: 15,
    heartbeatIntervalMs: 20,
    logger: { log: () => {}, warn: () => {}, error: () => {} },
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('two instances elect exactly one leader and hand off when the leader stops', async () => {
  const cluster = new FakeCluster();
  const aCounts: JobCounts = { started: 0, stopped: 0 };
  const bCounts: JobCounts = { started: 0, stopped: 0 };
  const a = makeController(cluster, 'inst-a', aCounts);
  const b = makeController(cluster, 'inst-b', bCounts);

  a.start();
  await waitFor(() => a.stats().isLeader && a.stats().jobsRunning);
  assert.equal(aCounts.started, 1);
  assert.equal(cluster.holder !== null, true);

  b.start();
  await waitFor(() => cluster.connects >= 3); // A's acquire + at least two B polls
  await delay(50);
  assert.equal(aCounts.started, 1, 'leader should start jobs once');
  assert.equal(bCounts.started, 0, 'follower must not start jobs');
  assert.equal(a.stats().isLeader, true);
  assert.equal(b.stats().isLeader, false);
  assert.equal(b.stats().jobsRunning, false);

  await a.stop();
  assert.equal(aCounts.stopped, 1);
  assert.equal(a.stats().isLeader, false);

  await waitFor(() => b.stats().isLeader && b.stats().jobsRunning);
  assert.equal(bCounts.started, 1);
  assert.equal(cluster.holder !== null, true);

  await b.stop();
  assert.equal(bCounts.stopped, 1);
  assert.equal(b.stats().isLeader, false);
  assert.equal(b.stats().jobsRunning, false);
  assert.equal(cluster.holder, null, 'stopping the leader must release the lock');
});

test('leader stops jobs on heartbeat failure and reacquires when the lock is available', async () => {
  const cluster = new FakeCluster();
  const counts: JobCounts = { started: 0, stopped: 0 };
  const controller = makeController(cluster, 'inst-a', counts);

  controller.start();
  await waitFor(() => controller.stats().isLeader && controller.stats().jobsRunning);
  assert.equal(counts.started, 1);

  cluster.heartbeatFailuresRemaining = 1;
  await waitFor(() => counts.stopped === 1 && !controller.stats().isLeader);
  assert.equal(controller.stats().jobsRunning, false);
  assert.equal(cluster.holder, null, 'lost lock owner must not stay in the lock cluster');

  await waitFor(() => controller.stats().isLeader && controller.stats().jobsRunning);
  assert.equal(counts.started, 2, 'the surviving process should restart jobs once after reacquiring');
  assert.ok(controller.stats().leaderSince);
  assert.equal(cluster.holder !== null, true);

  await controller.stop();
  assert.equal(counts.stopped, 2);
  assert.equal(cluster.holder, null);
});

test('connection error on the lock client loses leadership and destroys the client', async () => {
  const cluster = new FakeCluster();
  const counts: JobCounts = { started: 0, stopped: 0 };
  const controller = makeController(cluster, 'inst-a', counts);

  controller.start();
  await waitFor(() => controller.stats().isLeader && controller.stats().jobsRunning);
  const leader = cluster.holder;
  assert.ok(leader);

  leader.emit('error', new Error('terminating connection due to administrator command'));
  await waitFor(() => counts.stopped === 1 && !controller.stats().isLeader);
  assert.equal(leader.destroyed, true, 'a lock-owning connection must be destroyed, not returned to the pool');
  assert.equal(controller.stats().jobsRunning, false);

  await waitFor(() => controller.stats().isLeader && controller.stats().jobsRunning);
  assert.equal(counts.started, 2);

  await controller.stop();
});

test('stop during an in-flight acquire never starts jobs and releases the lock', async () => {
  const cluster = new FakeCluster();
  let releaseGate: (() => void) | undefined;
  cluster.connectGate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const counts: JobCounts = { started: 0, stopped: 0 };
  const controller = makeController(cluster, 'inst-race', counts);

  controller.start();
  await waitFor(() => cluster.connects >= 1);
  const stopping = controller.stop();
  releaseGate?.();
  await stopping;

  assert.equal(counts.started, 0, 'jobs must not start after stop was requested');
  assert.equal(controller.stats().isLeader, false);
  assert.equal(controller.stats().jobsRunning, false);
  assert.equal(cluster.holder, null, 'the late-acquired lock must be released');

  const connectsAfterStop = cluster.connects;
  await delay(50);
  assert.equal(cluster.connects, connectsAfterStop, 'stopped controller must not keep polling');
});
