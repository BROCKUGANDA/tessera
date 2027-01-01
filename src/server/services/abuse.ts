import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { db, withSystemDb } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthActor } from '../middleware/auth.ts';

export interface AbuseReportInput {
  targetType: 'person' | 'organization' | 'message' | 'agent' | 'other';
  targetRef: string;
  category: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  summary: string;
}

export async function createAbuseReport(actor: AuthActor, input: AbuseReportInput) {
  const [created] = await db
    .insert(s.abuseReports)
    .values({
      id: `abr_${crypto.randomBytes(6).toString('hex')}`,
      organizationId: actor.organizationId,
      reporterUserId: actor.userId,
      targetType: input.targetType,
      targetRef: input.targetRef,
      category: input.category,
      severity: input.severity,
      summary: input.summary,
      status: 'open',
      resolution: '',
      isDemo: actor.isSandbox,
    })
    .returning();
  return created;
}

export async function listOrgAbuseReports(orgId: string) {
  return db.select().from(s.abuseReports).where(eq(s.abuseReports.organizationId, orgId)).orderBy(desc(s.abuseReports.createdAt));
}

export async function listPlatformAbuseReports(filters: { status?: string; severity?: string } = {}) {
  const rows = await db.select().from(s.abuseReports).orderBy(desc(s.abuseReports.createdAt)).limit(200);
  return rows.filter((row) => {
    if (filters.status && row.status !== filters.status) return false;
    if (filters.severity && row.severity !== filters.severity) return false;
    return true;
  });
}

export interface AbuseReportPatch {
  status: 'open' | 'investigating' | 'resolved' | 'dismissed';
  resolution?: string;
  assignedToUserId?: string | null;
}

export async function updateAbuseReport(
  reportId: string,
  patch: AbuseReportPatch,
  actor: AuthActor,
): Promise<{ report: typeof s.abuseReports.$inferSelect; suppressionCreated: boolean } | null> {
  const [existing] = await db.select().from(s.abuseReports).where(eq(s.abuseReports.id, reportId)).limit(1);
  if (!existing) return null;
  const now = new Date();
  const closed = patch.status === 'resolved' || patch.status === 'dismissed';
  const [updated] = await db
    .update(s.abuseReports)
    .set({
      status: patch.status,
      resolution: patch.resolution ?? existing.resolution,
      assignedToUserId: patch.assignedToUserId !== undefined ? patch.assignedToUserId : existing.assignedToUserId,
      resolvedAt: closed ? now : null,
      updatedAt: now,
    })
    .where(eq(s.abuseReports.id, reportId))
    .returning();
  if (!updated) return null;
  let suppressionCreated = false;
  if (patch.status === 'resolved' && updated.targetType === 'person' && updated.targetRef) {
    suppressionCreated = await withSystemDb(async (sys) => {
      const [person] = await sys
        .select({ id: s.people.id })
        .from(s.people)
        .where(and(eq(s.people.id, updated.targetRef), eq(s.people.organizationId, updated.organizationId)))
        .limit(1);
      if (!person) return false;
      const [existingRule] = await sys
        .select({ id: s.suppressionRules.id, expiresAt: s.suppressionRules.expiresAt })
        .from(s.suppressionRules)
        .where(
          and(
            eq(s.suppressionRules.organizationId, updated.organizationId),
            eq(s.suppressionRules.subjectKey, 'organization'),
            eq(s.suppressionRules.counterpartyKey, updated.targetRef),
            eq(s.suppressionRules.ruleReason, 'abuse_report'),
            eq(s.suppressionRules.active, true),
          ),
        )
        .limit(1);
      const existingActive = existingRule && (!existingRule.expiresAt || existingRule.expiresAt.getTime() > now.getTime());
      if (existingActive) return false;
      await sys.insert(s.suppressionRules).values({
        id: `sup_${crypto.randomBytes(6).toString('hex')}`,
        organizationId: updated.organizationId,
        subjectKey: 'organization',
        counterpartyKey: updated.targetRef,
        ruleReason: 'abuse_report',
        active: true,
        isDemo: actor.isSandbox,
      });
      return true;
    });
  }
  return { report: updated, suppressionCreated };
}
