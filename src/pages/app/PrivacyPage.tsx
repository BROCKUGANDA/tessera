import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Download, Plus, ShieldOff, Trash2 } from 'lucide-react';
import { apiFetch, apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import type { AuditEvent, BlockRecord, ConsentRecord, IntegrationRecord } from '../../lib/types';
import { formatDateTime } from '../../lib/format';
import {
  Alert,
  Button,
  EmptyState,
  Field,
  Input,
  MetaLine,
  PageHeader,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Tabs,
  useToast,
} from '../../components/ui';

interface PrivacyOverview {
  consents: ConsentRecord[];
  blocks: BlockRecord[];
  suppressionRules: Array<{ id: string; counterpartyKey: string; ruleReason: string; active: boolean }>;
  recentAccess: AuditEvent[];
  connectedSources: IntegrationRecord[];
  sessions: Array<{
    id: string;
    deviceLabel: string;
    authMethod: string;
    revoked: boolean;
    lastSeenAt: string;
    expiresAt?: string | null;
  }>;
}


function formatCountdown(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  const rest = Math.max(0, seconds) % 60;
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`;
}

function SessionIdleCountdown({ lastSeenAt, idleSeconds }: { lastSeenAt: string; idleSeconds: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, idleSeconds);
  const deadlineMs = new Date(lastSeenAt).getTime() + seconds * 1000;
  if (!Number.isFinite(deadlineMs)) return null;
  const remaining = Math.max(0, Math.floor((deadlineMs - now) / 1000));
  return (
    <span className="ml-2 font-mono text-[10px] text-ink-muted" title="Idle session timeout">
      idle in {formatCountdown(remaining)}
    </span>
  );
}

export function PrivacyPage() {
  const { me } = useAuth();
  const { pushToast } = useToast();
  const [tab, setTab] = useState<'overview' | 'consents' | 'blocks' | 'sessions'>('overview');
  const [data, setData] = useState<PrivacyOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [blockType, setBlockType] = useState<'company' | 'person' | 'category' | 'email'>('company');
  const [blockValue, setBlockValue] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [addingBlock, setAddingBlock] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deletionBusy, setDeletionBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<PrivacyOverview>('/api/v1/privacy/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load privacy center.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRevoke = async (id: string) => {
    try {
      await apiJson(`/api/v1/privacy/consents/${id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Revoked from Privacy Center' }),
      });
      pushToast('Consent record revoked.');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to revoke consent.', 'danger');
    }
  };

  const handleAddBlock = async (e: FormEvent) => {
    e.preventDefault();
    if (blockValue.trim().length < 2) return;
    setAddingBlock(true);
    try {
      await apiJson('/api/v1/privacy/blocks', {
        method: 'POST',
        body: JSON.stringify({ targetType: blockType, targetValue: blockValue.trim(), reason: blockReason.trim() }),
      });
      setBlockValue('');
      setBlockReason('');
      pushToast('Block rule added and enforced across discovery.');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to add block.', 'danger');
    } finally {
      setAddingBlock(false);
    }
  };

  const handleDeleteBlock = async (id: string) => {
    try {
      await apiJson(`/api/v1/privacy/blocks/${id}`, { method: 'DELETE' });
      pushToast('Block rule removed.', 'info');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to remove block rule.', 'danger');
    }
  };

  const handleRequestDeletion = async () => {
    if (!window.confirm('Schedule your account for deletion? Writes stop immediately and you have a grace period to cancel.')) return;
    setDeletionBusy(true);
    try {
      const res = await apiJson<{ scheduledDeletionAt: string }>('/api/v1/privacy/account/deletion-request', { method: 'POST', body: JSON.stringify({ reason: 'Requested from Privacy Center' }) });
      pushToast(`Deletion scheduled for ${new Date(res.scheduledDeletionAt).toLocaleDateString()}.`, 'ok');
      await load();
    } catch (err) { pushToast(err instanceof Error ? err.message : 'Unable to request account deletion.', 'danger'); }
    finally { setDeletionBusy(false); }
  };
  const handleCancelDeletion = async () => {
    setDeletionBusy(true);
    try { await apiJson('/api/v1/privacy/account/deletion-cancel', { method: 'POST', body: JSON.stringify({}) }); pushToast('Account deletion cancelled.', 'ok'); await load(); }
    catch (err) { pushToast(err instanceof Error ? err.message : 'No pending deletion request.', 'danger'); }
    finally { setDeletionBusy(false); }
  };
  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await apiFetch('/api/v1/privacy/export');
      if (!res.ok) throw new Error('Export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'tessera-data-export.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      pushToast('Portable JSON export downloaded.');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to export data.', 'danger');
    } finally {
      setExporting(false);
    }
  };

  const eightAnswers = data
    ? [
        ['1. What data is connected?', `${data.connectedSources.length} active local/configured source(s). External email and CRM adapters remain disconnected unless explicitly supplied.`],
        ['2. Who can see my name and email?', 'Blind proposals withhold your name and company until mutual approval. Direct email remains hidden until you toggle contact sharing inside an active room.'],
        ['3. What did my agent access recently?', `${data.recentAccess.length} recent audit events are logged below and in the hash-chained ledger.`],
        ['4. Can administrators read my private agent memory?', 'No. Private agent memories are restricted strictly to the owning user ID.' ],
        ['5. Can colleagues view my private contacts?', 'No. Records marked “Private agent context” or “Never use for matching” are excluded from colleagues’ graph queries.'],
        ['6. Can my agent approve an introduction on my behalf?', 'No. Autonomy is capped at Level 3, and identity release is locked human-only.'],
        ['7. How do I stop a specific person or firm from matching?', `You currently have ${data.blocks.length} active block rule(s) and ${data.suppressionRules.length} suppression rule(s).`],
        ['8. How do I take my data with me?', 'Click “Export my data” above to download a portable JSON archive of your permitted personal records.'],
      ]
    : [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Governance & Transparency"
        title="Privacy Center"
        description="Inspect live answers to every privacy boundary question, revoke consents, manage block rules, and export your personal records."
        actions={
          <Button variant="primary" size="sm" loading={exporting} onClick={handleExport}>
            <Download className="h-3.5 w-3.5" />
            <span>Export my data (JSON)</span>
          </Button>
        }
      />

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        items={[
          { value: 'overview', label: 'Transparency overview' },
          { value: 'consents', label: 'Consent ledger', count: data?.consents.length },
          { value: 'blocks', label: 'Blocks & suppression', count: (data?.blocks.length ?? 0) + (data?.suppressionRules.length ?? 0) },
          { value: 'sessions', label: 'Sessions & access', count: data?.sessions.length },
        ]}
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading || !data ? (
        <Skeleton className="h-80 w-full" />
      ) : tab === 'overview' ? (
        <div className="grid gap-4 md:grid-cols-2">
          {eightAnswers.map(([q, a]) => (
            <Surface key={q} className="space-y-1.5">
              <h2 className="text-sm font-semibold text-ink">{q}</h2>
              <p className="text-xs leading-relaxed text-ink-secondary">{a}</p>
            </Surface>
          ))}
        </div>
      ) : tab === 'consents' ? (
        data.consents.length === 0 ? (
          <EmptyState title="No consent records yet" description="Approvals recorded on introduction proposals appear here with revocation controls." />
        ) : (
          <Surface padding="none" className="divide-y divide-line">
            {data.consents.map((c) => (
              <div key={c.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <p className="text-sm font-medium text-ink">{c.purpose}</p>
                  <MetaLine
                    items={[
                      c.requestedAction.replace(/_/g, ' '),
                      `Recipient: ${c.intendedRecipient}`,
                      `Origin: ${c.requestOrigin.replace(/_/g, ' ')}`,
                      formatDateTime(c.createdAt),
                    ]}
                  />
                  <p className="text-[11px] text-ink-muted">
                    Categories: {c.authorizedCategories.join(', ')}
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <StatusLine
                    tone={c.revocationState === 'active' ? 'ok' : 'danger'}
                    label={c.revocationState}
                  />
                  {c.revocationState === 'active' && (
                    <Button size="sm" variant="ghost" onClick={() => handleRevoke(c.id)}>
                      <ShieldOff className="h-3.5 w-3.5" />
                      <span>Revoke</span>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </Surface>
        )
      ) : tab === 'blocks' ? (
        <div className="space-y-6">
          <Surface>
            <form onSubmit={handleAddBlock} className="grid gap-3 md:grid-cols-12 md:items-end">
              <Field label="Type" className="md:col-span-2">
                <Select value={blockType} onChange={(e) => setBlockType(e.target.value as typeof blockType)}>
                  <option value="company">Company</option>
                  <option value="person">Person</option>
                  <option value="category">Category</option>
                  <option value="email">Email</option>
                </Select>
              </Field>
              <Field label="Target value" className="md:col-span-4">
                <Input required value={blockValue} onChange={(e) => setBlockValue(e.target.value)} placeholder="e.g., Competitor Capital" />
              </Field>
              <Field label="Reason (optional)" className="md:col-span-4">
                <Input value={blockReason} onChange={(e) => setBlockReason(e.target.value)} placeholder="Conflict of interest" />
              </Field>
              <div className="md:col-span-2">
                <Button type="submit" variant="primary" className="w-full" loading={addingBlock}>
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add block</span>
                </Button>
              </div>
            </form>
          </Surface>

          <Surface padding="none" className="divide-y divide-line">
            {data.blocks.length === 0 ? (
              <p className="p-5 text-xs text-ink-muted">No personal block rules configured.</p>
            ) : (
              data.blocks.map((b) => (
                <div key={b.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                  <div>
                    <p className="text-sm font-medium text-ink">{b.targetValue}</p>
                    <MetaLine items={[b.targetType, b.reason || 'No note']} />
                  </div>
                  <Button size="sm" variant="ghost" aria-label="Remove block" onClick={() => handleDeleteBlock(b.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))
            )}
          </Surface>

          {data.suppressionRules.length > 0 && (
            <Surface className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">
                Active suppression rules ({data.suppressionRules.length})
              </h2>
              <ul className="divide-y divide-line text-xs">
                {data.suppressionRules.map((sr) => (
                  <li key={sr.id} className="flex items-center justify-between py-2.5">
                    <span className="font-mono text-ink-secondary">{sr.counterpartyKey}</span>
                    <span className="text-ink-muted">{sr.ruleReason.replace(/_/g, ' ')}</span>
                  </li>
                ))}
              </ul>
            </Surface>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {!me?.actor.isSandbox ? (
            <div role="status" className="space-y-1 border border-tone-warn/30 bg-tone-warn/10 px-4 py-2 text-xs text-ink">
              <p className="font-medium">Session timeout</p>
              <p className="text-ink-muted">
                Sessions sign out automatically after{' '}
                {Math.round((me?.sessionPolicy?.idleTimeoutSeconds ?? 1800) / 60)} minutes without activity, even
                while the browser stays open. Revoke a device below to end it sooner.
              </p>
            </div>
          ) : null}
          <Surface padding="none" className="divide-y divide-line">
            {data.sessions.map((sess) => (
              <div key={sess.id} className="flex items-center justify-between gap-4 px-5 py-4">
                <div>
                  <p className="text-sm font-medium text-ink">{sess.deviceLabel}</p>
                  <MetaLine
                    items={[
                      sess.authMethod.replace(/_/g, ' '),
                      `Seen ${formatDateTime(sess.lastSeenAt)}`,
                      ...(sess.expiresAt ? [`Expires ${formatDateTime(sess.expiresAt)}`] : []),
                    ]}
                  />
                </div>
                <StatusLine tone={sess.revoked ? 'danger' : 'ok'} label={sess.revoked ? 'Revoked' : 'Active'} />
                {!sess.revoked && !me?.actor.isSandbox ? (
                  <SessionIdleCountdown lastSeenAt={sess.lastSeenAt} idleSeconds={me?.sessionPolicy?.idleTimeoutSeconds ?? 1800} />
                ) : null}
              </div>
            ))}
          </Surface>

          <Surface className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">
              Recent workspace audit events
            </h2>
            <ol className="divide-y divide-line text-xs">
              {data.recentAccess.slice(0, 12).map((ev) => (
                <li key={ev.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
                  <div className="space-y-0.5">
                    <p className="text-ink-secondary">{ev.summary}</p>
                    <MetaLine items={[ev.action, ev.actorLabel]} />
                  </div>
                  <span className="font-mono text-[10px] text-ink-muted">{formatDateTime(ev.createdAt)}</span>
                </li>
              ))}
            </ol>
          </Surface>

          <Alert tone={me?.actor.accountStatus === 'pending_deletion' ? 'warn' : 'info'} title="Account deletion & data retention">
            {me?.actor.isSandbox ? 'This is a synthetic demonstration sandbox. Use the reset control in the top bar to restore its initial state.' : me?.actor.accountStatus === 'pending_deletion' ? (
              <div className="space-y-3"><p>Your account is pending deletion. Writes are disabled; export and cancellation remain available during the grace period.</p><Button size="sm" variant="secondary" loading={deletionBusy} onClick={handleCancelDeletion}>Cancel deletion request</Button></div>
            ) : (
              <div className="space-y-3"><p>Export your archive first. Requesting deletion revokes active consents, blocks writes, and schedules purge after the grace period. Information already lawfully disclosed in a completed introduction cannot be recalled from the recipient.</p><Button size="sm" variant="secondary" loading={deletionBusy} onClick={handleRequestDeletion}>Request account deletion</Button></div>
            )}
          </Alert>
        </div>
      )}
    </div>
  );
}
