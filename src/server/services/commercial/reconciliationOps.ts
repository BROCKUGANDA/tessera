import { desc, eq } from 'drizzle-orm';
import { inArray } from 'drizzle-orm';
import { withSystemDb } from '../../../db/index.ts';
import * as s from '../../../db/schema.ts';
import { runPaystackReconciliation } from './paystackReconciliation.ts';

export { buildReconciliationMismatchCsv } from '../../../domain/financeReconciliation.ts';

/**
 * Operational lifecycle for persisted provider reconciliation runs:
 * retention purge, an env-gated daily scheduled run, and the mismatch
 * alerting hook (see alertOnReconciliationRun in paystackReconciliation.ts).
 * Everything provider-facing stays OFF unless explicitly enabled, matching
 * the auto-top-up worker posture: no live provider calls happen by default.
 */

export function reconciliationRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env['RECONCILIATION_RUN_RETENTION_DAYS']);
  if (!Number.isFinite(raw) || raw <= 0) return 365;
  return Math.min(3650, Math.max(30, Math.floor(raw)));
}

/**
 * Delete reconciliation runs older than the retention window, always keeping
 * the most recent run per provider so the admin view never loses its newest
 * evidence. Returns the number of runs deleted.
 */
export async function purgeOldReconciliationRuns(now: Date = new Date(), retentionDays: number = reconciliationRetentionDays()): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  return withSystemDb(async (sys) => {
    const rows = await sys
      .select({ id: s.providerReconciliationRuns.id, provider: s.providerReconciliationRuns.provider, reconciledAt: s.providerReconciliationRuns.reconciledAt })
      .from(s.providerReconciliationRuns)
      .orderBy(desc(s.providerReconciliationRuns.reconciledAt));
    const latestIds = new Set<string>();
    const seenProviders = new Set<string>();
    for (const row of rows) {
      if (!seenProviders.has(row.provider)) {
        seenProviders.add(row.provider);
        latestIds.add(row.id);
      }
    }
    const deletable = rows.filter((row) => row.reconciledAt < cutoff && !latestIds.has(row.id)).map((row) => row.id);
    if (deletable.length === 0) return 0;
    const deleted = await sys.delete(s.providerReconciliationRuns).where(inArray(s.providerReconciliationRuns.id, deletable)).returning({ id: s.providerReconciliationRuns.id });
    return deleted.length;
  });
}

export function shouldRunScheduledReconciliation(input: { enabled: boolean; secretPresent: boolean; lastRunAt: Date | null; now: Date }): boolean {
  if (!input.enabled || !input.secretPresent) return false;
  if (!input.lastRunAt) return true;
  const todayStart = Date.UTC(input.now.getUTCFullYear(), input.now.getUTCMonth(), input.now.getUTCDate());
  return input.lastRunAt.getTime() < todayStart;
}

export interface ScheduledReconciliationResult {
  ran: boolean;
  reason?: 'disabled' | 'secret_missing' | 'already_ran_today' | 'failed';
  runId?: string;
  reconciled?: boolean;
  persisted?: boolean;
  error?: string;
}

/**
 * Daily scheduled reconciliation over a trailing 30-day window (the CLI
 * default). Disabled unless RECONCILIATION_SCHEDULED_ENABLED=true; at most
 * one persisted run per UTC day. Failures are reported to the lifecycle
 * result instead of throwing into the scheduler tick.
 */
export async function runScheduledReconciliation(now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<ScheduledReconciliationResult> {
  const enabled = env['RECONCILIATION_SCHEDULED_ENABLED'] === 'true';
  const secret = (env['PAYSTACK_SECRET_KEY'] || '').trim();
  const secretPresent = secret.length >= 10;
  if (!enabled) return { ran: false, reason: 'disabled' };
  if (!secretPresent) return { ran: false, reason: 'secret_missing' };
  try {
    const lastRunAt = await withSystemDb(async (sys) => {
      const [latest] = await sys
        .select({ reconciledAt: s.providerReconciliationRuns.reconciledAt })
        .from(s.providerReconciliationRuns)
        .where(eq(s.providerReconciliationRuns.provider, 'paystack'))
        .orderBy(desc(s.providerReconciliationRuns.reconciledAt))
        .limit(1);
      return latest?.reconciledAt ?? null;
    });
    if (!shouldRunScheduledReconciliation({ enabled, secretPresent, lastRunAt, now })) {
      return { ran: false, reason: 'already_ran_today' };
    }
    const output = await runPaystackReconciliation({
      secret,
      from: new Date(now.getTime() - 30 * 86_400_000),
      to: now,
      persist: true,
      createdBy: 'scheduled lifecycle worker',
    });
    return { ran: true, runId: output.runId, reconciled: output.reconciled, persisted: output.persisted, error: output.persistError };
  } catch (err) {
    return { ran: false, reason: 'failed', error: err instanceof Error ? err.message.slice(0, 240) : 'Scheduled reconciliation failed.' };
  }
}
