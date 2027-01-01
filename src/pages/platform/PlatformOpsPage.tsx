import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiJson } from '../../lib/firebase';
import { formatDate, formatDateTime, formatUptime, formatUsd } from '../../lib/format';
import { isOpenComplianceStatus, isOpenContactStatus } from '../../domain/billingAndTools';
import type { AbuseReport } from '../../lib/types';
import {
  Alert,
  Button,
  Input,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Switch,
  Tabs,
  useToast,
} from '../../components/ui';

interface PlatformOverview {
  aggregates: {
    tenantCount: number;
    activeTenants: number;
    totalMrrUsd: number;
    openSupportCases: number;
    openContactRequests: number;
    openComplianceRequests: number;
    unresolvedSecurityEvents: number;
    uptimeSeconds: number;
    aiConfigured: boolean;
  };
  tenants: Array<{
    id: string;
    name: string;
    domain: string;
    planTier: string;
    status: string;
    region: string;
    domainVerified: boolean;
    isDemo: boolean;
    createdAt: string;
  }>;
  supportCases: Array<{
    id: string;
    subject: string;
    category: string;
    priority: string;
    status: string;
    createdAt: string;
  }>;
  securityEvents: Array<{
    id: string;
    severity: string;
    eventType: string;
    summary: string;
    createdAt: string;
  }>;
  featureFlags: Array<{
    id: string;
    flagKey: string;
    label: string;
    description: string;
    enabled: boolean;
  }>;
  contactRequests: Array<{
    id: string;
    requestType: string;
    fullName: string;
    email: string;
    organizationName: string;
    roleTitle: string;
    audience: string;
    message: string;
    status: string;
    reviewNote: string;
    isDemo?: boolean;
    createdAt: string;
  }>;
  complianceRequests: Array<{
    id: string;
    organizationId: string | null;
    organizationName: string | null;
    requestType: string;
    requesterName: string;
    requesterEmail: string;
    companyName: string;
    notes: string;
    status: string;
    reviewNote: string;
    isDemo?: boolean;
    createdAt: string;
  }>;
  privacyNotice: string;
}

interface SupportAccessGrant {
  id: string;
  organizationId: string;
  requesterUserId: string;
  purpose: string;
  scope: { mode: 'read' | 'write'; resources?: string[] } | null;
  ticketRef: string;
  emergency: boolean;
  incidentRef: string | null;
  status: string;
  effectiveStatus: string;
  requestedAt: string;
  expiresAt: string | null;
  approvedAt: string | null;
  postReviewedAt: string | null;
  customerDecision: string | null;
}

interface PlatformCosts {
  generatedAt: string;
  monthLabel: string;
  mrrUsd: number;
  activePaidSubscriptions: number;
  trialingSubscriptions: number;
  aiSpendMonthUsd: number;
  aiSpendAllTimeUsd: number;
  aiCallsMonth: number;
  tokensMonth: { input: number; cached: number; output: number; thought: number };
  fixedMonthlyCostUsd: number;
  grossMarginUsd: number;
  grossMarginPercent: number | null;
  aiCostByFeature: Array<{
    feature: string;
    calls: number;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    thoughtTokens: number;
    costUsd: number;
  }>;
  aiCostByTenant: Array<{
    organizationId: string;
    organizationName: string;
    calls: number;
    costUsd: number;
  }>;
  aiPricing: Array<{
    model: string;
    inputPerMillionUsd: number;
    cachedInputPerMillionUsd: number;
    outputPerMillionUsd: number;
  }>;
  plans: Array<{
    key: string;
    name: string;
    monthlyUsd: number | null;
    includedSeats: number;
    extraSeatMonthlyUsd: number;
    maxExtraSeats: number;
  }>;
  pricingNote: string;
}

const PLAT_TABS = [
  { value: 'tenants', label: 'Tenants & Billing', to: '/platform/tenants' },
  { value: 'costs', label: 'Costs & Margin', to: '/platform/costs' },
  { value: 'requests', label: 'Request Queue', to: '/platform/requests' },
  { value: 'health', label: 'Health & Support', to: '/platform/health' },
  { value: 'security', label: 'Security & Flags', to: '/platform/security' },
];

function resolveSection(pathname: string): string {
  const seg = pathname.split('/')[2] || 'tenants';
  if (['subscriptions', 'usage'].includes(seg)) return 'tenants';
  if (['requests', 'inquiries', 'compliance'].includes(seg)) return 'requests';
  if (['support', 'agents', 'integrations'].includes(seg)) return 'health';
  if (['abuse', 'audit', 'feature-flags'].includes(seg)) return 'security';
  return PLAT_TABS.some((t) => t.value === seg) ? seg : 'tenants';
}

