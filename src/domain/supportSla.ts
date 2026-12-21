export const SUPPORT_CATEGORIES = ['account_access','billing','agent_operation','discovery','introductions','consent_privacy','integrations','enterprise_admin','security','data_export_deletion','onboarding','integration','governance','abuse'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];
export type SupportPriority = 'low' | 'normal' | 'high' | 'urgent';
export const SUPPORT_PRIORITY_HOURS: Record<SupportPriority, number> = { urgent: 4, high: 12, normal: 48, low: 120 };
export interface SupportCaseSlaInput { status: string; priority: string; category: string; createdAt: Date | string; updatedAt?: Date | string | null; resolutionNote?: string | null; }
export interface SupportCaseSla { targetHours: number; dueAt: string; remainingHours: number; breached: boolean; resolved: boolean; escalationPath: string; }
export function supportSla(caseRow: SupportCaseSlaInput, now: Date = new Date()): SupportCaseSla {
  const priority: SupportPriority = caseRow.priority === 'urgent' || caseRow.priority === 'high' || caseRow.priority === 'low' ? caseRow.priority : 'normal';
  const targetHours = SUPPORT_PRIORITY_HOURS[priority];
  const created = caseRow.createdAt instanceof Date ? caseRow.createdAt : new Date(caseRow.createdAt);
  const due = new Date(created.getTime() + targetHours * 3_600_000);
  const resolved = caseRow.status === 'resolved';
  const end = resolved && caseRow.updatedAt ? (caseRow.updatedAt instanceof Date ? caseRow.updatedAt : new Date(caseRow.updatedAt)) : now;
  return {
    targetHours,
    dueAt: due.toISOString(),
    remainingHours: Math.round(((due.getTime() - end.getTime()) / 3_600_000) * 10) / 10,
    breached: !resolved && now.getTime() > due.getTime(),
    resolved,
    escalationPath: priority === 'urgent' ? 'Page on-call founder/security within 15 minutes; updates every 2 hours.' : priority === 'high' ? 'Notify customer success lead; update within 12 hours.' : 'Standard support queue.',
  };
}
