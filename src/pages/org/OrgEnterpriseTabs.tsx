import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  Globe,
  KeyRound,
  Plus,
  Printer,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
} from 'lucide-react';
import { apiDownload, apiJson } from '../../lib/firebase';
import { copyText, formatDate, formatDateTime, formatUsd } from '../../lib/format';
import { CURRENCIES, formatCurrencyMinor, type CurrencyCode } from '../../domain/billingAndTools';
import { formatUsageLimit, usageBarPercent } from '../../domain/entitlements';
import {
  Alert,
  Button,
  Dialog,
  Field,
  Input,
  MetaLine,
  Progress,
  SegmentedControl,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Switch,
  Textarea,
  useToast,
} from '../../components/ui';

// ============================================================================
// 1. COMPLIANCE & TRUST WORKBENCH TAB
// ============================================================================

interface ComplianceControl {
  id: string;
  framework: string;
  code: string;
  title: string;
  status: 'implemented' | 'in_progress' | 'planned' | 'customer_responsibility';
  owner: string;
  evidenceNote: string;
}

interface FrameworkSummary {
  framework: string;
  total: number;
  implemented: number;
  inProgress: number;
  readinessPercent: number;
}

interface Subprocessor {
  name: string;
  purpose: string;
  region: string;
  status: string;
}

interface ComplianceRequest {
  id: string;
  requestType: 'dpa' | 'security_pack' | 'dsar_export' | 'dsar_delete';
  requesterName: string;
  requesterEmail: string;
  companyName: string;
  notes: string;
  status: 'received' | 'in_review' | 'fulfilled';
  createdAt: string;
}

interface SupportAccessGrantRow {
  id: string;
  requesterUserId: string;
  purpose: string;
  scope: { mode?: string } | null;
  ticketRef: string;
  emergency: boolean;
  requestedAt: string;
  approvedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  status: string;
  customerDecision: string | null;
}

interface CompliancePayload {
  controls: ComplianceControl[];
  frameworks: FrameworkSummary[];
  subprocessors: Subprocessor[];
  requests: ComplianceRequest[];
  notice: string;
}

