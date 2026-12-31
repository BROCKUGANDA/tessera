import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, Circle, Copy, CreditCard, Download, MailPlus, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { apiDownload, apiJson } from '../../lib/firebase';
import type { AuditEvent, Organization } from '../../lib/types';
import { copyText, formatDate, formatDateTime, formatUsd } from '../../lib/format';
import {
  Alert,
  Button,
  Field,
  Input,
  MetaLine,
  PageHeader,
  Progress,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Tabs,
  useToast,
} from '../../components/ui';
import { BillingEnterpriseTab, ComplianceTab, DevelopersTab, SecuritySsoTab } from './OrgEnterpriseTabs';
import { PlanGate } from '../../components/billing/PlanGate';

interface OrgOverview {
  organization: Organization | null;
  teams: Array<{ id: string; name: string; department: string; description: string }>;
  members: Array<{ id: string; email: string; displayName: string; role?: string; roleKey?: string; status: string; teamName: string }>;
  subscription: {
    id: string;
    planKey: string;
    planName: string;
    billingCycle: string;
    seatLimit: number;
    monthlyPriceUsd: number;
    status: string;
  } | null;
  seatUsage: { capacity: number; activeSeats: number; pendingSeats: number; available: number } | null;
  usage: Array<{ id: string; metricKey: string; label: string; quantity: number; unit: string; limitValue: number; periodLabel: string }>;
  invoices: Array<{ id: string; invoiceNumber: string; amountUsd: number; status: string; issuedAt: string }>;
  supportCases: Array<{ id: string; subject: string; category: string; priority: string; status: string; createdAt: string }>;
  securityEvents: Array<{ id: string; severity: string; eventType: string; summary: string; resolved: boolean; createdAt: string }>;
}

interface InvitationRow {
  id: string;
  email: string;
  roleKey: string;
  invitedByName: string;
  status: string;
  expiresAt: string;
  createdAt: string;
}

interface SuppressionRow {
  id: string;
  subjectKey: string;
  counterpartyKey: string;
  ruleReason: string;
  active: boolean;
  createdAt: string;
}

const ORG_TABS = [
  { value: 'overview', label: 'Overview', to: '/org/overview' },
  { value: 'members', label: 'Members & Teams', to: '/org/members' },
  { value: 'policies', label: 'Policies', to: '/org/policies' },
  { value: 'audit', label: 'Audit Ledger', to: '/org/audit' },
  { value: 'billing', label: 'Billing', to: '/org/billing' },
  { value: 'security', label: 'Security & SSO', to: '/org/security' },
  { value: 'compliance', label: 'Compliance', to: '/org/compliance' },
  { value: 'developers', label: 'Developers', to: '/org/developers' },
];

function resolveSection(pathname: string): string {
  const seg = pathname.split('/')[2] || 'overview';
  if (seg === 'teams') return 'members';
  if (seg === 'governance' || seg === 'settings') return 'policies';
  if (['network', 'relationships', 'introductions', 'opportunities', 'integrations', 'analytics'].includes(seg))
    return 'overview';
  return ORG_TABS.some((t) => t.value === seg) ? seg : 'overview';
}

