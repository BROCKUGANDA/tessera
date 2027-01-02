import crypto from 'node:crypto';
import { and, eq, lt, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { pool, withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { assertSafeOutboundUrl, safeOutboundFetch } from '../../domain/securityGuards.ts';
import { decryptWebhookSecret } from './webhookSecrets.ts';

// ---------------------------------------------------------------------------
// Outbound org-webhook dispatch. Every subscribed org event is POSTed to each
// active endpoint whose events list contains the event type. The payload is
// signed X-Tessera-Signature: sha256=<HMAC-SHA256(secret, timestamp.nonce.event.payload)> and carries
// X-Tessera-Timestamp (ms epoch) + X-Tessera-Nonce + X-Tessera-Event so receivers
// can verify all headers and reject replays.
// own replay-window check. Failed deliveries retry with backoff; every attempt
// is recorded as a webhook_deliveries row.
// ---------------------------------------------------------------------------

export const WEBHOOK_DISPATCH_TIMEOUT_MS = 10_000;
const RETRY_BACKOFF_MS = [2_000, 10_000, 60_000, 300_000];
const MAX_ATTEMPTS = RETRY_BACKOFF_MS.length + 1;

/** Grace window (ms) during which a rotated endpoint still signs with the old secret. */
export function secretRotationGraceMs(): number {
  const raw = Number(process.env['WEBHOOK_SECRET_ROTATION_GRACE_MS']);
  return Number.isFinite(raw) && raw > 0 ? raw : 300_000;
}

export interface WebhookEndpointLike {
  id: string;
  organizationId: string;
  url: string;
  events: string[];
  active: boolean;
  signingSecret: string;
  previousSigningSecret?: string | null;
  secretRotatedAt?: Date | string | null;
  isDemo: boolean;
}

/** Secret honoured for this endpoint right now: the previous secret while it is
 *  inside its rotation grace window, otherwise the current secret. */
export function signingSecretFor(ep: WebhookEndpointLike): string | null {
  const grace = secretRotationGraceMs();
  const prev = ep.previousSigningSecret;
  const rotatedAt = ep.secretRotatedAt ? new Date(ep.secretRotatedAt).getTime() : null;
  if (prev && rotatedAt !== null) {
    const age = Date.now() - rotatedAt;
    if (age >= 0 && age < grace) {
      try {
        return decryptWebhookSecret(prev);
      } catch {
        /* fall through to the current secret */
      }
    }
  }
  return decryptWebhookSecret(ep.signingSecret);
}

function buildEnvelope(orgId: string, eventType: string, payload: unknown): string {
  return JSON.stringify({
    event: eventType,
    timestamp: new Date().toISOString(),
    organizationId: orgId,
    data: payload ?? null,
  });
}

interface DeliveryOutcome {
  statusCode: number;
  success: boolean;
  latencyMs: number;
  preview: string;
}

async function postOnce(ep: WebhookEndpointLike, envelope: string, eventType: string): Promise<DeliveryOutcome & { noRetry?: boolean }> {
  const secret = signingSecretFor(ep);
  if (!secret) {
    return { statusCode: 0, success: false, latencyMs: 0, preview: 'Webhook signing secret unavailable.', noRetry: true };
  }
  const timestamp = Date.now();
  const nonce = crypto.randomBytes(12).toString('hex');
  // R3-E-12: bind timestamp, nonce and event type into the signature so those
  // headers cannot be replayed or altered independently of the signed body.
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${nonce}.${eventType}.${envelope}`).digest('hex');
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_DISPATCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    const safe = await assertSafeOutboundUrl(ep.url);
    if (!safe.ok) {
      return { statusCode: 0, success: false, latencyMs: Date.now() - started, preview: safe.reason || 'Webhook URL unsafe.' };
    }
    const resp = await safeOutboundFetch(ep.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tessera-Signature': `sha256=${sig}`,
        'X-Tessera-Signature-Version': 'v2',
        'X-Tessera-Timestamp': String(timestamp),
        'X-Tessera-Nonce': nonce,
        'X-Tessera-Event': eventType,
      },
      body: envelope,
      signal: controller.signal,
    });
    return {
      statusCode: resp.status,
      success: resp.ok,
      latencyMs: Date.now() - started,
      preview: (await resp.text()).slice(0, 240),
    };
  } catch (err) {
    return {
      statusCode: 0,
      success: false,
      latencyMs: Date.now() - started,
      preview: err instanceof Error ? err.message : 'Request failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function tenantScoped<T>(orgId: string, fn: (d: NodePgDatabase<typeof s>) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, false)", [orgId]);
    const d = drizzle(client, { schema: s });
    return await fn(d as unknown as NodePgDatabase<typeof s>);
  } finally {
    try {
      await client.query('RESET app.tenant_id');
    } catch {
      /* best-effort */
    }
    client.release();
  }
}

async function recordDelivery(ep: WebhookEndpointLike, orgId: string, eventType: string, outcome: DeliveryOutcome, payloadSummary: string, isDemo: boolean): Promise<void> {
  try {
    await tenantScoped(orgId, (d) =>
      d.insert(s.webhookDeliveries).values({
        id: `whd_${crypto.randomBytes(6).toString('hex')}`,
        endpointId: ep.id,
        organizationId: orgId,
        eventType,
        statusCode: outcome.statusCode,
        success: outcome.success,
        latencyMs: outcome.latencyMs,
        responsePreview: outcome.preview,
        payloadSummary,
        isDemo,
      }),
    );
  } catch (err) {
    console.error('Webhook delivery row insert failed:', err instanceof Error ? err.message : err);
  }
}

interface RetryItem {
  epId: string;
  orgId: string;
  eventType: string;
  envelope: string;
  payloadSummary: string;
}

const pendingRetries = new Map<string, NodeJS.Timeout>();

function persistRetry(key: string, item: RetryItem, nextAttempt: number, nextAttemptAt: Date): Promise<void> {
  return tenantScoped(item.orgId, (d) =>
    d
      .insert(s.webhookRetryQueue)
      .values({
        id: `whr_${crypto.randomBytes(6).toString('hex')}`,
        endpointId: item.epId,
        organizationId: item.orgId,
        eventType: item.eventType,
        envelope: item.envelope,
        payloadSummary: item.payloadSummary,
        attempt: nextAttempt,
        nextAttemptAt,
        key,
        isDemo: false,
      })
      .onConflictDoUpdate({ target: s.webhookRetryQueue.key, set: { attempt: nextAttempt, nextAttemptAt } }),
  )
    .then(() => undefined)
    .catch((err) => console.error('Webhook retry queue persist failed:', err instanceof Error ? err.message : err));
}

function dropRetry(orgId: string, key: string): void {
  tenantScoped(orgId, (d) => d.delete(s.webhookRetryQueue).where(eq(s.webhookRetryQueue.key, key))).catch(() => undefined);
}

function scheduleRetry(key: string, item: RetryItem, nextAttempt: number): void {
  if (nextAttempt > MAX_ATTEMPTS) {
    dropRetry(item.orgId, key);
    return;
  }
  const delay = RETRY_BACKOFF_MS[nextAttempt - 2] ?? RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1];
  const nextAttemptAt = new Date(Date.now() + delay);
  persistRetry(key, item, nextAttempt, nextAttemptAt);
  const timer = setTimeout(() => {
    pendingRetries.delete(key);
    // Do NOT drop the persisted row before dispatching: dispatchOnce deletes
    // it on success/terminal outcomes and re-persists on failure. Dropping
    // here would lose the delivery if the process exits mid-dispatch.
    void dispatchOnce(item, nextAttempt, key).catch(() => undefined);
  }, delay);
  timer.unref?.();
  pendingRetries.set(key, timer);
}

async function dispatchOnce(item: RetryItem, attempt: number, key: string): Promise<void> {
  let ep: WebhookEndpointLike | null = null;
  try {
    const [fresh] = await tenantScoped(item.orgId, (d) =>
      d
        .select({
          id: s.webhookEndpoints.id,
          organizationId: s.webhookEndpoints.organizationId,
          url: s.webhookEndpoints.url,
          events: s.webhookEndpoints.events,
          active: s.webhookEndpoints.active,
          signingSecret: s.webhookEndpoints.signingSecret,
          isDemo: s.webhookEndpoints.isDemo,
          previousSigningSecret: sql<string | null>`previous_signing_secret`,
          secretRotatedAt: sql<Date | null>`secret_rotated_at`,
        })
        .from(s.webhookEndpoints)
        .where(and(eq(s.webhookEndpoints.id, item.epId), eq(s.webhookEndpoints.organizationId, item.orgId)))
        .limit(1),
    );
    if (!fresh || !fresh.active) {
      // Endpoint disabled or removed: stop retrying and drop the queue row so it
      // is never re-POSTed by the poller (W-03).
      dropRetry(item.orgId, key);
      return;
    }
    ep = fresh;
  } catch (err) {
    await recordDelivery(
      { id: item.epId, organizationId: item.orgId, url: '', events: [], active: false, signingSecret: '', isDemo: false },
      item.orgId,
      item.eventType,
      { statusCode: 0, success: false, latencyMs: 0, preview: err instanceof Error ? err.message : 'Endpoint reload failed' },
      item.payloadSummary,
      false,
    );
    scheduleRetry(key, item, attempt + 1);
    return;
  }
  const outcome = await postOnce(ep, item.envelope, item.eventType);
  await recordDelivery(ep, item.orgId, item.eventType, outcome, item.payloadSummary, ep.isDemo);
  if (!outcome.success && !outcome.noRetry) {
    scheduleRetry(key, item, attempt + 1);
  } else {
    // Delivered (or terminal non-retryable): the queue row must not survive, or
    // the poller re-POSTs the same delivery every tick forever (W-03).
    dropRetry(item.orgId, key);
  }
}

async function dispatchOne(ep: WebhookEndpointLike, orgId: string, eventType: string, payload: unknown): Promise<void> {
  const envelope = buildEnvelope(orgId, eventType, payload);
  const payloadSummary = `${eventType} ${JSON.stringify(payload ?? null).slice(0, 120)}`;
  const key = `whretry_${ep.id}_${crypto.randomBytes(6).toString('hex')}`;
  const item = { epId: ep.id, orgId, eventType, envelope, payloadSummary };
  // Persist before the first attempt (leased 5 min, far above the 10s
  // dispatch timeout) so a crash mid-dispatch cannot lose the delivery:
  // dispatchOnce drops the row on success and re-persists on failure.
  await persistRetry(key, item, 1, new Date(Date.now() + 5 * 60_000));
  await dispatchOnce(item, 1, key);
}

async function endpointRows(orgId: string, d: NodePgDatabase<typeof s>) {
  return d
    .select({
      id: s.webhookEndpoints.id,
      organizationId: s.webhookEndpoints.organizationId,
      url: s.webhookEndpoints.url,
      events: s.webhookEndpoints.events,
      active: s.webhookEndpoints.active,
      signingSecret: s.webhookEndpoints.signingSecret,
      isDemo: s.webhookEndpoints.isDemo,
      previousSigningSecret: sql<string | null>`previous_signing_secret`,
      secretRotatedAt: sql<Date | null>`secret_rotated_at`,
    })
    .from(s.webhookEndpoints)
    .where(and(eq(s.webhookEndpoints.organizationId, orgId), eq(s.webhookEndpoints.active, true)));
}

/**
 * Central outbound org-webhook emitter: org event sites call this with the
 * organization id, event type and payload; every active endpoint subscribed to
 * the event type receives the signed dispatch (retry with backoff on failure,
 * one webhook_deliveries row per attempt).
 */
export async function emitWebhookEvent(orgId: string, eventType: string, payload: unknown): Promise<void> {
  if (!orgId || !eventType) return;
  try {
    const rows = await tenantScoped(orgId, (d) => endpointRows(orgId, d));
    for (const row of rows) {
      const events = (row.events as string[]) || [];
      if (!events.includes(eventType)) continue;
      if (row.isDemo) {
        const outcome: DeliveryOutcome = { statusCode: 200, success: true, latencyMs: 64, preview: 'Simulated 200 OK (sandbox endpoint; dispatch recorded without an outbound call).' };
        await recordDelivery(row, orgId, eventType, outcome, `${eventType} (sandbox)`, true);
        continue;
      }
      void dispatchOne(row, orgId, eventType, payload).catch((err) => console.error('Webhook dispatch failed:', err instanceof Error ? err.message : err));
    }
  } catch (err) {
    console.error('emitWebhookEvent failed:', err instanceof Error ? err.message : err);
  }
}

let retryPoller: NodeJS.Timeout | null = null;

async function drainDueRetries(): Promise<void> {
  try {
    // Lease-claim due rows atomically (UPDATE next_attempt_at to a 5-minute
    // lease under FOR UPDATE SKIP LOCKED) so exactly one delivery runs per
    // due row and a crash mid-dispatch leaves the row for the next poll
    // instead of losing it (W-03). Dispatch timeout is 10s, so the lease
    // cannot expire while an attempt is in flight. Failed attempts are
    // re-persisted by scheduleRetry; success/inactive drops the row inside
    // dispatchOnce.
    const claimed = await withSystemDb(async (sys) =>
      sys.execute(sql`
        UPDATE webhook_retry_queue
        SET next_attempt_at = now() + interval '5 minutes'
        WHERE id IN (
          SELECT id FROM webhook_retry_queue
          WHERE next_attempt_at < now()
          ORDER BY next_attempt_at
          LIMIT 50
          FOR UPDATE SKIP LOCKED
        )
        RETURNING
          key,
          endpoint_id AS "endpointId",
          organization_id AS "organizationId",
          event_type AS "eventType",
          envelope,
          payload_summary AS "payloadSummary",
          attempt
      `),
    );
    const due = (claimed.rows ?? []) as Array<{
      key: string;
      endpointId: string;
      organizationId: string;
      eventType: string;
      envelope: string;
      payloadSummary: string;
      attempt: number;
    }>;
    for (const row of due) {
      const item: RetryItem = {
        epId: row.endpointId,
        orgId: row.organizationId,
        eventType: row.eventType,
        envelope: row.envelope,
        payloadSummary: row.payloadSummary,
      };
      void dispatchOnce(item, row.attempt, row.key).catch(() => undefined);
    }
  } catch (err) {
    console.error('Webhook retry drain failed:', err instanceof Error ? err.message : err);
  }
}

/** Starts the persisted-retry poller once; survives restarts by draining due rows. */
export function ensureWebhookRetryPoller(): void {
  if (retryPoller) return;
  retryPoller = setInterval(() => {
    void drainDueRetries();
  }, 15_000);
  retryPoller.unref?.();
  void drainDueRetries();
}

/** Stop the webhook retry poller (e.g. when this instance loses background leadership). */
export function stopWebhookRetryPoller(): void {
  if (!retryPoller) return;
  clearInterval(retryPoller);
  retryPoller = null;
}