export function ComplianceTab() {
  const { pushToast } = useToast();
  const [data, setData] = useState<CompliancePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [fwFilter, setFwFilter] = useState('all');
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const [reqType, setReqType] = useState<ComplianceRequest['requestType']>('dpa');
  const [reqNotes, setReqNotes] = useState('');
  const [submittingReq, setSubmittingReq] = useState(false);
  const [supportAccess, setSupportAccess] = useState<SupportAccessGrantRow[]>([]);
  const [supportAccessLoading, setSupportAccessLoading] = useState(false);
  const [supportAccessBusy, setSupportAccessBusy] = useState<string | null>(null);
  const [abuseReports, setAbuseReports] = useState<Array<{ id: string; targetType: string; targetRef: string; category: string; severity: string; summary: string; status: string; resolution: string; createdAt: string }>>([]);
  const [abuseForm, setAbuseForm] = useState({ targetType: 'person', targetRef: '', category: 'harassment', severity: 'medium', summary: '' });
  const [abuseBusy, setAbuseBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<CompliancePayload>('/api/v1/org/compliance');
      setData(res);
      setNoteDrafts(Object.fromEntries(res.controls.map((c) => [c.id, c.evidenceNote || ''])));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load compliance workbench.', 'danger');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  const loadSupportAccess = useCallback(async () => {
    setSupportAccessLoading(true);
    try {
      const res = await apiJson<{ grants: SupportAccessGrantRow[] }>('/api/v1/org/support-access');
      setSupportAccess(res.grants || []);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load support access history.', 'danger');
    } finally {
      setSupportAccessLoading(false);
    }
  }, [pushToast]);

  const loadAbuseReports = useCallback(async () => {
    try {
      const res = await apiJson<{
        reports: Array<{ id: string; targetType: string; targetRef: string; category: string; severity: string; summary: string; status: string; resolution: string; createdAt: string }>;
      }>('/api/v1/org/abuse-reports');
      setAbuseReports(res.reports || []);
    } catch {
      /* non-fatal for compliance workbench */
    }
  }, []);

  useEffect(() => {
    void load();
    void loadSupportAccess();
    void loadAbuseReports();
  }, [load, loadSupportAccess, loadAbuseReports]);

  const updateControl = async (id: string, patch: Partial<Pick<ComplianceControl, 'status' | 'evidenceNote'>>) => {
    try {
      const res = await apiJson<{ control: ComplianceControl }>(`/api/v1/org/compliance/controls/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              controls: prev.controls.map((c) => (c.id === id ? res.control : c)),
            }
          : prev,
      );
      pushToast('Control record updated.', 'ok');
      if (patch.status) void load();
    } catch {
      pushToast('Unable to update control.', 'danger');
    }
  };

  const handleSubmitRequest = async (e: FormEvent) => {
    e.preventDefault();
    setSubmittingReq(true);
    try {
      await apiJson('/api/v1/compliance/requests', {
        method: 'POST',
        body: JSON.stringify({ requestType: reqType, notes: reqNotes }),
      });
      setReqNotes('');
      pushToast('Compliance request logged.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to submit request.', 'danger');
    } finally {
      setSubmittingReq(false);
    }
  };

  const updateRequestStatus = async (id: string, status: ComplianceRequest['status']) => {
    try {
      const res = await apiJson<{ request: ComplianceRequest }>(`/api/v1/org/compliance/requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setData((prev) =>
        prev ? { ...prev, requests: prev.requests.map((r) => (r.id === id ? res.request : r)) } : prev,
      );
      pushToast(`Request marked ${status.replace(/_/g, ' ')}.`, 'ok');
    } catch {
      pushToast('Unable to update request status.', 'danger');
    }
  };

  const submitAbuseReport = async () => {
    if (abuseForm.targetRef.trim().length === 0 || abuseForm.summary.trim().length < 5) {
      pushToast('Provide a target and a summary of at least 5 characters.', 'danger');
      return;
    }
    setAbuseBusy(true);
    try {
      await apiJson('/api/v1/org/abuse-reports', {
        method: 'POST',
        body: JSON.stringify({
          targetType: abuseForm.targetType,
          targetRef: abuseForm.targetRef.trim(),
          category: abuseForm.category.trim(),
          severity: abuseForm.severity,
          summary: abuseForm.summary.trim(),
        }),
      });
      setAbuseForm({ targetType: 'person', targetRef: '', category: 'harassment', severity: 'medium', summary: '' });
      pushToast('Abuse report submitted.', 'ok');
      await loadAbuseReports();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to submit abuse report.', 'danger');
    } finally {
      setAbuseBusy(false);
    }
  };

  const decideSupportAccess = async (id: string, decision: 'approved' | 'denied') => {
    setSupportAccessBusy(`${decision}:${id}`);
    try {
      await apiJson(`/api/v1/org/support-access/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      pushToast(`Support access ${decision}.`, 'ok');
      await loadSupportAccess();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to record support access decision.', 'danger');
    } finally {
      setSupportAccessBusy(null);
    }
  };

  if (loading || !data) return <Skeleton className="h-80 w-full" />;

  const visible = fwFilter === 'all' ? data.controls : data.controls.filter((c) => c.framework === fwFilter);

  return (
    <div className="space-y-6">
      <Alert tone="info" title="Self-assessment readiness tracker">
        {data.notice}
      </Alert>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {data.frameworks.map((fw) => (
          <Surface key={fw.framework} padding="sm" className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-xs font-semibold text-ink">{fw.framework}</p>
              <span className="font-mono text-lg font-semibold tabular-nums text-warm">{fw.readinessPercent}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-surface-muted">
              <div className="h-full bg-accent transition-all" style={{ width: `${fw.readinessPercent}%` }} />
            </div>
            <p className="text-[11px] text-ink-muted">
              {fw.implemented} implemented · {fw.inProgress} in progress · {fw.total} total
            </p>
          </Surface>
        ))}
      </div>

      <Surface className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-ink">Control matrix ({visible.length})</h2>
            <SegmentedControl
              items={[
                { value: 'all', label: 'All' },
                ...data.frameworks.map((f) => ({ value: f.framework, label: f.framework })),
              ]}
              value={fwFilter}
              onChange={setFwFilter}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => apiDownload('/api/v1/org/compliance/questionnaire?format=csv', 'tessera-security-questionnaire.csv').catch(() => pushToast('Export failed.', 'danger'))}
            >
              <Download className="h-3.5 w-3.5" /> Questionnaire CSV
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => apiDownload('/api/v1/org/compliance/questionnaire?format=json', 'tessera-security-questionnaire.json').catch(() => pushToast('Export failed.', 'danger'))}
            >
              <Download className="h-3.5 w-3.5" /> JSON
            </Button>
          </div>
        </div>

        <div className="divide-y divide-line">
          {visible.map((c) => (
            <div key={c.id} className="grid gap-3 py-3.5 text-xs lg:grid-cols-12 lg:items-start">
              <div className="space-y-1 lg:col-span-4">
                <MetaLine items={[c.framework, c.code, c.owner]} mono />
                <p className="font-medium text-ink">{c.title}</p>
              </div>
              <div className="lg:col-span-3">
                <Select
                  aria-label={`Status for ${c.code}`}
                  value={c.status}
                  onChange={(e) => updateControl(c.id, { status: e.target.value as ComplianceControl['status'] })}
                >
                  <option value="implemented">Implemented</option>
                  <option value="in_progress">In progress</option>
                  <option value="planned">Planned</option>
                  <option value="customer_responsibility">Customer responsibility</option>
                </Select>
              </div>
              <div className="flex gap-2 lg:col-span-5">
                <Input
                  aria-label={`Evidence note for ${c.code}`}
                  value={noteDrafts[c.id] ?? ''}
                  onChange={(e) => setNoteDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                  placeholder="Evidence note or artifact reference…"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={(noteDrafts[c.id] ?? '') === (c.evidenceNote || '')}
                  onClick={() => updateControl(c.id, { evidenceNote: noteDrafts[c.id] ?? '' })}
                >
                  Save
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Surface>

      <Surface padding="none" className="overflow-x-auto">
        <div className="border-b border-line px-5 py-3.5">
          <h2 className="text-sm font-semibold text-ink">Subprocessor registry</h2>
        </div>
        <table className="w-full min-w-[600px] text-left text-xs">
          <thead className="border-b border-line bg-surface-muted/60 text-ink-muted">
            <tr>
              <th className="px-5 py-2.5 font-medium">Provider</th>
              <th className="px-5 py-2.5 font-medium">Purpose</th>
              <th className="px-5 py-2.5 font-medium">Region</th>
              <th className="px-5 py-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.subprocessors.map((sp) => (
              <tr key={sp.name}>
                <td className="px-5 py-3 font-medium text-ink">{sp.name}</td>
                <td className="px-5 py-3 text-ink-secondary">{sp.purpose}</td>
                <td className="px-5 py-3 font-mono text-[11px] text-ink-muted">{sp.region}</td>
                <td className="px-5 py-3 text-ink-secondary">{sp.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Surface>

      <div className="grid gap-6 lg:grid-cols-12">
        <Surface className="space-y-4 lg:col-span-5">
          <h2 className="text-sm font-semibold text-ink">Log DPA / Security / DSAR request</h2>
          <form onSubmit={handleSubmitRequest} className="space-y-3">
            <Field label="Request type">
              <Select value={reqType} onChange={(e) => setReqType(e.target.value as ComplianceRequest['requestType'])}>
                <option value="dpa">Data Processing Addendum (DPA)</option>
                <option value="security_pack">Security review pack</option>
                <option value="dsar_export">DSAR data export</option>
                <option value="dsar_delete">DSAR erasure request</option>
              </Select>
            </Field>
            <Field label="Details & target timeline">
              <Textarea rows={3} value={reqNotes} onChange={(e) => setReqNotes(e.target.value)} placeholder="Legal contact, subject email (for DSAR), or jurisdiction…" />
            </Field>
            <Button type="submit" size="sm" variant="primary" loading={submittingReq}>
              Submit request
            </Button>
          </form>
        </Surface>

        <Surface className="space-y-3 lg:col-span-7">
          <h2 className="text-sm font-semibold text-ink">Request queue ({data.requests.length})</h2>
          {data.requests.length === 0 ? (
            <p className="text-xs text-ink-muted">No compliance requests recorded yet.</p>
          ) : (
            <div className="divide-y divide-line text-xs">
              {data.requests.map((r) => (
                <div key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="space-y-1 min-w-0">
                    <MetaLine items={[r.requestType.replace(/_/g, ' ').toUpperCase(), r.requesterName, formatDate(r.createdAt)]} />
                    {r.notes && <p className="text-ink-secondary">{r.notes}</p>}
                  </div>
                  <Select
                    aria-label={`Status for request ${r.id}`}
                    value={r.status}
                    onChange={(e) => updateRequestStatus(r.id, e.target.value as ComplianceRequest['status'])}
                    className="w-36 shrink-0"
                  >
                    <option value="received">Received</option>
                    <option value="in_review">In review</option>
                    <option value="fulfilled">Fulfilled</option>
                  </Select>
                </div>
              ))}
            </div>
          )}
        </Surface>
      </div>

      <Surface className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-ink">Support access history</h2>
            <p className="text-xs text-ink-muted">Platform support access to this organization is time-boxed and grant-based. You can record your approval or denial for each request.</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void loadSupportAccess()} loading={supportAccessLoading}>Refresh</Button>
        </div>
        {supportAccessLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : supportAccess.length === 0 ? (
          <p className="text-xs text-ink-muted">No support access requests recorded for this organization.</p>
        ) : (
          <div className="divide-y divide-line text-xs">
            {supportAccess.map((g) => (
              <div key={g.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="space-y-1 min-w-0">
                  <p className="text-sm font-medium text-ink">{g.purpose}</p>
                  <MetaLine items={[`ticket: ${g.ticketRef}`, g.scope?.mode === 'write' ? 'write scope' : 'read scope', g.emergency ? 'break-glass' : 'standard', g.status, g.customerDecision ? `your decision: ${g.customerDecision}` : 'no decision recorded', `requested ${formatDate(g.requestedAt)}`, g.expiresAt ? `expires ${formatDate(g.expiresAt)}` : 'no expiry']} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" loading={supportAccessBusy === `approved:${g.id}`} disabled={g.status !== 'pending' && g.status !== 'active'} onClick={() => void decideSupportAccess(g.id, 'approved')}>Approve</Button>
                  <Button size="sm" variant="secondary" loading={supportAccessBusy === `denied:${g.id}`} disabled={g.status !== 'pending' && g.status !== 'active'} onClick={() => void decideSupportAccess(g.id, 'denied')}>Deny</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Surface>

      <Surface className="space-y-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-ink">Abuse reports</h2>
          <p className="text-xs text-ink-muted">Report suspected abuse, harassment or policy violations. Platform operations triage reports; resolving a person report can add an organization-level suppression rule.</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Target type">
            <Select value={abuseForm.targetType} onChange={(e) => setAbuseForm((f) => ({ ...f, targetType: e.target.value }))}>
              <option value="person">Person</option>
              <option value="organization">Organization</option>
              <option value="message">Message</option>
              <option value="agent">Agent</option>
              <option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Target reference">
            <Input value={abuseForm.targetRef} onChange={(e) => setAbuseForm((f) => ({ ...f, targetRef: e.target.value }))} placeholder="Person ID or description" />
          </Field>
          <Field label="Category">
            <Input value={abuseForm.category} onChange={(e) => setAbuseForm((f) => ({ ...f, category: e.target.value }))} placeholder="harassment" />
          </Field>
          <Field label="Severity">
            <Select value={abuseForm.severity} onChange={(e) => setAbuseForm((f) => ({ ...f, severity: e.target.value }))}>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </Select>
          </Field>
          <Field label="Summary">
            <Input value={abuseForm.summary} onChange={(e) => setAbuseForm((f) => ({ ...f, summary: e.target.value }))} placeholder="What happened?" />
          </Field>
          <Button size="sm" variant="primary" loading={abuseBusy} onClick={() => void submitAbuseReport()}>Submit report</Button>
        </div>
        {abuseReports.length === 0 ? (
          <p className="text-xs text-ink-muted">No abuse reports recorded for this organization.</p>
        ) : (
          <div className="divide-y divide-line text-xs">
            {abuseReports.map((report) => (
              <div key={report.id} className="space-y-1 py-3">
                <MetaLine items={[report.category, report.severity, report.status, formatDate(report.createdAt)]} />
                <p className="text-ink">{report.targetType}: {report.targetRef}</p>
                <p className="text-ink-secondary">{report.summary}</p>
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}

// ============================================================================
// 2. DEVELOPERS TAB (API KEYS & WEBHOOKS)
// ============================================================================

interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  revoked: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

interface WebhookEndpointRow {
  id: string;
  url: string;
  description: string;
  events: string[];
  secretPrefix: string;
  active: boolean;
  createdAt: string;
}

interface WebhookDeliveryRow {
  id: string;
  endpointId: string;
  eventType: string;
  statusCode: number;
  success: boolean;
  latencyMs: number;
  responsePreview: string;
  payloadSummary: string;
  createdAt: string;
}

interface InboundWebhookRow {
  id: string;
  providerKey: string;
  eventType: string;
  signatureVerified: boolean;
  status: string;
  payloadSummary: string;
  createdAt: string;
}

const API_SCOPES = ['read:intents', 'read:introductions', 'read:relationships', 'read:opportunities', 'read:analytics'];
const WEBHOOK_EVENTS = ['introduction.proposal_created', 'introduction.revealed', 'introduction.declined', 'consent.approved', 'consent.revoked', 'billing.payment_settled', 'billing.payment_failed', 'billing.seats_purchased'];

export function DevelopersTab() {
  const { pushToast } = useToast();
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [endpoints, setEndpoints] = useState<WebhookEndpointRow[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryRow[]>([]);
  const [inbound, setInbound] = useState<InboundWebhookRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [keyName, setKeyName] = useState('');
  const [keyScopes, setKeyScopes] = useState<string[]>(['read:intents', 'read:introductions']);
  const [keyDays, setKeyDays] = useState(180);
  const [creatingKey, setCreatingKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  const [whUrl, setWhUrl] = useState('');
  const [whDesc, setWhDesc] = useState('');
  const [whEvents, setWhEvents] = useState<string[]>(['introduction.revealed']);
  const [creatingWh, setCreatingWh] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [busyWh, setBusyWh] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<{
        apiKeys: ApiKeyRow[];
        webhookEndpoints: WebhookEndpointRow[];
        deliveries: WebhookDeliveryRow[];
        inboundEvents: InboundWebhookRow[];
      }>('/api/v1/org/developers');
      setKeys(res.apiKeys);
      setEndpoints(res.webhookEndpoints);
      setDeliveries(res.deliveries);
      setInbound(res.inboundEvents);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load developer console.', 'danger');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleItem = (list: string[], value: string) =>
    list.includes(value) ? list.filter((x) => x !== value) : [...list, value];

  const handleCreateKey = async (e: FormEvent) => {
    e.preventDefault();
    if (keyScopes.length === 0) return pushToast('Select at least one scope.', 'danger');
    setCreatingKey(true);
    try {
      const res = await apiJson<{ rawKey: string }>('/api/v1/org/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: keyName, scopes: keyScopes, expiresInDays: keyDays }),
      });
      setRevealedKey(res.rawKey);
      setKeyName('');
      pushToast('API key issued. Copy it now—it will not be shown again.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create API key.', 'danger');
    } finally {
      setCreatingKey(false);
    }
  };

  const revokeKey = async (id: string) => {
    try {
      await apiJson(`/api/v1/org/api-keys/${id}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to revoke API key.', 'danger');
      return;
    }
    pushToast('API key revoked.', 'info');
    await load();
  };

  const handleCreateWebhook = async (e: FormEvent) => {
    e.preventDefault();
    if (whEvents.length === 0) return pushToast('Select at least one event.', 'danger');
    setCreatingWh(true);
    try {
      const res = await apiJson<{ signingSecret: string }>('/api/v1/org/webhooks', {
        method: 'POST',
        body: JSON.stringify({ url: whUrl, description: whDesc, events: whEvents }),
      });
      setRevealedSecret(res.signingSecret);
      setWhUrl('');
      setWhDesc('');
      pushToast('Webhook endpoint created. Copy its signing secret now.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create webhook.', 'danger');
    } finally {
      setCreatingWh(false);
    }
  };

  const toggleWebhook = async (ep: WebhookEndpointRow) => {
    try {
      await apiJson(`/api/v1/org/webhooks/${ep.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !ep.active }),
      });
      pushToast(ep.active ? 'Webhook endpoint paused.' : 'Webhook endpoint enabled.', 'info');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update webhook endpoint.', 'danger');
    }
  };

  const testWebhook = async (id: string) => {
    setBusyWh(id);
    try {
      const res = await apiJson<{ delivery: WebhookDeliveryRow }>(`/api/v1/org/webhooks/${id}/test`, { method: 'POST' });
      pushToast('Test ping delivered.', res.delivery.success ? 'ok' : 'danger');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Test ping failed.', 'danger');
    } finally {
      setBusyWh(null);
    }
  };

  const rotateWebhook = async (id: string) => {
    try {
      const res = await apiJson<{ signingSecret: string }>(`/api/v1/org/webhooks/${id}/rotate-secret`, { method: 'POST' });
      setRevealedSecret(res.signingSecret);
      pushToast('Signing secret rotated.', 'ok');
      await load();
    } catch {
      pushToast('Unable to rotate secret.', 'danger');
    }
  };

  const deleteWebhook = async (id: string) => {
    try {
      await apiJson(`/api/v1/org/webhooks/${id}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete webhook.', 'danger');
      return;
    }
    pushToast('Webhook endpoint deleted.', 'info');
    await load();
  };

  if (loading) return <Skeleton className="h-80 w-full" />;

  return (
    <div className="space-y-6">
      <Surface className="space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-warm" />
          <h2 className="text-sm font-semibold text-ink">Read-only API keys</h2>
        </div>
        <p className="text-xs text-ink-muted">
          Authenticate read-only <code className="font-mono text-ink">GET</code> requests with header{' '}
          <code className="font-mono text-ink">X-API-Key</code>. Keys execute with member-level read
          scope and are stored solely as SHA-256 hashes.
        </p>

        {revealedKey && (
          <Alert tone="ok" title="Copy your new API key now">
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-line bg-surface px-3 py-2">
              <code className="break-all font-mono text-[11px] text-ink">{revealedKey}</code>
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  const ok = await copyText(revealedKey);
                  pushToast(ok ? 'API key copied.' : 'Clipboard access is unavailable. Select and copy the key manually.', ok ? 'ok' : 'danger');
                }}
              >
                <Copy className="h-3.5 w-3.5" /> Copy
              </Button>
            </div>
          </Alert>
        )}

        <form onSubmit={handleCreateKey} className="space-y-3 border-y border-line py-4">
          <div className="grid gap-3 sm:grid-cols-12 sm:items-end">
            <Field label="Key label" required className="sm:col-span-6">
              <Input required value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder="BI Warehouse Sync" />
            </Field>
            <Field label="Expires in (days)" className="sm:col-span-3">
              <Input type="number" min={7} max={730} value={keyDays} onChange={(e) => setKeyDays(Number(e.target.value))} />
            </Field>
            <div className="sm:col-span-3">
              <Button type="submit" size="sm" variant="primary" className="w-full" loading={creatingKey}>
                <Plus className="h-3.5 w-3.5" /> Issue key
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 text-xs">
            {API_SCOPES.map((sc) => (
              <label key={sc} className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={keyScopes.includes(sc)}
                  onChange={() => setKeyScopes((prev) => toggleItem(prev, sc))}
                />
                <span className="font-mono text-[11px]">{sc}</span>
              </label>
            ))}
          </div>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] text-left text-xs">
            <thead className="border-b border-line text-ink-muted">
              <tr>
                <th className="py-2 pr-4 font-medium">Name</th>
                <th className="py-2 pr-4 font-medium">Prefix</th>
                <th className="py-2 pr-4 font-medium">Scopes</th>
                <th className="py-2 pr-4 font-medium">Last used</th>
                <th className="py-2 pr-4 font-medium">Status</th>
                <th className="py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {keys.length === 0 ? (
                <tr><td colSpan={6} className="py-4 text-ink-muted">No API keys issued yet.</td></tr>
              ) : (
                keys.map((k) => (
                  <tr key={k.id}>
                    <td className="py-2.5 pr-4 font-medium text-ink">{k.name}</td>
                    <td className="py-2.5 pr-4 font-mono text-[11px] text-ink-muted">{k.keyPrefix}…</td>
                    <td className="py-2.5 pr-4 font-mono text-[10px] text-ink-secondary">{(k.scopes || []).join(', ')}</td>
                    <td className="py-2.5 pr-4 text-ink-muted">{k.lastUsedAt ? formatDateTime(k.lastUsedAt) : 'Never'}</td>
                    <td className="py-2.5 pr-4"><StatusLine tone={k.revoked ? 'neutral' : 'ok'} label={k.revoked ? 'Revoked' : 'Active'} /></td>
                    <td className="py-2.5 text-right">
                      {!k.revoked && <Button size="sm" variant="ghost" onClick={() => revokeKey(k.id)}>Revoke</Button>}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Surface>

      <Surface className="space-y-4">
        <div className="flex items-center gap-2">
          <Webhook className="h-4 w-4 text-warm" />
          <h2 className="text-sm font-semibold text-ink">Outbound webhooks</h2>
        </div>
        <p className="text-xs text-ink-muted">
          Only public <code className="font-mono text-ink">HTTPS</code> URLs are accepted. Every payload includes an{' '}
          <code className="font-mono text-ink">X-Tessera-Signature</code> HMAC-SHA256 digest.
        </p>

        {revealedSecret && (
          <Alert tone="ok" title="Copy webhook signing secret now">
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-line bg-surface px-3 py-2">
              <code className="break-all font-mono text-[11px] text-ink">{revealedSecret}</code>
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  const ok = await copyText(revealedSecret);
                  pushToast(ok ? 'Signing secret copied.' : 'Clipboard access is unavailable. Select and copy the secret manually.', ok ? 'ok' : 'danger');
                }}
              >
                <Copy className="h-3.5 w-3.5" /> Copy
              </Button>
            </div>
          </Alert>
        )}

        <form onSubmit={handleCreateWebhook} className="space-y-3 border-y border-line py-4">
          <div className="grid gap-3 sm:grid-cols-12 sm:items-end">
            <Field label="HTTPS endpoint URL" required className="sm:col-span-6">
              <Input required type="url" value={whUrl} onChange={(e) => setWhUrl(e.target.value)} placeholder="https://hooks.organization.com/tessera" />
            </Field>
            <Field label="Description" className="sm:col-span-4">
              <Input value={whDesc} onChange={(e) => setWhDesc(e.target.value)} placeholder="CRM bridge" />
            </Field>
            <div className="sm:col-span-2">
              <Button type="submit" size="sm" variant="primary" className="w-full" loading={creatingWh}>
                Add
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 text-xs">
            {WEBHOOK_EVENTS.map((ev) => (
              <label key={ev} className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={whEvents.includes(ev)}
                  onChange={() => setWhEvents((prev) => toggleItem(prev, ev))}
                />
                <span className="font-mono text-[11px]">{ev}</span>
              </label>
            ))}
          </div>
        </form>

        {endpoints.length === 0 ? (
          <p className="text-xs text-ink-muted">No outbound webhook endpoints configured.</p>
        ) : (
          <div className="divide-y divide-line">
            {endpoints.map((ep) => (
              <div key={ep.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                <div className="space-y-1 min-w-0">
                  <p className="truncate font-mono font-medium text-ink">{ep.url}</p>
                  <MetaLine items={[ep.description || 'No description', `${ep.secretPrefix}…`, `${ep.events.length} event(s)`]} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Switch checked={ep.active} onChange={() => toggleWebhook(ep)} label={`Toggle ${ep.url}`} />
                  <Button size="sm" variant="secondary" loading={busyWh === ep.id} onClick={() => testWebhook(ep.id)}>
                    <Send className="h-3 w-3" /> Test ping
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => rotateWebhook(ep.id)}>
                    <RefreshCw className="h-3 w-3" /> Rotate
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => deleteWebhook(ep.id)} aria-label="Delete endpoint">
                    <Trash2 className="h-3.5 w-3.5 text-ink-muted" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Surface>

      <div className="grid gap-6 lg:grid-cols-2">
        <Surface className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Outbound deliveries ({deliveries.length})</h3>
          {deliveries.length === 0 ? (
            <p className="text-xs text-ink-muted">No deliveries logged yet.</p>
          ) : (
            <div className="max-h-64 divide-y divide-line overflow-y-auto text-xs">
              {deliveries.map((d) => (
                <div key={d.id} className="space-y-0.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-ink">{d.eventType}</span>
                    <StatusLine tone={d.success ? 'ok' : 'danger'} label={`HTTP ${d.statusCode} · ${d.latencyMs}ms`} />
                  </div>
                  <p className="truncate text-[11px] text-ink-muted">{d.responsePreview}</p>
                </div>
              ))}
            </div>
          )}
        </Surface>

        <Surface className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Inbound webhook events ({inbound.length})</h3>
          {inbound.length === 0 ? (
            <p className="text-xs text-ink-muted">No inbound webhook events recorded yet.</p>
          ) : (
            <div className="max-h-64 divide-y divide-line overflow-y-auto text-xs">
              {inbound.map((ev) => (
                <div key={ev.id} className="space-y-0.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-ink">{ev.providerKey} · {ev.eventType}</span>
                    <StatusLine tone={ev.signatureVerified ? 'ok' : 'danger'} label={ev.status} />
                  </div>
                  <p className="text-[11px] text-ink-muted">{ev.payloadSummary}</p>
                </div>
              ))}
            </div>
          )}
        </Surface>
      </div>
    </div>
  );
}

// ============================================================================
// 3. SECURITY, SSO & SCIM 2.0 TAB
// ============================================================================

interface SsoPayload {
  config: {
    providerType: 'none' | 'saml' | 'oidc';
    enabled: boolean;
    enforceForDomain: boolean;
    allowAdminBypass: boolean;
    jitProvisioning: boolean;
    defaultRole: 'member' | 'relationship_manager' | 'org_admin';
    idpEntityId: string;
    idpSsoUrl: string;
    idpCertificate: string;
    oidcIssuerUrl: string;
    oidcClientId: string;
    domainVerifyToken: string;
  };
  domain: string;
  domainVerified: boolean;
  oidcSecretConfigured: boolean;
  spMetadata: { entityId: string; acsUrl: string; scimBaseUrl: string };
}

interface ScimPayload {
  tokens: Array<{ id: string; label: string; tokenPrefix: string; revoked: boolean; lastUsedAt: string | null; createdAt: string }>;
  logs: Array<{ id: string; method: string; resourcePath: string; statusCode: number; summary: string; createdAt: string }>;
  baseUrl: string;
}

export function SecuritySsoTab({
  securityEvents,
  onReload,
  planKey = 'professional',
}: {
  securityEvents: Array<{ id: string; severity: string; eventType: string; summary: string; resolved: boolean; createdAt: string }>;
  onReload: () => Promise<void>;
  planKey?: string;
}) {
  const { pushToast } = useToast();
  const scimIncluded = planKey === 'enterprise';
  const [sso, setSso] = useState<SsoPayload | null>(null);
  const [scim, setScim] = useState<ScimPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifyingDomain, setVerifyingDomain] = useState(false);
  const [domainInput, setDomainInput] = useState('');

  const [scimLabel, setScimLabel] = useState('');
  const [issuingScim, setIssuingScim] = useState(false);
  const [revealedScim, setRevealedScim] = useState<string | null>(null);

  const [caseSubject, setCaseSubject] = useState('');
  const [caseDesc, setCaseDesc] = useState('');
  const [caseCategory, setCaseCategory] = useState('enterprise_admin');
  const [casePriority, setCasePriority] = useState('normal');
  const [savingCase, setSavingCase] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [sRes, scRes] = await Promise.all([
        apiJson<SsoPayload>('/api/v1/org/sso'),
        // SCIM endpoints are Enterprise-gated; skip the call on lower plans
        // instead of triggering a 403 request on every Security tab visit.
        scimIncluded ? apiJson<ScimPayload>('/api/v1/org/scim') : Promise.resolve(null),
      ]);
      setSso(sRes);
      setScim(scRes);
      setDomainInput(sRes.domain || '');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load SSO settings.', 'danger');
    } finally {
      setLoading(false);
    }
  }, [pushToast, scimIncluded]);

  useEffect(() => {
    void load();
  }, [load]);

  const patchCfg = <K extends keyof SsoPayload['config']>(key: K, val: SsoPayload['config'][K]) => {
    setSso((prev) => (prev ? { ...prev, config: { ...prev.config, [key]: val } } : prev));
  };

  const handleSaveSso = async (e: FormEvent) => {
    e.preventDefault();
    if (!sso) return;
    setSaving(true);
    try {
      await apiJson('/api/v1/org/sso', {
        method: 'PATCH',
        body: JSON.stringify({ ...sso.config, domain: domainInput }),
      });
      pushToast('SSO & domain settings saved.', 'ok');
      await load();
      await onReload();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save SSO config.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyDomain = async () => {
    setVerifyingDomain(true);
    try {
      const res = await apiJson<{ domainVerified: boolean; message: string }>('/api/v1/org/domain/verify', { method: 'POST' });
      pushToast(res.message, res.domainVerified ? 'ok' : 'info');
      await load();
      await onReload();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Verification failed.', 'danger');
    } finally {
      setVerifyingDomain(false);
    }
  };

  const handleIssueScim = async (e: FormEvent) => {
    e.preventDefault();
    if (!scim) {
      pushToast('SCIM provisioning requires the Enterprise plan.', 'info');
      return;
    }
    setIssuingScim(true);
    try {
      const res = await apiJson<{ rawToken: string }>('/api/v1/org/scim/tokens', {
        method: 'POST',
        body: JSON.stringify({ label: scimLabel || 'Directory Sync Token' }),
      });
      setRevealedScim(res.rawToken);
      setScimLabel('');
      pushToast('SCIM 2.0 bearer token issued. Copy it now.', 'ok');
      await load();
    } catch {
      pushToast('Unable to issue SCIM token.', 'danger');
    } finally {
      setIssuingScim(false);
    }
  };

  const revokeScim = async (id: string) => {
    try {
      await apiJson(`/api/v1/org/scim/tokens/${id}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to revoke SCIM token.', 'danger');
      return;
    }
    pushToast('SCIM token revoked.', 'info');
    await load();
  };

  const handleCreateCase = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCase(true);
    try {
      await apiJson('/api/v1/org/support', {
        method: 'POST',
        body: JSON.stringify({ subject: caseSubject, description: caseDesc, category: caseCategory, priority: casePriority }),
      });
      setCaseSubject('');
      setCaseDesc('');
      pushToast('Support case opened.', 'ok');
      await onReload();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to submit support case.', 'danger');
    } finally {
      setSavingCase(false);
    }
  };

  if (loading || !sso) return <Skeleton className="h-80 w-full" />;

  return (
    <div className="space-y-6">
      <Surface className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-warm" />
            <h2 className="text-sm font-semibold text-ink">Primary domain & DNS TXT verification</h2>
          </div>
          <StatusLine tone={sso.domainVerified ? 'ok' : 'warn'} label={sso.domainVerified ? 'Domain verified' : 'Pending verification'} />
        </div>
        <div className="grid gap-3 sm:grid-cols-12 sm:items-end">
          <Field label="Primary domain" className="sm:col-span-5">
            <Input value={domainInput} onChange={(e) => setDomainInput(e.target.value)} placeholder="organization.com" />
          </Field>
          <Field label="DNS TXT record value" className="sm:col-span-5">
            <Input readOnly value={sso.config.domainVerifyToken} className="font-mono text-xs" />
          </Field>
          <div className="sm:col-span-2">
            <Button size="sm" variant="secondary" className="w-full" loading={verifyingDomain} onClick={handleVerifyDomain}>
              Check DNS
            </Button>
          </div>
        </div>
      </Surface>

      <Surface className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-warm" />
            <h2 className="text-sm font-semibold text-ink">SAML 2.0 / OIDC federation</h2>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => apiDownload('/api/v1/org/sso/metadata.xml', 'tessera-sp-metadata.xml').catch(() => pushToast('Download failed.', 'danger'))}
          >
            <Download className="h-3.5 w-3.5" /> Download SP Metadata XML
          </Button>
        </div>

        <div className="grid gap-3 rounded-[4px] border border-line bg-surface-muted/40 p-3.5 text-xs md:grid-cols-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.08em] text-ink-muted">SP Entity ID</p>
            <p className="truncate font-mono text-[11px] text-ink">{sso.spMetadata.entityId}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-[0.08em] text-ink-muted">ACS URL</p>
            <p className="truncate font-mono text-[11px] text-ink">{sso.spMetadata.acsUrl}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-[0.08em] text-ink-muted">SCIM 2.0 Base URL</p>
            <p className="truncate font-mono text-[11px] text-ink">{sso.spMetadata.scimBaseUrl}</p>
          </div>
        </div>

        <form onSubmit={handleSaveSso} className="space-y-4">
          <SegmentedControl
            items={[
              { value: 'none', label: 'Disabled' },
              { value: 'saml', label: 'SAML 2.0' },
              { value: 'oidc', label: 'OpenID Connect' },
            ]}
            value={sso.config.providerType}
            onChange={(v) => patchCfg('providerType', v as 'none' | 'saml' | 'oidc')}
          />

          {sso.config.providerType === 'saml' && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="IdP Entity ID">
                  <Input value={sso.config.idpEntityId} onChange={(e) => patchCfg('idpEntityId', e.target.value)} placeholder="https://idp.example.com/entity" />
                </Field>
                <Field label="IdP SSO URL (HTTPS)">
                  <Input value={sso.config.idpSsoUrl} onChange={(e) => patchCfg('idpSsoUrl', e.target.value)} placeholder="https://idp.example.com/sso/saml" />
                </Field>
              </div>
              <Field label="IdP X.509 certificate (PEM)">
                <Textarea rows={3} value={sso.config.idpCertificate} onChange={(e) => patchCfg('idpCertificate', e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" className="font-mono text-[11px]" />
              </Field>
            </div>
          )}

          {sso.config.providerType === 'oidc' && (
            <div className="space-y-3">
              <Alert tone={sso.oidcSecretConfigured ? 'ok' : 'warn'}>
                {sso.oidcSecretConfigured
                  ? 'The OIDC client secret is present in server environment secrets.'
                  : 'OIDC client secrets are never entered in the browser. Set the client secret in server environment secrets to activate live handshakes.'}
              </Alert>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="OIDC Issuer URL (HTTPS)">
                  <Input value={sso.config.oidcIssuerUrl} onChange={(e) => patchCfg('oidcIssuerUrl', e.target.value)} placeholder="https://login.microsoftonline.com/.../v2.0" />
                </Field>
                <Field label="OIDC Client ID">
                  <Input value={sso.config.oidcClientId} onChange={(e) => patchCfg('oidcClientId', e.target.value)} />
                </Field>
              </div>
            </div>
          )}

          <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2 text-xs">
            {(
              [
                ['enabled', 'Enable SSO policy'],
                ['enforceForDomain', 'Enforce SSO for verified domain'],
                ['allowAdminBypass', 'Allow emergency org-admin bypass'],
                ['jitProvisioning', 'Just-in-time (JIT) user provisioning'],
              ] as Array<['enabled' | 'enforceForDomain' | 'allowAdminBypass' | 'jitProvisioning', string]>
            ).map(([k, label]) => (
              <div key={k} className="flex items-center justify-between gap-3 rounded-[4px] border border-line px-3 py-2">
                <span className="text-ink-secondary">{label}</span>
                <Switch checked={sso.config[k]} onChange={(v) => patchCfg(k, v)} label={label} />
              </div>
            ))}
          </div>

          <Button type="submit" size="sm" variant="primary" loading={saving}>
            Save SSO configuration
          </Button>
        </form>
      </Surface>

      {scimIncluded && scim ? (
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">SCIM 2.0 directory provisioning</h2>
          <p className="text-xs text-ink-muted">
            Point Okta or Microsoft Entra ID at <code className="font-mono text-ink">{scim.baseUrl}/Users</code> using a copy-once bearer token below.
          </p>

          {revealedScim && (
            <Alert tone="ok" title="Copy your SCIM bearer token now">
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-line bg-surface px-3 py-2">
                <code className="break-all font-mono text-[11px] text-ink">{revealedScim}</code>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    const ok = await copyText(revealedScim);
                    pushToast(ok ? 'SCIM token copied.' : 'Clipboard access is unavailable. Select and copy the token manually.', ok ? 'ok' : 'danger');
                  }}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy
                </Button>
              </div>
            </Alert>
          )}

          <form onSubmit={handleIssueScim} className="flex flex-wrap gap-2">
            <Input aria-label="SCIM token label" value={scimLabel} onChange={(e) => setScimLabel(e.target.value)} placeholder="Token label (e.g., Okta Prod)" className="max-w-xs" />
            <Button type="submit" size="sm" variant="primary" loading={issuingScim}>Issue SCIM token</Button>
          </form>

          {scim.tokens.length > 0 && (
            <div className="divide-y divide-line border-t border-line text-xs">
              {scim.tokens.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <span className="font-medium text-ink">{t.label}</span>{' '}
                    <span className="font-mono text-[11px] text-ink-muted">{t.tokenPrefix}…</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusLine tone={t.revoked ? 'neutral' : 'ok'} label={t.revoked ? 'Revoked' : 'Active'} />
                    {!t.revoked && <Button size="sm" variant="ghost" onClick={() => revokeScim(t.id)}>Revoke</Button>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {scim.logs.length > 0 && (
            <div className="space-y-1.5 border-t border-line pt-3">
              <p className="text-xs font-semibold text-ink">Recent SCIM sync logs</p>
              <div className="max-h-44 divide-y divide-line overflow-y-auto text-[11px]">
                {scim.logs.map((l) => (
                  <div key={l.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="font-mono text-ink-secondary">{l.method} {l.resourcePath} · {l.summary}</span>
                    <span className="font-mono text-ink-muted">{l.statusCode} · {formatDateTime(l.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Surface>
      ) : (
        <Surface className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">SCIM 2.0 directory provisioning</h2>
          <Alert tone="info">
            SCIM 2.0 directory provisioning is included in the Enterprise plan (custom quote only). Contact sales from the Billing tab checkout for a custom quote to issue SCIM bearer tokens and sync users from Okta or Microsoft Entra ID.
          </Alert>
        </Surface>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Surface className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Security events ({securityEvents.length})</h2>
          {securityEvents.length === 0 ? (
            <p className="text-xs text-ink-muted">No security anomalies recorded.</p>
          ) : (
            <ul className="divide-y divide-line text-xs">
              {securityEvents.map((se) => (
                <li key={se.id} className="space-y-0.5 py-2.5">
                  <MetaLine items={[se.severity.toUpperCase(), se.eventType, formatDateTime(se.createdAt)]} />
                  <p className="text-ink-secondary">{se.summary}</p>
                </li>
              ))}
            </ul>
          )}
        </Surface>

        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Open governance support case</h2>
          <form onSubmit={handleCreateCase} className="space-y-3">
            <Field label="Subject" required>
              <Input required value={caseSubject} onChange={(e) => setCaseSubject(e.target.value)} placeholder="Request SAML SSO activation" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Category"><Select value={caseCategory} onChange={(e) => setCaseCategory(e.target.value)}><option value="enterprise_admin">Enterprise administration</option><option value="account_access">Account access</option><option value="billing">Billing</option><option value="agent_operation">Agent operation</option><option value="discovery">Discovery</option><option value="introductions">Introductions</option><option value="consent_privacy">Consent & privacy</option><option value="integrations">Integrations</option><option value="security">Security concern</option><option value="data_export_deletion">Data export & deletion</option></Select></Field>
              <Field label="Priority"><Select value={casePriority} onChange={(e) => setCasePriority(e.target.value)}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent / security</option></Select></Field>
            </div>
            <Field label="Description" required>
              <Textarea required rows={3} value={caseDesc} onChange={(e) => setCaseDesc(e.target.value)} />
            </Field>
            <Button type="submit" size="sm" variant="primary" loading={savingCase}>Submit case</Button>
          </form>
        </Surface>
      </div>
    </div>
  );
}

// ============================================================================
// 4. PAYSTACK BILLING & INVOICES TAB
// ============================================================================

interface BillingData {
  paystackConfigured: boolean;
  paystackMode: string;
  isSandbox: boolean;
  subscription: {
    id: string;
    planKey: string;
    planName: string;
    billingCycle: string;
    seatLimit: number;
    seatsUsed: number;
    monthlyPriceUsd: number;
    extraSeats: number;
    addons: string[];
    currency: string;
    status: string;
    cancelAtPeriodEnd: boolean;
    cancelledReason: string | null;
    renewsAt: string;
    trialStartAt?: string | null;
    trialEndsAt?: string | null;
  } | null;
  billingProfile: {
    legalName: string;
    billingEmail: string;
    addressLine: string;
    city: string;
    country: string;
    taxId: string;
    preferredCurrency: CurrencyCode;
    lastCardBrand: string | null;
    lastCardLast4: string | null;
  } | null;
  usage?: Array<{
    id: string;
    metricKey: string;
    label: string;
    unit: string;
    description?: string;
    quantity: number;
    limitValue: number;
    periodLabel: string;
    overLimit?: boolean;
  }>;
  transactions: Array<{
    id: string;
    reference: string;
    planKey: string;
    billingCycle: string;
    currency: string;
    amountMinor: number;
    channel: string;
    status: string;
    mode: string;
    createdAt: string;
  }>;
  invoices: Array<{
    id: string;
    invoiceNumber: string;
    amountUsd: number;
    currency: string;
    amountMinor: number;
    planName: string;
    billingCycle: string;
    paystackReference: string | null;
    status: string;
    periodLabel: string;
    issuedAt: string;
  }>;
}

interface InvoiceDetail {
  invoice: BillingData['invoices'][number];
  organization: { name: string; domain: string | null } | null;
  billingProfile: BillingData['billingProfile'];
}

function formatTrialCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0 || d > 0) parts.push(`${h}h`);
  parts.push(`${m}m`);
  return parts.join(' ');
}

export function BillingEnterpriseTab({ onReload }: { onReload: () => Promise<void> }) {
  const { pushToast } = useToast();
  const [data, setData] = useState<BillingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileOpen, setProfileOpen] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [busySub, setBusySub] = useState(false);
  const [receipt, setReceipt] = useState<InvoiceDetail | null>(null);
  const [seatBuyOpen, setSeatBuyOpen] = useState(false);
  const [seatCount, setSeatCount] = useState(1);
  const [buyingSeats, setBuyingSeats] = useState(false);

  const [legalName, setLegalName] = useState('');
  const [billingEmail, setBillingEmail] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('Nigeria');
  const [taxId, setTaxId] = useState('');
  const [prefCurrency, setPrefCurrency] = useState<CurrencyCode>('USD');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<BillingData>('/api/v1/billing/overview');
      setData(res);
      if (res.billingProfile) {
        setLegalName(res.billingProfile.legalName || '');
        setBillingEmail(res.billingProfile.billingEmail || '');
        setAddressLine(res.billingProfile.addressLine || '');
        setCity(res.billingProfile.city || '');
        setCountry(res.billingProfile.country || 'Nigeria');
        setTaxId(res.billingProfile.taxId || '');
        setPrefCurrency(res.billingProfile.preferredCurrency || 'USD');
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load billing overview.', 'danger');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  const trialSub = data?.subscription;
  const trialEndAt = trialSub?.trialEndsAt ? new Date(trialSub.trialEndsAt).getTime() : null;
  const trialCountdown =
    trialSub?.status === 'trialing' && trialEndAt && trialEndAt > Date.now()
      ? formatTrialCountdown(trialEndAt - Date.now())
      : null;

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await apiJson('/api/v1/billing/profile', {
        method: 'PUT',
        body: JSON.stringify({ legalName, billingEmail, addressLine, city, country, taxId, preferredCurrency: prefCurrency }),
      });
      pushToast('Billing entity profile saved.', 'ok');
      setProfileOpen(false);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save billing profile.', 'danger');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCancel = async (e: FormEvent) => {
    e.preventDefault();
    setBusySub(true);
    try {
      await apiJson('/api/v1/billing/subscription/cancel', {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason || 'Scheduled by workspace administrator' }),
      });
      pushToast('Cancellation scheduled for end of current billing period.', 'info');
      setCancelOpen(false);
      setCancelReason('');
      await load();
      await onReload();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to schedule cancellation.', 'danger');
    } finally {
      setBusySub(false);
    }
  };

  const handleResume = async () => {
    setBusySub(true);
    try {
      await apiJson('/api/v1/billing/subscription/resume', { method: 'POST' });
      pushToast('Automatic renewal resumed.', 'ok');
      await load();
      await onReload();
    } catch {
      pushToast('Unable to resume subscription.', 'danger');
    } finally {
      setBusySub(false);
    }
  };

  const handleBuySeats = async (e: FormEvent) => {
    e.preventDefault();
    setBuyingSeats(true);
    try {
      const res = await apiJson<{ authorizationUrl?: string; seats?: number; proratedUsd?: number; settlementCurrency?: string }>(
        '/api/v1/billing/seats/purchase',
        { method: 'POST', body: JSON.stringify({ seats: seatCount }) },
      );
      if (res.authorizationUrl) {
        window.location.assign(res.authorizationUrl);
        return;
      }
      pushToast('Seat purchase initialized.', 'ok');
      setSeatBuyOpen(false);
      await onReload();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to start seat purchase.', 'danger');
    } finally {
      setBuyingSeats(false);
    }
  };

  const openReceipt = async (id: string) => {
    try {
      const res = await apiJson<InvoiceDetail>(`/api/v1/billing/invoices/${id}`);
      setReceipt(res);
    } catch {
      pushToast('Unable to load invoice receipt.', 'danger');
    }
  };

  if (loading || !data) return <Skeleton className="h-80 w-full" />;

  const sub = data.subscription;
  const bp = data.billingProfile;

  return (
    <div className="space-y-6">
      {trialCountdown ? (
        <Alert tone="info" title="Free trial active">
          Your two-day trial ends in <span className="font-mono">{trialCountdown}</span>.
          Upgrade before it ends to keep access to your workspace.
        </Alert>
      ) : null}
      <Surface className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <MetaLine
              items={[
                'Paystack billing',
                data.isSandbox ? 'Sandbox mode (no real charges)' : data.paystackConfigured ? `Live (${data.paystackMode})` : 'Server key required',
                sub?.billingCycle,
              ]}
            />
            <h2 className="font-display text-2xl font-normal text-ink">
              {sub ? `${sub.planName} Plan` : 'No active subscription'}
            </h2>
            {sub && (
              <p className="text-xs text-ink-secondary">
                <span className="font-mono font-semibold text-ink">{formatUsd(sub.monthlyPriceUsd)}/mo</span> ·{' '}
                {sub.seatLimit} seats ({sub.extraSeats || 0} extra) · {sub.currency} · Renews {formatDate(sub.renewsAt)}
              </p>
            )}
            {bp?.lastCardLast4 && (
              <p className="font-mono text-[11px] text-ink-muted">
                Saved authorization: {bp.lastCardBrand || 'Card'} •••• {bp.lastCardLast4}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {sub && (
              <StatusLine
                tone={sub.cancelAtPeriodEnd ? 'warn' : sub.status === 'active' ? 'ok' : 'danger'}
                label={sub.cancelAtPeriodEnd ? 'Cancels at period end' : sub.status}
              />
            )}
            <Link to="/org/checkout">
              <Button size="sm" variant="primary">
                <CreditCard className="h-3.5 w-3.5" /> Open Paystack Checkout
              </Button>
            </Link>
            {sub && sub.status === 'active' && data.paystackConfigured && !data.isSandbox && (
              <Button size="sm" variant="secondary" onClick={() => setSeatBuyOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> Buy extra seats
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setProfileOpen(true)}>
              Edit billing profile
            </Button>
            {sub && !sub.cancelAtPeriodEnd && (
              <Button size="sm" variant="ghost" onClick={() => setCancelOpen(true)}>
                Cancel renewal
              </Button>
            )}
            {sub && sub.cancelAtPeriodEnd && (
              <Button size="sm" variant="secondary" loading={busySub} onClick={handleResume}>
                Resume renewal
              </Button>
            )}
          </div>
        </div>
        {sub && (sub.addons?.length ?? 0) > 0 && (
          <div className="border-t border-line pt-3 text-xs text-ink-muted">
            Active add-ons: <span className="font-mono text-ink">{sub.addons.join(', ')}</span>
          </div>
        )}
      </Surface>

      {(data.usage?.length ?? 0) > 0 && (
        <Surface className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink">Plan usage & allowances</h3>
              <p className="text-xs text-ink-muted">Meters reset each calendar month and follow your current {sub?.planName || 'workspace'} plan.</p>
            </div>
            <span className="font-mono text-[11px] text-ink-muted">Period {data.usage![0].periodLabel}</span>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {data.usage!.map((u) => {
              const unlimited = !Number.isFinite(u.limitValue);
              const notIncluded = Number.isFinite(u.limitValue) && u.limitValue <= 0;
              const pct = usageBarPercent(u.quantity, u.limitValue);
              const over = u.overLimit ?? (Number.isFinite(u.limitValue) && (notIncluded ? u.quantity > 0 : u.quantity >= u.limitValue));
              return (
                <div key={u.metricKey} className="space-y-2 border-t border-line pt-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-ink">{u.label}</span>
                    <span className={`font-mono text-[11px] tabular-nums ${over ? 'font-semibold text-tone-danger' : 'text-ink-muted'}`}>
                      {u.quantity.toLocaleString()} / {notIncluded ? 'Not included' : formatUsageLimit(u.limitValue)}
                    </span>
                  </div>
                  {unlimited ? (
                    <p className="text-[11px] text-ink-muted">Unlimited on {sub?.planName || 'your'} plan</p>
                  ) : notIncluded ? (
                    <p className="text-[11px] text-tone-danger">Upgrade to unlock this allowance.</p>
                  ) : (
                    <>
                      <Progress value={pct} max={100} />
                      <div className="flex items-center justify-between text-[10px] text-ink-muted">
                        <span>{u.unit}</span>
                        <span>{pct}% used</span>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </Surface>
      )}

      <Surface padding="none" className="overflow-x-auto">
        <div className="border-b border-line px-5 py-3.5">
          <h3 className="text-sm font-semibold text-ink">Paystack transactions ({data.transactions.length})</h3>
        </div>
        <table className="w-full min-w-[680px] text-left text-xs">
          <thead className="border-b border-line bg-surface-muted/60 text-ink-muted">
            <tr>
              <th className="px-5 py-2.5 font-medium">Reference</th>
              <th className="px-5 py-2.5 font-medium">Plan</th>
              <th className="px-5 py-2.5 font-medium">Channel</th>
              <th className="px-5 py-2.5 font-medium">Amount</th>
              <th className="px-5 py-2.5 font-medium">Mode</th>
              <th className="px-5 py-2.5 font-medium">Status</th>
              <th className="px-5 py-2.5 font-medium text-right">Date</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.transactions.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-4 text-ink-muted">No Paystack transactions yet.</td></tr>
            ) : (
              data.transactions.map((tx) => (
                <tr key={tx.id}>
                  <td className="px-5 py-3 font-mono text-[11px] text-ink">{tx.reference}</td>
                  <td className="px-5 py-3 capitalize text-ink-secondary">{tx.planKey} ({tx.billingCycle})</td>
                  <td className="px-5 py-3 text-ink-muted">{tx.channel.replace(/_/g, ' ')}</td>
                  <td className="px-5 py-3 font-mono font-medium tabular-nums text-ink">{formatCurrencyMinor(tx.amountMinor, tx.currency)}</td>
                  <td className="px-5 py-3 font-mono text-[11px] text-ink-muted">{tx.mode}</td>
                  <td className="px-5 py-3">
                    <StatusLine tone={tx.status === 'success' ? 'ok' : tx.status === 'initialized' ? 'warn' : 'danger'} label={tx.status} />
                  </td>
                  <td className="px-5 py-3 text-right text-ink-muted">{formatDate(tx.createdAt)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Surface>

      <Surface padding="none" className="divide-y divide-line">
        <div className="px-5 py-3.5">
          <h3 className="text-sm font-semibold text-ink">Invoices ({data.invoices.length})</h3>
        </div>
        {data.invoices.length === 0 ? (
          <p className="px-5 py-4 text-xs text-ink-muted">No invoices issued yet.</p>
        ) : (
          data.invoices.map((inv) => (
            <div key={inv.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs">
              <div>
                <p className="font-mono font-medium text-ink">{inv.invoiceNumber}</p>
                <p className="text-ink-muted">{inv.planName} · {inv.periodLabel} · {formatDate(inv.issuedAt)}</p>
              </div>
              <div className="flex items-center gap-4">
                <div className="text-right">
                  <p className="font-mono font-medium tabular-nums text-ink">
                    {inv.amountMinor > 0 ? formatCurrencyMinor(inv.amountMinor, inv.currency) : formatUsd(inv.amountUsd)}
                  </p>
                  <p className="text-ink-muted">{inv.status}</p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => openReceipt(inv.id)}>
                  <Printer className="h-3.5 w-3.5" /> Receipt
                </Button>
              </div>
            </div>
          ))
        )}
      </Surface>

      <Dialog open={profileOpen} onClose={() => setProfileOpen(false)} title="Billing entity profile">
        <form onSubmit={handleSaveProfile} className="space-y-3">
          <Field label="Legal entity name" required>
            <Input required value={legalName} onChange={(e) => setLegalName(e.target.value)} />
          </Field>
          <Field label="Billing email" required>
            <Input type="email" required value={billingEmail} onChange={(e) => setBillingEmail(e.target.value)} />
          </Field>
          <Field label="Street address">
            <Input value={addressLine} onChange={(e) => setAddressLine(e.target.value)} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="City"><Input value={city} onChange={(e) => setCity(e.target.value)} /></Field>
            <Field label="Country"><Input value={country} onChange={(e) => setCountry(e.target.value)} /></Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tax / VAT ID"><Input value={taxId} onChange={(e) => setTaxId(e.target.value)} /></Field>
            <Field label="Preferred currency">
              <Select value={prefCurrency} onChange={(e) => setPrefCurrency(e.target.value as CurrencyCode)}>
                {Object.values(CURRENCIES).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.symbol}</option>)}
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setProfileOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={savingProfile}>Save profile</Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={seatBuyOpen} onClose={() => setSeatBuyOpen(false)} title="Buy extra seats">
        <form onSubmit={handleBuySeats} className="space-y-4">
          <p className="text-xs text-ink-secondary">
            Add extra seats for the remainder of the current billing period. Prorated one-time charge; seats reset at renewal unless added at checkout.
          </p>
          <Field label="Extra seats to add (1–100)">
            <Input
              type="number"
              min={1}
              max={100}
              value={seatCount}
              onChange={(e) => setSeatCount(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" type="button" onClick={() => setSeatBuyOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={buyingSeats}>Continue to Paystack</Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={cancelOpen} onClose={() => setCancelOpen(false)} title="Schedule renewal cancellation">
        <form onSubmit={handleCancel} className="space-y-4">
          <p className="text-xs text-ink-secondary">
            Your workspace will retain access through the end of the current billing period. You can resume renewal anytime
            before then. Payments are non-refundable under Tessera's no-refund policy; cancelling does not issue a refund.
          </p>
          <Field label="Reason (optional)">
            <Textarea rows={3} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Consolidating teams, seasonal pause, etc." />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCancelOpen(false)}>Keep plan</Button>
            <Button type="submit" variant="danger" loading={busySub}>Schedule cancellation</Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={Boolean(receipt)}
        onClose={() => setReceipt(null)}
        title={receipt ? `Invoice ${receipt.invoice.invoiceNumber}` : 'Invoice receipt'}
        maxWidth="max-w-lg"
        footer={
          <div className="no-print flex gap-2">
            <Button variant="ghost" onClick={() => setReceipt(null)}>Close</Button>
            <Button variant="primary" onClick={() => window.print()}>
              <Printer className="h-3.5 w-3.5" /> Print receipt
            </Button>
          </div>
        }
      >
        {receipt && (
          <div className="print-receipt space-y-4 text-xs">
            <div className="flex items-start justify-between border-b border-line pb-3">
              <div>
                <p className="font-display text-lg text-ink">Tessera · AI Azimara</p>
                <p className="text-ink-muted">Official billing receipt</p>
              </div>
              <div className="text-right font-mono">
                <p className="font-semibold text-ink">{receipt.invoice.invoiceNumber}</p>
                <p className="text-ink-muted">{formatDate(receipt.invoice.issuedAt)}</p>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-[10px] uppercase tracking-[0.08em] text-ink-muted">Billed to</p>
                <p className="font-medium text-ink">{receipt.billingProfile?.legalName || receipt.organization?.name || 'Workspace'}</p>
                {receipt.billingProfile?.billingEmail && <p className="text-ink-muted">{receipt.billingProfile.billingEmail}</p>}
                {receipt.billingProfile?.taxId && <p className="font-mono text-[11px] text-ink-muted">Tax ID: {receipt.billingProfile.taxId}</p>}
              </div>
              <div className="sm:text-right">
                <p className="text-[10px] uppercase tracking-[0.08em] text-ink-muted">Status</p>
                <p className="inline-flex items-center gap-1 font-medium capitalize text-tone-ok">
                  <CheckCircle2 className="h-3.5 w-3.5" /> {receipt.invoice.status}
                </p>
                {receipt.invoice.paystackReference && (
                  <p className="font-mono text-[10px] text-ink-muted">Ref: {receipt.invoice.paystackReference}</p>
                )}
              </div>
            </div>
            <div className="flex items-center justify-between border-y border-line py-3">
              <div>
                <p className="font-medium text-ink">{receipt.invoice.planName} ({receipt.invoice.billingCycle})</p>
                <p className="text-ink-muted">{receipt.invoice.periodLabel}</p>
              </div>
              <p className="font-mono text-base font-semibold tabular-nums text-ink">
                {receipt.invoice.amountMinor > 0
                  ? formatCurrencyMinor(receipt.invoice.amountMinor, receipt.invoice.currency)
                  : formatUsd(receipt.invoice.amountUsd)}
              </p>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
