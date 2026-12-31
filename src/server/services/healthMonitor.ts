import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pool } from '../../db/index.ts';
import { nextHealthAlertState, INITIAL_HEALTH_ALERT_STATE, type HealthAlertState } from '../../domain/healthAlert.ts';
import { sendOpsNotificationEmail, supportOpsEmail } from './email.ts';
import { http5xxSinceLastSample } from '../middleware/metrics.ts';

let monitorStarted = false;
let monitorDisposed = false;
let monitorTimer: NodeJS.Timeout | null = null;
let monitorInitialTimer: NodeJS.Timeout | null = null;
const HEALTH_PROBE_TIMED_OUT = Symbol('health-probe-timeout');

async function probeDatabase(timeoutMs: number): Promise<{ ok: boolean; latencyMs: number }> {
  const startedAt = Date.now();
  let client: import('pg').PoolClient | null | undefined;
  try {
    const acquired = await Promise.race([
      pool.connect().then((c) => { client = c; return c; }),
      delay(timeoutMs, HEALTH_PROBE_TIMED_OUT),
    ]);
    if (acquired === HEALTH_PROBE_TIMED_OUT) throw new Error('Database health probe timed out acquiring a connection.');
    const probe = client!.query('SELECT 1');
    const timeout = delay(timeoutMs, HEALTH_PROBE_TIMED_OUT);
    const outcome = await Promise.race([probe, timeout]);
    if (outcome === HEALTH_PROBE_TIMED_OUT) throw new Error('Database health probe timed out.');
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch (err) {
    console.error('Health monitor DB probe failed:', err instanceof Error ? err.message : err);
    return { ok: false, latencyMs: Date.now() - startedAt };
  } finally {
    if (client) { try { client.release(); } catch { /* already released */ } }
  }
}

/**
 * In-process synthetic database health monitor. Sends ops email after consecutive
 * failures and on recovery, with explicit cooldown. Disabled unless
 * ENABLE_HEALTH_ALERTS=true so local/test runs never send email.
 */
export function startHealthMonitor(): void {
  if (monitorStarted || process.env['ENABLE_HEALTH_ALERTS'] !== 'true') return;
  monitorStarted = true;
  monitorDisposed = false;

  const intervalSeconds = Math.max(15, Number(process.env['HEALTH_ALERT_INTERVAL_SECONDS'] || 60));
  const failureThreshold = Math.max(1, Number(process.env['HEALTH_ALERT_FAILURE_THRESHOLD'] || 3));
  const cooldownMinutes = Math.max(1, Number(process.env['HEALTH_ALERT_COOLDOWN_MINUTES'] || 30));
  const timeoutMs = Math.min(15_000, Math.max(1_000, Number(process.env['HEALTH_ALERT_TIMEOUT_MS'] || 5000)));
  let state: HealthAlertState = INITIAL_HEALTH_ALERT_STATE;

  const tick = async (): Promise<void> => {
    const probe = await probeDatabase(timeoutMs);
    if (monitorDisposed) return;
    const ok = probe.ok;
    if (process.env['ENABLE_SLO_SAMPLES'] === 'true') {
      void pool
        .query('INSERT INTO service_health_samples (id, healthy, latency_ms, detail) VALUES ($1, $2, $3, $4)', [
          `shs_${crypto.randomBytes(6).toString('hex')}`,
          ok,
          probe.latencyMs,
          `${ok ? 'db_probe_ok' : 'db_probe_failed'} http5xx=${http5xxSinceLastSample()}`,
        ])
        .catch((err) => console.error('SLO health sample insert failed:', err instanceof Error ? err.message : err));
    }
    const transition = nextHealthAlertState(state, ok, Date.now(), {
      failureThreshold,
      cooldownMs: cooldownMinutes * 60_000,
    });
    state = transition.state;
    if (transition.action === 'alert') {
      const ref = `health-${new Date().toISOString()}`;
      console.error(`Health monitor alert: ${state.consecutiveFailures} consecutive DB probe failures.`);
      try {
        await sendOpsNotificationEmail(
          supportOpsEmail(),
          `Service health degraded: PostgreSQL probe failed (${state.consecutiveFailures} consecutive)`,
          ref,
        );
      } catch (err) {
        console.error('Health alert email failed:', err);
      }
    } else if (transition.action === 'recovered') {
      const ref = `health-recovered-${new Date().toISOString()}`;
      console.log('Health monitor recovered: PostgreSQL probe is healthy.');
      try {
        await sendOpsNotificationEmail(supportOpsEmail(), 'Service health recovered: PostgreSQL probe is healthy', ref);
      } catch (err) {
        console.error('Health recovery email failed:', err);
      }
    }
  };

  let tickBusy = false;
  const runTick = () => {
    if (tickBusy) return;
    tickBusy = true;
    void tick().finally(() => { tickBusy = false; });
  };
  monitorTimer = setInterval(runTick, intervalSeconds * 1000);
  monitorTimer.unref?.();
  monitorInitialTimer = setTimeout(runTick, Math.min(10_000, intervalSeconds * 1000));
  monitorInitialTimer.unref?.();
}

/** Stop the health monitor; used when this instance loses or releases leadership. */
export function stopHealthMonitor(): void {
  if (!monitorStarted) return;
  monitorStarted = false;
  monitorDisposed = true;
  if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
  if (monitorInitialTimer) { clearTimeout(monitorInitialTimer); monitorInitialTimer = null; }
}