export function PlatformOpsPage() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const section = resolveSection(pathname);

  const [data, setData] = useState<PlatformOverview | null>(null);
  const [health, setHealth] = useState<{ status?: string; database?: string; uptimeSeconds?: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [queueType, setQueueType] = useState<'all' | 'contact' | 'compliance'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'closed'>('all');
  const [search, setSearch] = useState('');
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
  const [costs, setCosts] = useState<PlatformCosts | null>(null);
  const [costsLoading, setCostsLoading] = useState(false);
  const [costsError, setCostsError] = useState<string | null>(null);
  const [grants, setGrants] = useState<SupportAccessGrant[]>([]);
  const [grantsLoading, setGrantsLoading] = useState(false);
  const [grantForm, setGrantForm] = useState({ organizationId: '', purpose: '', ticketRef: '', mode: 'read' as 'read' | 'write', durationHours: '4', emergency: false, incidentRef: '' });
  const [grantBusy, setGrantBusy] = useState<string | null>(null);
  const [abuseReports, setAbuseReports] = useState<AbuseReport[]>([]);
  const [abuseBusy, setAbuseBusy] = useState<string | null>(null);
  const [abuseResolution, setAbuseResolution] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, hl] = await Promise.all([
        apiJson<PlatformOverview>('/api/v1/platform/overview'),
        fetch('/api/health').then((r) => r.json()).catch(() => ({})),
      ]);
      setData(ov);
      setHealth(hl);
      const drafts: Record<string, string> = {};
      for (const r of ov.contactRequests) drafts[`c:${r.id}`] = r.reviewNote || '';
      for (const r of ov.complianceRequests || []) drafts[`m:${r.id}`] = r.reviewNote || '';
      setNoteDrafts(drafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load platform operations.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadCosts = useCallback(async () => {
    setCostsLoading(true);
    setCostsError(null);
    try {
      setCosts(await apiJson<PlatformCosts>('/api/v1/platform/costs'));
    } catch (err) {
      setCostsError(err instanceof Error ? err.message : 'Unable to load platform costs.');
    } finally {
      setCostsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (section === 'costs') void loadCosts();
  }, [section, loadCosts]);

  const loadGrants = useCallback(async () => {
    setGrantsLoading(true);
    try {
      const body = await apiJson<{ grants: SupportAccessGrant[] }>('/api/v1/platform/support-access/grants');
      setGrants(body.grants || []);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load support access grants.', 'danger');
    } finally {
      setGrantsLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (section === 'health') void loadGrants();
  }, [section, loadGrants]);

  const loadAbuseReports = useCallback(async () => {
    try {
      const res = await apiJson<{ reports: AbuseReport[] }>('/api/v1/platform/abuse-reports');
      setAbuseReports(res.reports || []);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load abuse reports.', 'danger');
    }
  }, [pushToast]);

  useEffect(() => {
    if (section === 'security') void loadAbuseReports();
  }, [section, loadAbuseReports]);

  const updateAbuseReport = async (id: string, status: string) => {
    setAbuseBusy(id);
    try {
      await apiJson(`/api/v1/platform/abuse-reports/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, resolution: abuseResolution[id] ?? undefined }),
      });
      pushToast('Abuse report updated.');
      await loadAbuseReports();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update abuse report.', 'danger');
    } finally {
      setAbuseBusy(null);
    }
  };

  const requestSupportGrant = async () => {
    setGrantBusy('request');
    try {
      await apiJson('/api/v1/platform/support-access/requests', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: grantForm.organizationId.trim(),
          purpose: grantForm.purpose.trim(),
          ticketRef: grantForm.ticketRef.trim(),
          scope: { mode: grantForm.mode },
          durationHours: Number(grantForm.durationHours || 4),
          emergency: grantForm.emergency,
          ...(grantForm.emergency && grantForm.incidentRef.trim() ? { incidentRef: grantForm.incidentRef.trim() } : {}),
        }),
      });
      pushToast('Support access request created.');
      setGrantForm((f) => ({ ...f, purpose: '', ticketRef: '', incidentRef: '', emergency: false }));
      await loadGrants();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create support access request.', 'danger');
    } finally {
      setGrantBusy(null);
    }
  };

  const apiErrorMessage = (err: unknown, fallback: string) => {
    const msg = err instanceof Error ? err.message : fallback;
    if (err && typeof err === 'object' && 'details' in err) {
      const details = err.details;
      if (details && typeof details === 'object' && 'code' in details && typeof details.code === 'string') {
        return `${msg} (${details.code})`;
      }
    }
    return msg;
  };

  const actOnGrant = async (id: string, action: 'approve' | 'deny' | 'revoke' | 'post-review') => {
    setGrantBusy(`${action}:${id}`);
    try {
      const path = action === 'approve' || action === 'deny'
        ? `/api/v1/platform/support-access/requests/${id}/${action}`
        : `/api/v1/platform/support-access/grants/${id}/${action === 'post-review' ? 'post-review' : 'revoke'}`;
      await apiJson(path, { method: 'POST' });
      pushToast(`Support access ${action.replace('-', ' ')} recorded.`);
      await loadGrants();
    } catch (err) {
      pushToast(apiErrorMessage(err, `Unable to ${action} support access.`), 'danger');
    } finally {
      setGrantBusy(null);
    }
  };

  const updateCase = async (id: string, status: string) => {
    try {
      await apiJson(`/api/v1/platform/support/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      pushToast('Support case status updated.');
      await load();
    } catch (err) {
      pushToast(apiErrorMessage(err, 'Unable to update support case.'), 'danger');
    }
  };

  const updateContactRequest = async (id: string, patch: { status?: string; reviewNote?: string }) => {
    if (patch.reviewNote !== undefined) setSavingNoteId(`c:${id}`);
    try {
      await apiJson(`/api/v1/platform/contact-requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      pushToast(patch.status ? 'Inquiry status updated.' : 'Review note saved.', 'ok');
      await load();
    } catch (err) {
      pushToast(apiErrorMessage(err, 'Unable to update inquiry.'), 'danger');
    } finally {
      if (patch.reviewNote !== undefined) setSavingNoteId(null);
    }
  };

  const updateComplianceRequest = async (id: string, patch: { status?: string; reviewNote?: string }) => {
    if (patch.reviewNote !== undefined) setSavingNoteId(`m:${id}`);
    try {
      await apiJson(`/api/v1/platform/compliance-requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      pushToast(patch.status ? 'Compliance request status updated.' : 'Review note saved.', 'ok');
      await load();
    } catch (err) {
      pushToast(apiErrorMessage(err, 'Unable to update compliance request.'), 'danger');
    } finally {
      if (patch.reviewNote !== undefined) setSavingNoteId(null);
    }
  };

  const filteredContacts = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.contactRequests.filter((r) => {
      if (statusFilter === 'open' && !isOpenContactStatus(r.status)) return false;
      if (statusFilter === 'closed' && isOpenContactStatus(r.status)) return false;
      if (!q) return true;
      return `${r.fullName} ${r.email} ${r.organizationName} ${r.requestType} ${r.message}`.toLowerCase().includes(q);
    });
  }, [data, statusFilter, search]);

  const filteredCompliance = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return (data.complianceRequests || []).filter((r) => {
      if (statusFilter === 'open' && !isOpenComplianceStatus(r.status)) return false;
      if (statusFilter === 'closed' && isOpenComplianceStatus(r.status)) return false;
      if (!q) return true;
      return `${r.requesterName} ${r.requesterEmail} ${r.companyName} ${r.organizationName || ''} ${r.requestType} ${r.notes}`.toLowerCase().includes(q);
    });
  }, [data, statusFilter, search]);

  const toggleFlag = async (id: string, enabled: boolean) => {
    try {
      const res = await apiJson<{ flag: { id: string; enabled: boolean }; notice?: string }>(
        `/api/v1/platform/flags/${id}`,
        { method: 'PATCH', body: JSON.stringify({ enabled }) },
      );
      setData((prev) =>
        prev
          ? {
              ...prev,
              featureFlags: prev.featureFlags.map((f) => (f.id === id ? { ...f, enabled: res.flag.enabled } : f)),
            }
          : null,
      );
      pushToast(res.notice || 'Feature flag updated.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update feature flag.', 'danger');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="AI Azimara Operations"
        title="Platform Operations"
        description="Aggregate tenant telemetry, cross-tenant request queue, support cases, health probe, and feature flags."
      />

      {data?.privacyNotice && <Alert tone="info">{data.privacyNotice}</Alert>}

      <Tabs
        value={section}
        onChange={(v) => {
          const t = PLAT_TABS.find((x) => x.value === v);
          if (t) navigate(t.to);
        }}
        items={PLAT_TABS.map((t) => ({ value: t.value, label: t.label }))}
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading || !data ? (
        <Skeleton className="h-80 w-full" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Tenants', `${data.aggregates.activeTenants} / ${data.aggregates.tenantCount}`, 'Active organizations'],
              ['Monthly run rate', formatUsd(data.aggregates.totalMrrUsd), 'Across visible subscriptions'],
              ['Open support cases', String(data.aggregates.openSupportCases), `${data.aggregates.unresolvedSecurityEvents} unresolved security`],
              ['Queued requests', String((data.aggregates.openContactRequests ?? 0) + (data.aggregates.openComplianceRequests ?? 0)), `${data.aggregates.openContactRequests ?? 0} contact · ${data.aggregates.openComplianceRequests ?? 0} compliance`],
            ].map(([label, val, sub]) => (
              <Surface key={label} padding="sm" className="space-y-1">
                <p className="text-xs text-ink-muted">{label}</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{val}</p>
                <p className="text-[11px] text-ink-muted">{sub}</p>
              </Surface>
            ))}
          </div>

          {section === 'tenants' ? (
            <Surface padding="none" className="overflow-x-auto">
              <table className="w-full min-w-[660px] text-left text-sm">
                <thead className="border-b border-line bg-surface-muted/60 text-xs text-ink-muted">
                  <tr>
                    <th className="px-5 py-3 font-medium">Tenant</th>
                    <th className="px-5 py-3 font-medium">Plan</th>
                    <th className="px-5 py-3 font-medium">Region</th>
                    <th className="px-5 py-3 font-medium">Type</th>
                    <th className="px-5 py-3 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.tenants.map((t) => (
                    <tr key={t.id}>
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-ink">{t.name}</p>
                        <p className="text-xs text-ink-muted">{t.domain || t.id}</p>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-ink-secondary">{t.planTier}</td>
                      <td className="px-5 py-3.5 font-mono text-xs text-ink-muted">{t.region}</td>
                      <td className="px-5 py-3.5 text-xs text-ink-muted">{t.isDemo ? 'Synthetic demo' : 'Live'}</td>
                      <td className="px-5 py-3.5 text-xs text-ink-muted">{formatDate(t.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Surface>
          ) : section === 'requests' ? (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <SegmentedControl
                    value={queueType}
                    onChange={(v) => setQueueType(v as 'all' | 'contact' | 'compliance')}
                    items={[
                      { value: 'all', label: `All (${filteredContacts.length + filteredCompliance.length})` },
                      { value: 'contact', label: `Contact & Demo (${filteredContacts.length})` },
                      { value: 'compliance', label: `Compliance & DSAR (${filteredCompliance.length})` },
                    ]}
                  />
                  <SegmentedControl
                    value={statusFilter}
                    onChange={(v) => setStatusFilter(v as 'all' | 'open' | 'closed')}
                    items={[
                      { value: 'all', label: 'All statuses' },
                      { value: 'open', label: 'Open' },
                      { value: 'closed', label: 'Closed' },
                    ]}
                  />
                </div>
                <Input
                  aria-label="Search request queue"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by name, org, or email…"
                  className="w-full sm:w-64"
                />
              </div>

              {(queueType === 'all' || queueType === 'contact') && (
                <Surface className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-ink">Inbound contact & demo requests ({filteredContacts.length})</h2>
                    <span className="text-xs text-ink-muted">Public site intake queue</span>
                  </div>
                  {filteredContacts.length === 0 ? (
                    <p className="py-4 text-xs text-ink-muted">No contact or demo requests match the current filter.</p>
                  ) : (
                    <div className="divide-y divide-line">
                      {filteredContacts.map((r) => {
                        const key = `c:${r.id}`;
                        const tone = r.status === 'scheduled' ? 'ok' : r.status === 'closed' || r.status === 'archived' ? 'neutral' : 'warn';
                        return (
                          <div key={r.id} className="space-y-2.5 py-4">
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <StatusLine tone={tone} label={r.requestType.toUpperCase()} />
                                  <p className="text-sm font-medium text-ink">
                                    {r.fullName}
                                    {r.organizationName ? ` · ${r.organizationName}` : ''}
                                  </p>
                                </div>
                                <MetaLine
                                  items={[
                                    r.email,
                                    r.roleTitle || null,
                                    r.audience || null,
                                    formatDateTime(r.createdAt),
                                    r.isDemo && 'Demo',
                                  ]}
                                />
                              </div>
                              <div className="w-full shrink-0 sm:w-40">
                                <Select
                                  aria-label={`Status for inquiry from ${r.fullName}`}
                                  value={r.status}
                                  onChange={(e) => void updateContactRequest(r.id, { status: e.target.value })}
                                  className="h-8 text-xs"
                                >
                                  <option value="received">Received</option>
                                  <option value="qualified">Qualified</option>
                                  <option value="scheduled">Scheduled</option>
                                  <option value="closed">Closed</option>
                                  <option value="archived">Archived</option>
                                </Select>
                              </div>
                            </div>
                            <p className="text-xs leading-relaxed text-ink-secondary">{r.message}</p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Input
                                aria-label={`Review note for ${r.fullName}`}
                                value={noteDrafts[key] ?? ''}
                                onChange={(e) => setNoteDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                                placeholder="Add internal triage note…"
                                className="h-8 min-w-[220px] flex-1 text-xs"
                              />
                              <Button
                                size="sm"
                                variant="secondary"
                                loading={savingNoteId === key}
                                onClick={() => void updateContactRequest(r.id, { reviewNote: noteDrafts[key] ?? '' })}
                              >
                                Save note
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Surface>
              )}

              {(queueType === 'all' || queueType === 'compliance') && (
                <Surface className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-ink">Cross-tenant compliance & DSAR requests ({filteredCompliance.length})</h2>
                    <span className="text-xs text-ink-muted">DPA, security pack & privacy rights</span>
                  </div>
                  {filteredCompliance.length === 0 ? (
                    <p className="py-4 text-xs text-ink-muted">No compliance requests match the current filter.</p>
                  ) : (
                    <div className="divide-y divide-line">
                      {filteredCompliance.map((r) => {
                        const key = `m:${r.id}`;
                        const tone = r.status === 'fulfilled' ? 'ok' : r.status === 'rejected' ? 'danger' : 'warn';
                        return (
                          <div key={r.id} className="space-y-2.5 py-4">
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <StatusLine tone={tone} label={r.requestType.replace(/_/g, ' ').toUpperCase()} />
                                  <p className="text-sm font-medium text-ink">
                                    {r.requesterName} · {r.organizationName || r.companyName || 'Public inquiry'}
                                  </p>
                                </div>
                                <MetaLine
                                  items={[
                                    r.requesterEmail,
                                    r.organizationId ? 'Tenant workspace' : 'Public Trust Center',
                                    formatDateTime(r.createdAt),
                                    r.isDemo && 'Demo',
                                  ]}
                                />
                              </div>
                              <div className="w-full shrink-0 sm:w-40">
                                <Select
                                  aria-label={`Status for compliance request from ${r.requesterName}`}
                                  value={r.status}
                                  onChange={(e) => void updateComplianceRequest(r.id, { status: e.target.value })}
                                  className="h-8 text-xs"
                                >
                                  <option value="received">Received</option>
                                  <option value="in_review">In review</option>
                                  <option value="fulfilled">Fulfilled</option>
                                  <option value="rejected">Rejected</option>
                                </Select>
                              </div>
                            </div>
                            {r.notes && <p className="text-xs leading-relaxed text-ink-secondary">{r.notes}</p>}
                            <div className="flex flex-wrap items-center gap-2">
                              <Input
                                aria-label={`Review note for compliance request from ${r.requesterName}`}
                                value={noteDrafts[key] ?? ''}
                                onChange={(e) => setNoteDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                                placeholder="Add fulfillment or review note…"
                                className="h-8 min-w-[220px] flex-1 text-xs"
                              />
                              <Button
                                size="sm"
                                variant="secondary"
                                loading={savingNoteId === key}
                                onClick={() => void updateComplianceRequest(r.id, { reviewNote: noteDrafts[key] ?? '' })}
                              >
                                Save note
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Surface>
              )}
            </div>
          ) : section === 'health' ? (
            <div className="space-y-6">
              <Surface className="space-y-2">
                <h2 className="text-sm font-semibold text-ink">Live health probe (/api/health)</h2>
                <MetaLine
                  mono
                  items={[
                    `status: ${health?.status || 'unknown'}`,
                    `database: ${health?.database || 'unknown'}`,
                    `uptime: ${formatUptime(data.aggregates.uptimeSeconds)}`,
                    `aiConfigured: ${String(data.aggregates.aiConfigured)}`,
                  ]}
                />
              </Surface>

              <Surface className="space-y-3">
                <h2 className="text-sm font-semibold text-ink">Support cases</h2>
                {data.supportCases.length === 0 ? (
                  <p className="text-xs text-ink-muted">No support cases recorded.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {data.supportCases.map((c) => (
                      <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium text-ink">{c.subject}</p>
                          <MetaLine items={[c.category, c.priority, formatDateTime(c.createdAt)]} />
                        </div>
                        <Select
                          aria-label={`Status for ${c.subject}`}
                          value={c.status}
                          onChange={(e) => updateCase(c.id, e.target.value)}
                          className="h-8 w-36 text-xs"
                        >
                          <option value="open">Open</option>
                          <option value="in_progress">In progress</option>
                          <option value="resolved">Resolved</option>
                        </Select>
                      </div>
                    ))}
                  </div>
                )}
              </Surface>

              <Surface className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold text-ink">Inbound contact & compliance queue</h2>
                  <p className="text-xs text-ink-muted">
                    {data.aggregates.openContactRequests ?? 0} open contact/demo inquiries and {data.aggregates.openComplianceRequests ?? 0} open compliance/DSAR requests await review.
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => navigate('/platform/requests')}>
                  Open Request Queue →
                </Button>
              </Surface>

              <Surface className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-0.5">
                    <h2 className="text-sm font-semibold text-ink">Support access grants</h2>
                    <p className="text-xs text-ink-muted">Time-boxed, org-scoped grants for cross-tenant support. Same-org actions pass by standing role; cross-tenant admin mutations require an active grant (SG-05).</p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => void loadGrants()} loading={grantsLoading}>Refresh</Button>
                </div>
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                  <Input aria-label="Target organization id" placeholder="Organization id" value={grantForm.organizationId} onChange={(e) => setGrantForm((f) => ({ ...f, organizationId: e.target.value }))} className="h-9 text-xs" />
                  <Input aria-label="Ticket reference" placeholder="Ticket reference" value={grantForm.ticketRef} onChange={(e) => setGrantForm((f) => ({ ...f, ticketRef: e.target.value }))} className="h-9 text-xs" />
                  <Input aria-label="Purpose" placeholder="Purpose (why access is needed)" value={grantForm.purpose} onChange={(e) => setGrantForm((f) => ({ ...f, purpose: e.target.value }))} className="h-9 text-xs md:col-span-2 lg:col-span-1" />
                  <Select aria-label="Scope mode" value={grantForm.mode} onChange={(e) => setGrantForm((f) => ({ ...f, mode: e.target.value === 'write' ? 'write' : 'read' }))} className="h-9 text-xs">
                    <option value="read">Read scope</option>
                    <option value="write">Write scope</option>
                  </Select>
                  <Input aria-label="Duration hours" type="number" min={1} max={24} value={grantForm.durationHours} onChange={(e) => setGrantForm((f) => ({ ...f, durationHours: e.target.value }))} className="h-9 text-xs" />
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-2 text-xs text-ink-secondary">
                      <input type="checkbox" checked={grantForm.emergency} onChange={(e) => setGrantForm((f) => ({ ...f, emergency: e.target.checked }))} />
                      Break-glass
                    </label>
                    <Input aria-label="Incident reference" placeholder="Incident ref (break-glass)" value={grantForm.incidentRef} onChange={(e) => setGrantForm((f) => ({ ...f, incidentRef: e.target.value }))} className="h-9 text-xs" disabled={!grantForm.emergency} />
                  </div>
                </div>
                <div>
                  <Button size="sm" onClick={() => void requestSupportGrant()} loading={grantBusy === 'request'} disabled={!grantForm.organizationId.trim() || !grantForm.purpose.trim() || !grantForm.ticketRef.trim()}>
                    Request grant
                  </Button>
                </div>
                {grantsLoading ? <Skeleton className="h-24 w-full" /> : grants.length === 0 ? (
                  <p className="text-xs text-ink-muted">No support access grants recorded.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {grants.map((g) => (
                      <div key={g.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium text-ink">{g.organizationId} <span className="font-normal text-ink-muted">· {g.scope?.mode ?? 'read'} · {g.effectiveStatus}</span></p>
                          <p className="text-xs text-ink-secondary">{g.purpose}</p>
                          <MetaLine items={[`ticket: ${g.ticketRef}`, g.emergency ? `break-glass${g.incidentRef ? ` (${g.incidentRef})` : ''}` : 'standard', `requested ${formatDateTime(g.requestedAt)}`, g.expiresAt ? `expires ${formatDateTime(g.expiresAt)}` : 'no expiry', g.customerDecision ? `customer: ${g.customerDecision}` : 'customer: no decision', g.postReviewedAt ? 'post-reviewed' : (g.emergency ? 'post-review pending' : 'no post-review needed')]} />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {g.status === 'pending' && (
                            <>
                              <Button size="sm" variant="secondary" loading={grantBusy === `approve:${g.id}`} onClick={() => void actOnGrant(g.id, 'approve')}>Approve</Button>
                              <Button size="sm" variant="secondary" loading={grantBusy === `deny:${g.id}`} onClick={() => void actOnGrant(g.id, 'deny')}>Deny</Button>
                            </>
                          )}
                          {(g.status === 'active' || g.status === 'pending') && (
                            <Button size="sm" variant="secondary" loading={grantBusy === `revoke:${g.id}`} onClick={() => void actOnGrant(g.id, 'revoke')}>Revoke</Button>
                          )}
                          {g.emergency && !g.postReviewedAt && (
                            <Button size="sm" variant="secondary" loading={grantBusy === `post-review:${g.id}`} onClick={() => void actOnGrant(g.id, 'post-review')}>Record post-review</Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Surface>
            </div>
          ) : section === 'costs' ? (
            costsError ? (
              <Alert tone="danger">{costsError}</Alert>
            ) : costsLoading || !costs ? (
              <Skeleton className="h-80 w-full" />
            ) : (
              <div className="space-y-6">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {[
                    ['MRR', formatUsd(costs.mrrUsd), `${costs.activePaidSubscriptions} active · ${costs.trialingSubscriptions} trialing`],
                    ['AI spend (month)', formatUsd(costs.aiSpendMonthUsd), `${costs.aiCallsMonth} calls · ${costs.monthLabel}`],
                    ['Gross margin', formatUsd(costs.grossMarginUsd), costs.grossMarginPercent == null ? 'No MRR yet' : `${costs.grossMarginPercent}% of MRR`],
                    ['Fixed monthly cost', formatUsd(costs.fixedMonthlyCostUsd), 'PLATFORM_MONTHLY_FIXED_COST_USD'],
                  ].map(([label, val, sub]) => (
                    <Surface key={label} padding="sm" className="space-y-1">
                      <p className="text-xs text-ink-muted">{label}</p>
                      <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{val}</p>
                      <p className="text-[11px] text-ink-muted">{sub}</p>
                    </Surface>
                  ))}
                </div>

                <Surface className="space-y-2">
                  <h2 className="text-sm font-semibold text-ink">Cost basis</h2>
                  <MetaLine
                    mono
                    items={[
                      `month: ${costs.monthLabel}`,
                      `all-time AI spend: ${formatUsd(costs.aiSpendAllTimeUsd)}`,
                      `input: ${costs.tokensMonth.input.toLocaleString()}`,
                      `cached: ${costs.tokensMonth.cached.toLocaleString()}`,
                      `output: ${costs.tokensMonth.output.toLocaleString()}`,
                      `thinking: ${costs.tokensMonth.thought.toLocaleString()}`,
                    ]}
                  />
                  <p className="text-xs text-ink-muted">{costs.pricingNote}</p>
                </Surface>

                <Surface className="space-y-3">
                  <h2 className="text-sm font-semibold text-ink">AI spend by feature ({costs.monthLabel})</h2>
                  {costs.aiCostByFeature.length === 0 ? (
                    <p className="text-xs text-ink-muted">No AI cost events recorded this month yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] text-left text-sm">
                        <thead className="border-b border-line text-xs text-ink-muted">
                          <tr>
                            <th className="py-2 pr-4 font-medium">Feature</th>
                            <th className="py-2 pr-4 font-medium">Calls</th>
                            <th className="py-2 pr-4 font-medium">Input tokens</th>
                            <th className="py-2 pr-4 font-medium">Output tokens</th>
                            <th className="py-2 pr-4 font-medium">Thinking tokens</th>
                            <th className="py-2 font-medium">Cost</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {costs.aiCostByFeature.map((f) => (
                            <tr key={f.feature}>
                              <td className="py-2.5 pr-4 font-mono text-xs text-ink">{f.feature}</td>
                              <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-ink-secondary">{f.calls.toLocaleString()}</td>
                              <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-ink-secondary">{f.inputTokens.toLocaleString()}</td>
                              <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-ink-secondary">{f.outputTokens.toLocaleString()}</td>
                              <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-ink-secondary">{f.thoughtTokens.toLocaleString()}</td>
                              <td className="py-2.5 font-mono text-xs font-semibold tabular-nums text-ink">{formatUsd(f.costUsd)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Surface>

                <Surface className="space-y-3">
                  <h2 className="text-sm font-semibold text-ink">Top tenants by AI cost ({costs.monthLabel})</h2>
                  {costs.aiCostByTenant.length === 0 ? (
                    <p className="text-xs text-ink-muted">No tenant AI spend recorded this month yet.</p>
                  ) : (
                    <div className="divide-y divide-line">
                      {costs.aiCostByTenant.map((t) => (
                        <div key={t.organizationId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                          <div className="space-y-0.5">
                            <p className="text-sm font-medium text-ink">{t.organizationName}</p>
                            <p className="font-mono text-[11px] text-ink-muted">{t.organizationId}</p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono text-sm font-semibold tabular-nums text-ink">{formatUsd(t.costUsd)}</p>
                            <p className="font-mono text-[11px] text-ink-muted">{t.calls.toLocaleString()} calls</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Surface>

                <Surface className="space-y-3">
                  <h2 className="text-sm font-semibold text-ink">Plans & pricing</h2>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px] text-left text-sm">
                      <thead className="border-b border-line text-xs text-ink-muted">
                        <tr>
                          <th className="py-2 pr-4 font-medium">Plan</th>
                          <th className="py-2 pr-4 font-medium">Monthly</th>
                          <th className="py-2 pr-4 font-medium">Included seats</th>
                          <th className="py-2 pr-4 font-medium">Extra seat / mo</th>
                          <th className="py-2 font-medium">Max extra seats</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {costs.plans.map((p) => (
                          <tr key={p.key}>
                            <td className="py-2.5 pr-4 font-medium text-ink">{p.name}</td>
                            <td className="py-2.5 pr-4 font-mono text-xs text-ink-secondary">{p.monthlyUsd == null ? 'Custom quote' : `${formatUsd(p.monthlyUsd)}/mo`}</td>
                            <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-ink-secondary">{p.includedSeats}</td>
                            <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-ink-secondary">{formatUsd(p.extraSeatMonthlyUsd)}</td>
                            <td className="py-2.5 font-mono text-xs tabular-nums text-ink-secondary">{p.maxExtraSeats}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-[11px] text-ink-muted">Annual billing saves 20%. Enterprise is custom-quote only. Every signup starts with a 2-day trial at Professional-equivalent limits.</p>
                </Surface>
              </div>
            )
          ) : (
            <div className="space-y-6">
              <Surface className="space-y-3">
                <h2 className="text-sm font-semibold text-ink">Abuse reports</h2>
                {abuseReports.length === 0 ? (
                  <p className="text-xs text-ink-muted">No abuse reports recorded.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {abuseReports.map((report) => (
                      <div key={report.id} className="space-y-2 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium text-ink">
                              {report.category} · {report.severity} · {report.targetType}
                            </p>
                            <p className="text-xs text-ink-muted">
                              {report.targetRef} · {formatDateTime(report.createdAt)} · {report.status}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              value={abuseResolution[report.id] ?? report.resolution}
                              onChange={(e) => setAbuseResolution((prev) => ({ ...prev, [report.id]: e.target.value }))}
                              placeholder="Resolution note"
                              className="h-8 w-48 text-xs"
                              aria-label={`Resolution for abuse report ${report.id}`}
                            />
                            <Select
                              aria-label={`Status for abuse report ${report.id}`}
                              value={report.status}
                              onChange={(e) => void updateAbuseReport(report.id, e.target.value)}
                              className="h-8 w-36 text-xs"
                              disabled={abuseBusy === report.id}
                            >
                              <option value="open">Open</option>
                              <option value="investigating">Investigating</option>
                              <option value="resolved">Resolved</option>
                              <option value="dismissed">Dismissed</option>
                            </Select>
                          </div>
                        </div>
                        <p className="text-xs text-ink-secondary">{report.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
              </Surface>

              <Surface className="space-y-3">
                <h2 className="text-sm font-semibold text-ink">Feature flags</h2>
                <div className="divide-y divide-line">
                  {data.featureFlags.map((f) => (
                    <div key={f.id} className="flex items-center justify-between gap-4 py-3">
                      <div>
                        <p className="text-sm font-medium text-ink">{f.label}</p>
                        <p className="text-xs text-ink-muted">{f.description}</p>
                      </div>
                      <Switch checked={f.enabled} onChange={(next) => toggleFlag(f.id, next)} label={f.label} />
                    </div>
                  ))}
                </div>
              </Surface>

              <Surface className="space-y-3">
                <h2 className="text-sm font-semibold text-ink">Recent security events</h2>
                {data.securityEvents.length === 0 ? (
                  <p className="text-xs text-ink-muted">No security events.</p>
                ) : (
                  <div className="divide-y divide-line text-xs">
                    {data.securityEvents.map((se) => (
                      <div key={se.id} className="flex items-start justify-between gap-3 py-3">
                        <div className="space-y-0.5">
                          <StatusLine tone="warn" label={`${se.severity} · ${se.eventType}`} />
                          <p className="text-ink-secondary">{se.summary}</p>
                        </div>
                        <span className="font-mono text-[10px] text-ink-muted">{formatDateTime(se.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Surface>
            </div>
          )}
        </>
      )}
    </div>
  );
}
