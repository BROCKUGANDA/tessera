import crypto from 'node:crypto';
import { asc, desc, eq, sql } from 'drizzle-orm';
import { bypassScope, db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { computeAuditEventHash, verifyAuditChain } from '../../domain/securityGuards.ts';
import { emitWebhookEvent } from './webhookDispatcher.ts';

export async function appendAuditEvent(params: {
  organizationId: string;
  actorUserId?: string | null;
  actorLabel: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome?: 'allowed' | 'denied' | 'error';
  summary: string;
  correlationId?: string;
  isDemo?: boolean;
}, dbInstance?: typeof db): Promise<string> {
  const correlationId = params.correlationId || `corr_${crypto.randomBytes(6).toString('hex')}`;
  const outcome = params.outcome ?? 'allowed';
  const createdAt = new Date();
  const isDemo = params.isDemo ?? false;

  // Serialize appends per organization so concurrent events cannot fork the chain.
  const d = dbInstance ?? db;
  const auditId = await d.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${params.organizationId}))`);
    const latest = await tx
      .select({ eventHash: s.auditEvents.eventHash, id: s.auditEvents.id })
      .from(s.auditEvents)
      .where(eq(s.auditEvents.organizationId, params.organizationId))
      .orderBy(desc(s.auditEvents.createdAt), desc(s.auditEvents.id))
      .limit(1);

    const latestRow = latest[0];
    const prevHash = latestRow?.eventHash ?? 'GENESIS';
    let seq = 1;
    const latestId = latestRow?.id ?? '';
    const seqMatch = latestId.match(/_(\d{8})_/);
    if (seqMatch) seq = Number(seqMatch[1]) + 1;
    else {
      const [{ count }] = await tx.select({ count: sql<number>`count(*)` }).from(s.auditEvents).where(eq(s.auditEvents.organizationId, params.organizationId));
      seq = Number(count ?? 0) + 1;
    }
    const id = `aud_${Date.now()}_${String(seq).padStart(8, '0')}_${crypto.randomBytes(3).toString('hex')}`;
    const eventHash = computeAuditEventHash(prevHash, {
      id,
      organizationId: params.organizationId,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      outcome,
      summary: params.summary,
      correlationId,
      actorUserId: params.actorUserId ?? null,
      actorLabel: params.actorLabel,
      createdAt,
      isDemo,
    });

    await tx.insert(s.auditEvents).values({
      id,
      organizationId: params.organizationId,
      actorUserId: params.actorUserId ?? null,
      actorLabel: params.actorLabel,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      outcome,
      summary: params.summary,
      correlationId,
      prevHash,
      eventHash,
      createdAt,
      isDemo,
    });
    if (params.organizationId) {
      await tx
        .update(s.organizations)
        .set({ auditExpectedCount: sql`${s.organizations.auditExpectedCount} + 1` })
        .where(eq(s.organizations.id, params.organizationId));
    }
    return id;
  });
  void emitWebhookEvent(params.organizationId, params.action, {
    auditEventId: auditId,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    outcome,
    summary: params.summary,
    correlationId,
    actorLabel: params.actorLabel,
  }).catch(() => undefined);
  return auditId;
}

export async function recordSecurityEvent(params: {
  organizationId?: string | null;
  severity: 'low' | 'medium' | 'high' | 'critical';
  eventType: string;
  summary: string;
  isDemo?: boolean;
}): Promise<void> {
  try {
    const row = {
      id: `sec_${crypto.randomBytes(8).toString('hex')}`,
      organizationId: params.organizationId ?? null,
      severity: params.severity,
      eventType: params.eventType,
      summary: params.summary,
      isDemo: params.isDemo ?? false,
    };
    // Null-organization bookkeeping rows are only writable under RLS by the
    // app_bypass role; tenant-scoped events stay on the tenant connection.
    if (row.organizationId === null) {
      await bypassScope(() => db.insert(s.securityEvents).values(row));
    } else {
      await db.insert(s.securityEvents).values(row);
    }
    if (params.organizationId) {
      void emitWebhookEvent(params.organizationId, `security.${params.eventType}`, {
        severity: params.severity,
        eventType: params.eventType,
        summary: params.summary,
        isDemo: params.isDemo ?? false,
      }).catch(() => undefined);
    }
  } catch (err) {
    console.error('Failed to record security event:', err instanceof Error ? err.message : err);
  }
}

export async function verifyOrgAuditChain(organizationId: string, expectedCount?: number) {
  return db.transaction(async (tx) => {
    // Hold the same per-org append advisory lock as appendAuditEvent so no
    // concurrent append can change the row set between the count and the read.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${organizationId}))`);
    const rows = await tx
      .select()
      .from(s.auditEvents)
      .where(eq(s.auditEvents.organizationId, organizationId))
      .orderBy(asc(s.auditEvents.createdAt), asc(s.auditEvents.id));

    const [orgRow] = await tx
      .select({ expected: s.organizations.auditExpectedCount })
      .from(s.organizations)
      .where(eq(s.organizations.id, organizationId))
      .limit(1);
    const independent = expectedCount ?? Number(orgRow?.expected ?? 0);
    return verifyAuditChain(rows, independent);
  });
}
