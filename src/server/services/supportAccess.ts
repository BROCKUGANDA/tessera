import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';

/**
 * SG-05 purpose-bound support access grants.
 * Domain rules from docs/commercial-readiness/evidence/security/PRIVILEGED_ACCESS_RUNBOOK_2027-01-01.md §3:
 * - default read-only scope; explicit write scope required for writes;
 * - default duration 4h, maximum 24h; break-glass default/max 2h with a mandatory incident reference;
 * - two-person approval (requester !== approver) unless declared emergency;
 * - expiry enforced at middleware (evaluateSupportGrant) and DB (CHECK constraints + expires_at);
 * - a grant is bound to one organization and can never be reused across organizations.
 */

export const SUPPORT_ACCESS_DEFAULT_HOURS = 4;
export const SUPPORT_ACCESS_MAX_HOURS = 24;
export const SUPPORT_ACCESS_EMERGENCY_HOURS = 2;
export const SUPPORT_ACCESS_MAX_SCOPE_RESOURCES = 25;

export type SupportAccessScopeMode = 'read' | 'write';
export type SupportAccessGrantStatus = 'pending' | 'active' | 'denied' | 'revoked' | 'expired';

export interface SupportAccessScope {
  mode: SupportAccessScopeMode;
  resources?: string[];
}

export type SupportAccessDenialCode =
  | 'GRANT_REQUIRED'
  | 'GRANT_NOT_ACTIVE'
  | 'GRANT_EXPIRED'
  | 'GRANT_REVOKED'
  | 'GRANT_DENIED'
  | 'GRANT_ORG_MISMATCH'
  | 'GRANT_SCOPE_INSUFFICIENT'
  | 'GRANT_CUSTOMER_DENIED';

export type SupportAccessGrant = typeof s.supportAccessGrants.$inferSelect;

export type SupportGrantOutcome =
  | { ok: true; grant: SupportAccessGrant }
  | { ok: false; code: SupportAccessDenialCode; message: string };

export function normalizeSupportAccessScope(
  input: unknown,
): { ok: true; scope: SupportAccessScope } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Scope must be an object with a mode of "read" or "write".' };
  }
  const raw = input as Record<string, unknown>;
  if (raw['mode'] !== 'read' && raw['mode'] !== 'write') {
    return { ok: false, error: 'Scope mode must be "read" or "write".' };
  }
  const scope: SupportAccessScope = { mode: raw['mode'] };
  if (raw['resources'] !== undefined) {
    if (!Array.isArray(raw['resources']) || raw['resources'].length > SUPPORT_ACCESS_MAX_SCOPE_RESOURCES) {
      return { ok: false, error: `Scope resources must be a list of at most ${SUPPORT_ACCESS_MAX_SCOPE_RESOURCES} items.` };
    }
    const resources: string[] = [];
    for (const item of raw['resources']) {
      if (typeof item !== 'string' || !item.trim() || item.length > 100) {
        return { ok: false, error: 'Each scope resource must be a non-empty string of at most 100 characters.' };
      }
      resources.push(item.trim());
    }
    scope.resources = resources;
  }
  return { ok: true, scope };
}

export function resolveSupportAccessDuration(
  hours: unknown,
  emergency: boolean,
): { ok: true; hours: number } | { ok: false; error: string } {
  const fallback = emergency ? SUPPORT_ACCESS_EMERGENCY_HOURS : SUPPORT_ACCESS_DEFAULT_HOURS;
  const max = emergency ? SUPPORT_ACCESS_EMERGENCY_HOURS : SUPPORT_ACCESS_MAX_HOURS;
  if (hours === undefined || hours === null) return { ok: true, hours: fallback };
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1) {
    return { ok: false, error: 'Duration must be a whole number of hours of at least 1.' };
  }
  if (hours > max) {
    return {
      ok: false,
      error: emergency
        ? `Emergency access is limited to ${SUPPORT_ACCESS_EMERGENCY_HOURS} hours.`
        : `Support access is limited to ${SUPPORT_ACCESS_MAX_HOURS} hours.`,
    };
  }
  return { ok: true, hours };
}

