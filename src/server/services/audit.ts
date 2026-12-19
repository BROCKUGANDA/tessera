import crypto from 'node:crypto';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { computeAuditEventHash, verifyAuditChain } from '../../domain/securityGuards.ts';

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
}): Promise<string> {
  const id = `aud_${crypto.randomBytes(8).toString('hex')}`;
  const correlationId = params.correlationId || `corr_${crypto.randomBytes(6).toString('hex')}`;
  const outcome = params.outcome ?? 'allowed';

  try {
    const latest = await db
      .select({ eventHash: s.auditEvents.eventHash })
      .from(s.auditEvents)
      .where(eq(s.auditEvents.organizationId, params.organizationId))
      .orderBy(desc(s.auditEvents.createdAt), desc(s.auditEvents.id))
      .limit(1);

    const prevHash = latest[0]?.eventHash ?? 'GENESIS';
    const eventHash = computeAuditEventHash(prevHash, {
      id,
      organizationId: params.organizationId,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      outcome,
      summary: params.summary,
      correlationId,
    });

    await db.insert(s.auditEvents).values({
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
      isDemo: params.isDemo ?? false,
    });
    return id;
  } catch (err) {
    console.error('Failed to append audit event:', err instanceof Error ? err.message : err);
    return id;
  }
}

export async function recordSecurityEvent(params: {
  organizationId?: string | null;
  severity: 'low' | 'medium' | 'high' | 'critical';
  eventType: string;
  summary: string;
  isDemo?: boolean;
}): Promise<void> {
  try {
    await db.insert(s.securityEvents).values({
      id: `sec_${crypto.randomBytes(8).toString('hex')}`,
      organizationId: params.organizationId ?? null,
      severity: params.severity,
      eventType: params.eventType,
      summary: params.summary,
      isDemo: params.isDemo ?? false,
    });
  } catch (err) {
    console.error('Failed to record security event:', err instanceof Error ? err.message : err);
  }
}

export async function verifyOrgAuditChain(organizationId: string) {
  const rows = await db
    .select()
    .from(s.auditEvents)
    .where(eq(s.auditEvents.organizationId, organizationId))
    .orderBy(asc(s.auditEvents.createdAt), asc(s.auditEvents.id));

  return verifyAuditChain(rows);
}