export function OrgWorkspacePage() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const section = resolveSection(pathname);

  const [data, setData] = useState<OrgOverview | null>(null);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [suppressions, setSuppressions] = useState<SuppressionRow[]>([]);
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<{ valid: boolean; checked: number; brokenEventId?: string } | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [teamName, setTeamName] = useState('');
  const [teamDept, setTeamDept] = useState('Investments');
  const [savingTeam, setSavingTeam] = useState(false);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('member');
  const [sendingInvite, setSendingInvite] = useState(false);
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  const [retention, setRetention] = useState(365);
  const [maxAutonomy, setMaxAutonomy] = useState(3);
  const [domain, setDomain] = useState('');
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [supCounterparty, setSupCounterparty] = useState('');
  const [supReason, setSupReason] = useState<'org_policy' | 'user_block' | 'repeated_decline' | 'abuse_report'>('org_policy');
  const [savingSup, setSavingSup] = useState(false);

  const [auditQuery, setAuditQuery] = useState('');
  const [auditOutcome, setAuditOutcome] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, au, invRes, supRes, ssoRes] = await Promise.all([
        apiJson<OrgOverview>('/api/v1/org/overview'),
        apiJson<{ events: AuditEvent[] }>('/api/v1/org/audit'),
        apiJson<{ invitations: InvitationRow[] }>('/api/v1/org/invitations').catch(() => ({ invitations: [] })),
        apiJson<{ rules: SuppressionRow[] }>('/api/v1/org/suppressions').catch(() => ({ rules: [] })),
        apiJson<{ config?: { enabled?: boolean; providerType?: string } }>('/api/v1/org/sso').catch(() => ({ config: undefined })),
      ]);
      setData(ov);
      setAudit(au.events);
      setInvitations(invRes.invitations);
      setSuppressions(supRes.rules);
      setSsoEnabled(Boolean(ssoRes.config?.enabled && ssoRes.config?.providerType !== 'none'));
      if (ov.organization) {
        setRetention(ov.organization.retentionDays || 365);
        setDomain(ov.organization.domain || '');
        const cap = Number(ov.organization.policies?.['maxAgentAutonomy'] ?? 3);
        setMaxAutonomy(Number.isFinite(cap) ? Math.min(3, Math.max(0, cap)) : 3);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load organization workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleVerifyChain = async () => {
    setVerifying(true);
    try {
      const res = await apiJson<{ verification: { valid: boolean; checked: number; brokenEventId?: string } }>(
        '/api/v1/org/audit/verify',
        { method: 'POST' },
      );
      setVerifyResult(res.verification);
      pushToast(
        res.verification.valid
          ? `Audit chain verified (${res.verification.checked} events intact).`
          : 'Audit hash chain discrepancy detected.',
        res.verification.valid ? 'ok' : 'danger',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Verification failed.', 'danger');
    } finally {
      setVerifying(false);
    }
  };

  const handleCreateTeam = async (e: FormEvent) => {
    e.preventDefault();
    setSavingTeam(true);
    try {
      await apiJson('/api/v1/org/teams', {
        method: 'POST',
        body: JSON.stringify({ name: teamName, department: teamDept }),
      });
      setTeamName('');
      pushToast('Team created.');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create team.', 'danger');
    } finally {
      setSavingTeam(false);
    }
  };

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    setSendingInvite(true);
    try {
      const res = await apiJson<{ inviteUrl: string }>('/api/v1/org/invitations', {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail, roleKey: inviteRole }),
      });
      setLastInviteUrl(res.inviteUrl);
      setInviteEmail('');
      pushToast('Invitation created. Share the one-time link below.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create invitation.', 'danger');
    } finally {
      setSendingInvite(false);
    }
  };

  const revokeInvite = async (id: string) => {
    try {
      await apiJson(`/api/v1/org/invitations/${id}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to revoke invitation.', 'danger');
      return;
    }
    pushToast('Invitation revoked.', 'info');
    await load();
  };

  const updateMember = async (memberId: string, patch: { roleKey?: string; status?: string }) => {
    try {
      await apiJson(`/api/v1/org/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      pushToast('Member updated.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update member.', 'danger');
    }
  };

  const handleSavePolicies = async (e: FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    try {
      await apiJson('/api/v1/org/policies', {
        method: 'PATCH',
        body: JSON.stringify({
          retentionDays: retention,
          domain,
          policies: { maxAgentAutonomy: maxAutonomy },
        }),
      });
      pushToast('Organization governance policies saved.');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update policies.', 'danger');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleAddSuppression = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSup(true);
    try {
      await apiJson('/api/v1/org/suppressions', {
        method: 'POST',
        body: JSON.stringify({ counterpartyKey: supCounterparty, ruleReason: supReason }),
      });
      setSupCounterparty('');
      pushToast('Suppression rule added.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to add suppression rule.', 'danger');
    } finally {
      setSavingSup(false);
    }
  };

  const deleteSuppression = async (id: string) => {
    try {
      await apiJson(`/api/v1/org/suppressions/${id}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete suppression rule.', 'danger');
      return;
    }
    setSuppressions((prev) => prev.filter((r) => r.id !== id));
    pushToast('Suppression rule removed.', 'info');
  };

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    return audit.filter((ev) => {
      if (auditOutcome !== 'all' && ev.outcome !== auditOutcome) return false;
      if (q && !`${ev.action} ${ev.actorLabel} ${ev.summary} ${ev.resourceType}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [audit, auditQuery, auditOutcome]);

  const checklist = data
    ? [
        { label: 'Primary domain verified', done: Boolean(data.organization?.domainVerified), to: '/org/security' },
        { label: 'Active subscription configured', done: data.subscription?.status === 'active', to: '/org/checkout' },
        { label: 'Audit events logged', done: audit.length > 0, to: '/org/audit' },
        { label: 'Team members onboarded or invited', done: data.members.length > 1 || invitations.length > 0, to: '/org/members' },
        { label: 'SSO federation enabled', done: ssoEnabled, to: '/org/security' },
      ]
    : [];

  const seatUsageRow = data?.seatUsage ?? null;
  const seatCapacity = seatUsageRow?.capacity ?? data?.subscription?.seatLimit ?? 0;
  const seatUsed =
    seatUsageRow
      ? seatUsageRow.activeSeats + seatUsageRow.pendingSeats
      : data
        ? data.members.filter((m) => m.roleKey !== 'external_participant').length
        : 0;
  const pendingSeatCount = seatUsageRow ? seatUsageRow.pendingSeats : invitations.filter((i) => i.status === 'pending').length;
  const seatCapacityLabel = seatCapacity > 0 ? String(seatCapacity) : '—';
  const seatCapacityMax = seatCapacity > 0 ? seatCapacity : 1;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Enterprise Administration"
        title={data?.organization?.name || 'Organization Workspace'}
        description="Manage teams, governance policies, tamper-evident audit verification, Paystack billing, SSO/SCIM, compliance readiness, and developer access."
        actions={
          <Link to="/org/checkout">
            <Button size="sm" variant="primary">
              <CreditCard className="h-3.5 w-3.5" /> Paystack Checkout
            </Button>
          </Link>
        }
      />

      <Tabs
        value={section}
        onChange={(v) => {
          const t = ORG_TABS.find((x) => x.value === v);
          if (t) navigate(t.to);
        }}
        items={ORG_TABS.map((t) => ({ value: t.value, label: t.label }))}
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading || !data ? (
        <Skeleton className="h-80 w-full" />
      ) : section === 'overview' ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Members', String(data.members.length), `Seat limit: ${data.subscription?.seatLimit ?? '—'}`],
              ['Teams', String(data.teams.length), 'Scoped org units'],
              ['Plan tier', data.subscription?.planName || data.organization?.planTier || '—', data.subscription ? `${formatUsd(data.subscription.monthlyPriceUsd)}/mo` : ''],
              ['Audit events', String(audit.length), `Retention: ${data.organization?.retentionDays ?? 365}d`],
            ].map(([label, val, sub]) => (
              <Surface key={label} padding="sm" className="space-y-1">
                <p className="text-xs text-ink-muted">{label}</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{val}</p>
                <p className="text-[11px] text-ink-muted">{sub}</p>
              </Surface>
            ))}
          </div>

          <Surface className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">Organization readiness checklist</h2>
              <span className="font-mono text-xs tabular-nums text-warm">
                {checklist.filter((c) => c.done).length} / {checklist.length} complete
              </span>
            </div>
            <div className="divide-y divide-line text-xs">
              {checklist.map((item) => (
                <Link key={item.label} to={item.to} className="flex items-center justify-between gap-3 py-2.5 hover:text-accent">
                  <span className="flex items-center gap-2.5">
                    {item.done ? (
                      <CheckCircle2 className="h-4 w-4 text-tone-ok shrink-0" />
                    ) : (
                      <Circle className="h-4 w-4 text-ink-muted shrink-0" />
                    )}
                    <span className={item.done ? 'text-ink-muted line-through' : 'font-medium text-ink'}>
                      {item.label}
                    </span>
                  </span>
                  <span className="text-ink-muted">{item.done ? 'Done' : 'Configure →'}</span>
                </Link>
              ))}
            </div>
          </Surface>

          <Surface className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Entitlement usage</h2>
            <div className="space-y-3 text-xs">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-ink-secondary">
                  <span>Seats</span>
                  <span>{seatUsed} / {seatCapacityLabel} committed</span>
                </div>
                <Progress value={seatUsed} max={seatCapacityMax} />
                {pendingSeatCount > 0 && (
                  <p className="text-ink-muted">{pendingSeatCount} pending invitation(s) reserve seats.</p>
                )}
              </div>
              {(data.usage ?? []).map((u) => {
                const limit = typeof u.limitValue === 'number' ? u.limitValue : 0;
                const unlimited = !Number.isFinite(limit);
                const notIncluded = !unlimited && limit <= 0;
                const pct = unlimited || notIncluded ? 0 : Math.max(0, Math.min(100, Math.round((u.quantity / limit) * 100)));
                const atLimit = !unlimited && (notIncluded ? u.quantity > 0 : u.quantity >= limit);
                return (
                  <div key={u.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-ink-secondary">
                      <span>{u.label}</span>
                      <span className={atLimit ? 'font-medium text-tone-danger' : ''}>
                        {u.quantity} / {notIncluded ? 'Not included' : unlimited ? 'Unlimited' : limit} {u.unit} · {u.periodLabel || 'current period'}
                      </span>
                    </div>
                    {notIncluded ? (
                      <p className="text-[11px] text-ink-muted">Upgrade your plan to unlock this allowance.</p>
                    ) : unlimited ? (
                      <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-tone-ok/25" />
                    ) : (
                      <Progress value={pct} max={100} />
                    )}
                  </div>
                );
              })}
            </div>
          </Surface>

          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">Organization workspaces</h2>
            <p className="text-xs text-ink-muted">
              Operational views operate strictly inside tenant{' '}
              <span className="font-mono text-ink">{data.organization?.id}</span> without exposing
              colleagues’ private agent memories.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link to="/app/network"><Button size="sm" variant="secondary">Org network graph</Button></Link>
              <Link to="/app/introductions"><Button size="sm" variant="secondary">Introductions</Button></Link>
              <Link to="/app/opportunities"><Button size="sm" variant="secondary">Pipelines</Button></Link>
              <Link to="/app/integrations"><Button size="sm" variant="secondary">Integrations</Button></Link>
              <Link to="/app/analytics"><Button size="sm" variant="secondary">Analytics</Button></Link>
              <Link to="/org/compliance"><Button size="sm" variant="secondary">Compliance workbench</Button></Link>
              <Link to="/org/developers"><Button size="sm" variant="secondary">Developer console</Button></Link>
            </div>
          </Surface>
        </div>
      ) : section === 'members' ? (
        <div className="space-y-6">
          <Surface padding="none" className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="border-b border-line bg-surface-muted/60 text-xs text-ink-muted">
                <tr>
                  <th className="px-5 py-3 font-medium">Member</th>
                  <th className="px-5 py-3 font-medium">Role</th>
                  <th className="px-5 py-3 font-medium">Team</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.members.map((m) => {
                  const roleVal = m.roleKey || m.role || 'member';
                  return (
                    <tr key={m.id}>
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-ink">{m.displayName}</p>
                        <p className="text-xs text-ink-muted">{m.email}</p>
                      </td>
                      <td className="px-5 py-3.5">
                        <Select
                          aria-label={`Role for ${m.displayName}`}
                          value={roleVal}
                          onChange={(e) => updateMember(m.id, { roleKey: e.target.value })}
                          className="w-44 text-xs"
                        >
                          <option value="member">Member</option>
                          <option value="relationship_manager">Relationship manager</option>
                          <option value="org_admin">Org admin</option>
                          <option value="external_participant">External participant</option>
                        </Select>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-ink-secondary">{m.teamName}</td>
                      <td className="px-5 py-3.5">
                        <Select
                          aria-label={`Status for ${m.displayName}`}
                          value={m.status}
                          onChange={(e) => updateMember(m.id, { status: e.target.value })}
                          className="w-32 text-xs"
                        >
                          <option value="active">Active</option>
                          <option value="suspended">Suspended</option>
                        </Select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Surface>

          <Surface className="space-y-4">
            <div className="flex items-center gap-2">
              <MailPlus className="h-4 w-4 text-warm" />
              <h2 className="text-sm font-semibold text-ink">Invite teammate</h2>
            </div>

            {lastInviteUrl && (
              <Alert tone="ok" title="Share this one-time invitation link">
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-line bg-surface px-3 py-2">
                  <code className="break-all font-mono text-[11px] text-ink">{lastInviteUrl}</code>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      const ok = await copyText(lastInviteUrl);
                      pushToast(ok ? 'Invitation link copied.' : 'Clipboard access is unavailable. Select and copy the link manually.', ok ? 'ok' : 'danger');
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy
                  </Button>
                </div>
              </Alert>
            )}

            <form onSubmit={handleInvite} className="grid gap-3 sm:grid-cols-12 sm:items-end">
              <Field label="Work email" required className="sm:col-span-5">
                <Input type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="colleague@organization.com" />
              </Field>
              <Field label="Assigned role" className="sm:col-span-4">
                <Select value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
                  <option value="member">Member</option>
                  <option value="relationship_manager">Relationship manager</option>
                  <option value="org_admin">Org admin</option>
                  <option value="external_participant">External participant</option>
                </Select>
              </Field>
              <div className="sm:col-span-3">
                <Button type="submit" variant="primary" className="w-full" loading={sendingInvite}>
                  Create invite link
                </Button>
              </div>
            </form>

            {invitations.length > 0 && (
              <div className="divide-y divide-line border-t border-line text-xs">
                {invitations.map((inv) => (
                  <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-medium text-ink">{inv.email}</p>
                      <MetaLine items={[inv.roleKey.replace(/_/g, ' '), `Expires ${formatDate(inv.expiresAt)}`]} />
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusLine tone={inv.status === 'pending' ? 'warn' : inv.status === 'accepted' ? 'ok' : 'neutral'} label={inv.status} />
                      {inv.status === 'pending' && (
                        <Button size="sm" variant="ghost" onClick={() => revokeInvite(inv.id)}>Revoke</Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Surface>

          <Surface className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Teams ({data.teams.length})</h2>
            <div className="divide-y divide-line text-xs">
              {data.teams.map((t) => (
                <div key={t.id} className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-ink">{t.name}</span>
                  <span className="text-ink-muted">{t.department}</span>
                </div>
              ))}
            </div>
            <form onSubmit={handleCreateTeam} className="grid gap-3 border-t border-line pt-4 sm:grid-cols-12 sm:items-end">
              <Field label="New team name" className="sm:col-span-5">
                <Input required value={teamName} onChange={(e) => setTeamName(e.target.value)} placeholder="Climate & Energy Practice" />
              </Field>
              <Field label="Department" className="sm:col-span-4">
                <Input value={teamDept} onChange={(e) => setTeamDept(e.target.value)} />
              </Field>
              <div className="sm:col-span-3">
                <Button type="submit" variant="primary" className="w-full" loading={savingTeam}>
                  <Plus className="h-3.5 w-3.5" /> Add team
                </Button>
              </div>
            </form>
          </Surface>
        </div>
      ) : section === 'policies' ? (
        <div className="space-y-6 max-w-3xl">
          <Surface className="space-y-5">
            <h2 className="text-sm font-semibold text-ink">Governance & retention controls</h2>
            <form onSubmit={handleSavePolicies} className="space-y-4">
              <Field label="Verified organization domain">
                <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="meridian.example" />
              </Field>
              <Field label="Workspace agent autonomy ceiling (0–3)" hint="Level 4 is strictly prohibited globally.">
                <Select value={String(maxAutonomy)} onChange={(e) => setMaxAutonomy(Number(e.target.value))}>
                  <option value="0">Level 0 · Manual</option>
                  <option value="1">Level 1 · Assisted discovery</option>
                  <option value="2">Level 2 · Private A2A negotiation</option>
                  <option value="3">Level 3 · Conditional orchestration</option>
                </Select>
              </Field>
              <Field label="Audit & record retention (days)" hint="30 to 3,650 days.">
                <Input type="number" min={30} max={3650} value={retention} onChange={(e) => setRetention(Number(e.target.value))} />
              </Field>
              <Button type="submit" variant="primary" loading={savingPolicy}>
                Save governance policies
              </Button>
            </form>
          </Surface>

          <Surface className="space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-ink">Organization suppression rules</h2>
              <p className="text-xs text-ink-muted">
                Block specific counterparty domains, firms, or identifiers from matching across the tenant.
              </p>
            </div>
            <form onSubmit={handleAddSuppression} className="grid gap-3 sm:grid-cols-12 sm:items-end">
              <Field label="Counterparty / domain" required className="sm:col-span-6">
                <Input required value={supCounterparty} onChange={(e) => setSupCounterparty(e.target.value)} placeholder="competitor.com or firm name" />
              </Field>
              <Field label="Reason" className="sm:col-span-4">
                <Select value={supReason} onChange={(e) => setSupReason(e.target.value as SuppressionRow['ruleReason'] & ('org_policy' | 'user_block' | 'repeated_decline' | 'abuse_report'))}>
                  <option value="org_policy">Organization policy</option>
                  <option value="repeated_decline">Repeated decline</option>
                  <option value="user_block">User block</option>
                  <option value="abuse_report">Abuse report</option>
                </Select>
              </Field>
              <div className="sm:col-span-2">
                <Button type="submit" size="sm" variant="primary" className="w-full" loading={savingSup}>Add</Button>
              </div>
            </form>
            {suppressions.length === 0 ? (
              <p className="text-xs text-ink-muted">No organization-wide suppression rules defined.</p>
            ) : (
              <div className="divide-y divide-line border-t border-line text-xs">
                {suppressions.map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-medium text-ink">{r.counterpartyKey}</p>
                      <MetaLine items={[r.ruleReason.replace(/_/g, ' '), formatDate(r.createdAt)]} />
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => deleteSuppression(r.id)} aria-label="Delete rule">
                      <Trash2 className="h-3.5 w-3.5 text-ink-muted" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Surface>
        </div>
      ) : section === 'audit' ? (
        <div className="space-y-4">
          <Surface padding="sm" className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-ink">SHA-256 tamper-evident hash chain</p>
              <p className="text-xs text-ink-muted">
                Every audit event links cryptographically to its predecessor inside this tenant ledger.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => apiDownload('/api/v1/org/audit/export?format=csv', 'tessera-audit-ledger.csv').catch(() => pushToast('Export failed.', 'danger'))}
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => apiDownload('/api/v1/org/audit/export?format=json', 'tessera-audit-ledger.json').catch(() => pushToast('Export failed.', 'danger'))}
              >
                <Download className="h-3.5 w-3.5" /> JSON
              </Button>
              <Button size="sm" variant="primary" loading={verifying} onClick={handleVerifyChain}>
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Verify hash chain</span>
              </Button>
            </div>
          </Surface>

          <div className="flex flex-wrap items-center gap-3">
            <Input
              aria-label="Filter audit events by action, actor, or summary"
              value={auditQuery}
              onChange={(e) => setAuditQuery(e.target.value)}
              placeholder="Filter by action, actor, or summary…"
              className="max-w-sm"
            />
            <Select
              aria-label="Filter audit outcome"
              value={auditOutcome}
              onChange={(e) => setAuditOutcome(e.target.value)}
              className="w-40"
            >
              <option value="all">All outcomes</option>
              <option value="allowed">Allowed</option>
              <option value="denied">Denied</option>
              <option value="error">Error</option>
            </Select>
          </div>

          {verifyResult && (
            <Alert tone={verifyResult.valid ? 'ok' : 'danger'} title={verifyResult.valid ? 'Hash chain verified intact' : 'Hash chain verification failed'}>
              Checked {verifyResult.checked} consecutive event record(s).
              {verifyResult.brokenEventId ? ` First discrepancy at ${verifyResult.brokenEventId}.` : ''}
            </Alert>
          )}

          <Surface padding="none" className="divide-y divide-line">
            {filteredAudit.length === 0 ? (
              <p className="px-5 py-6 text-xs text-ink-muted">No audit events match your filter.</p>
            ) : (
              filteredAudit.map((ev) => (
                <div key={ev.id} className="space-y-1 px-5 py-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium text-ink">
                      {ev.action} <span className="font-normal text-ink-muted">· {ev.actorLabel} · {ev.outcome}</span>
                    </p>
                    <span className="font-mono text-[10px] text-ink-muted">{formatDateTime(ev.createdAt)}</span>
                  </div>
                  <p className="text-ink-secondary">{ev.summary}</p>
                  <p className="truncate font-mono text-[10px] text-ink-muted">
                    hash: {ev.eventHash}
                  </p>
                </div>
              ))
            )}
          </Surface>
        </div>
      ) : section === 'billing' ? (
        <BillingEnterpriseTab onReload={load} />
      ) : section === 'security' ? (
        <SecuritySsoTab
          securityEvents={data.securityEvents}
          onReload={load}
          planKey={data.subscription?.planKey || data.organization?.planTier || 'professional'}
        />
      ) : section === 'compliance' ? (
        <PlanGate feature="complianceWorkbench">
          <ComplianceTab />
        </PlanGate>
      ) : (
        <PlanGate feature="apiKeysWebhooks">
          <DevelopersTab />
        </PlanGate>
      )}
    </div>
  );
}