export function effectiveSupportGrantStatus(
  grant: Pick<SupportAccessGrant, 'status' | 'expiresAt'>,
  now: Date = new Date(),
): SupportAccessGrantStatus {
  if (grant.status === 'active' && grant.expiresAt && grant.expiresAt.getTime() <= now.getTime()) return 'expired';
  return grant.status as SupportAccessGrantStatus;
}

export function evaluateSupportGrant(
  grant: Pick<
    SupportAccessGrant,
    'status' | 'expiresAt' | 'organizationId' | 'scope' | 'customerDecision' | 'emergency' | 'incidentRef'
  >,
  expected: { organizationId: string; mode: SupportAccessScopeMode },
  now: Date = new Date(),
): { ok: true } | { ok: false; code: SupportAccessDenialCode; message: string } {
  const status = effectiveSupportGrantStatus(grant, now);
  if (status === 'expired') {
    return { ok: false, code: 'GRANT_EXPIRED', message: 'Support access grant has expired.' };
  }
  if (status === 'revoked') {
    return { ok: false, code: 'GRANT_REVOKED', message: 'Support access grant has been revoked.' };
  }
  if (status === 'denied') {
    return { ok: false, code: 'GRANT_DENIED', message: 'Support access request was denied.' };
  }
  if (status !== 'active') {
    return { ok: false, code: 'GRANT_NOT_ACTIVE', message: 'Support access grant is not active.' };
  }
  // A grant is bound to exactly one organization; it can never be reused across organizations.
  if (grant.organizationId !== expected.organizationId) {
    return { ok: false, code: 'GRANT_ORG_MISMATCH', message: 'Support access grant does not cover this organization.' };
  }
  if (grant.customerDecision === 'denied') {
    return { ok: false, code: 'GRANT_CUSTOMER_DENIED', message: 'The customer organization denied this support access.' };
  }
  if (grant.emergency && !grant.incidentRef) {
    return { ok: false, code: 'GRANT_NOT_ACTIVE', message: 'Emergency grant is missing an incident reference.' };
  }
  const scopeMode = (grant.scope as SupportAccessScope | null | undefined)?.mode;
  // Read grants are the default; writes require an explicit write scope.
  if (expected.mode === 'write' && scopeMode !== 'write') {
    return { ok: false, code: 'GRANT_SCOPE_INSUFFICIENT', message: 'Support access grant is read-only; write scope is required.' };
  }
  if (scopeMode !== 'read' && scopeMode !== 'write') {
    return { ok: false, code: 'GRANT_SCOPE_INSUFFICIENT', message: 'Support access grant has an invalid scope.' };
  }
  return { ok: true };
}

/**
 * Finds the newest usable grant for requester+organization+mode. Returns the newest
 * denial reason when no grant is usable, or GRANT_REQUIRED when none exists at all.
 * Callers must be inside `platformQuery` when reading grants for another organization.
 */
export async function findSupportGrantOutcome(params: {
  organizationId: string;
  requesterUserId: string;
  mode: SupportAccessScopeMode;
  now?: Date;
}): Promise<SupportGrantOutcome> {
  const now = params.now ?? new Date();
  const rows = await db
    .select()
    .from(s.supportAccessGrants)
    .where(
      and(
        eq(s.supportAccessGrants.organizationId, params.organizationId),
        eq(s.supportAccessGrants.requesterUserId, params.requesterUserId),
      ),
    )
    .orderBy(desc(s.supportAccessGrants.createdAt), desc(s.supportAccessGrants.id));
  if (rows.length === 0) {
    return { ok: false, code: 'GRANT_REQUIRED', message: 'An approved support access grant is required for cross-tenant access.' };
  }
  let newestFailure: { code: SupportAccessDenialCode; message: string } | null = null;
  for (const grant of rows) {
    const outcome = evaluateSupportGrant(grant, { organizationId: params.organizationId, mode: params.mode }, now);
    if (outcome.ok) return { ok: true, grant };
    if (!newestFailure) newestFailure = outcome;
  }
  return { ok: false, ...(newestFailure as { code: SupportAccessDenialCode; message: string }) };
}
