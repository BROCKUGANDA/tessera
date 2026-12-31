import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, ExternalLink, FileSpreadsheet, KeyRound, Lock, RefreshCw, Settings2, Unplug, Upload } from 'lucide-react';
import { apiDownload, apiJson } from '../../lib/firebase';
import type { IntegrationRecord } from '../../lib/types';
import { formatDateTime } from '../../lib/format';
import { useAuth } from '../../lib/auth';
import { canManageBilling } from '../../domain/policyEngine';
import { planFeatureAvailable } from '../../domain/entitlements';
import {
  CONTACT_IMPORT_AUTHORITY_ATTESTATION_TEXT,
  CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION,
} from '../../server/services/contactImport.ts';
import {
  Alert,
  Button,
  Dialog,
  Field,
  Input,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Switch,
  Textarea,
  useToast,
} from '../../components/ui';

interface ProviderReadiness {
  providerKey: string;
  name: string;
  configured: boolean;
  requiredEnvVars: string[];
  redirectUri: string;
  scopes: string[];
}

interface OAuthCheckResult {
  configured: boolean;
  providerName?: string;
  requiredEnvVars?: string[];
  redirectUri: string;
  scopes?: string[];
  message?: string;
  authorizationUrl?: string;
}

interface ImportPreview {
  totalParsed: number;
  readyToImport: number;
  duplicates: number;
  skipped: number;
  preview: Array<{ fullName: string; email: string; title: string; company: string; industry: string; region: string }>;
}

function formatStatus(status: string): { label: string; tone: 'ok' | 'warn' | 'neutral' } {
  if (status === 'active_local_adapter') return { label: 'Active local adapter', tone: 'ok' };
  if (status === 'configured_metadata_only') return { label: 'Configured (metadata only)', tone: 'ok' };
  if (status === 'disconnected') return { label: 'Disconnected', tone: 'neutral' };
  return { label: 'Requires customer credentials', tone: 'warn' };
}

export function IntegrationsPage() {
  const { pushToast } = useToast();
  const { me } = useAuth();
  const navigate = useNavigate();
  const canImport = planFeatureAvailable(me?.organization?.planTier, 'csvVcardImport');
  const canBill = canManageBilling(me?.actor);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<IntegrationRecord[]>([]);
  const [readiness, setReadiness] = useState<Record<string, ProviderReadiness>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('all');
  const [configuring, setConfiguring] = useState<IntegrationRecord | null>(null);
  const [metaOnly, setMetaOnly] = useState(true);
  const [accountLabel, setAccountLabel] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [oauthDialog, setOauthDialog] = useState<{ title: string; data: OAuthCheckResult } | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importFormat, setImportFormat] = useState<'csv' | 'vcard'>('csv');
  const [importContent, setImportContent] = useState('');
  const [importScope, setImportScope] = useState<'private_agent' | 'approved_network' | 'never_match'>('private_agent');
  const [importAuthorityAcknowledged, setImportAuthorityAcknowledged] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, rdy] = await Promise.all([
        apiJson<{ integrations: IntegrationRecord[] }>('/api/v1/integrations'),
        apiJson<{ providers: ProviderReadiness[] }>('/api/v1/integrations/readiness').catch(() => ({ providers: [] })),
      ]);
      setItems(res.integrations);
      setReadiness(Object.fromEntries(rdy.providers.map((p) => [p.providerKey, p])));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load integrations.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const categories = ['all', ...Array.from(new Set(items.map((i) => i.category)))];
  const visible = filter === 'all' ? items : items.filter((i) => i.category === filter);

  const handleSaveConfig = async () => {
    if (!configuring) return;
    setBusyKey(configuring.providerKey);
    try {
      const res = await apiJson<{ notice: string }>(`/api/v1/integrations/${configuring.providerKey}/configure`, {
        method: 'POST',
        body: JSON.stringify({ metadataOnly: metaOnly, accountLabel }),
      });
      pushToast(res.notice, 'info');
      setConfiguring(null);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update policy.', 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleScope = async (scopeId: string, granted: boolean) => {
    try {
      await apiJson(`/api/v1/integrations/scopes/${scopeId}`, {
        method: 'PATCH',
        body: JSON.stringify({ granted }),
      });
      setConfiguring((prev) =>
        prev ? { ...prev, scopes: prev.scopes.map((sc) => (sc.id === scopeId ? { ...sc, granted } : sc)) } : prev,
      );
      setItems((prev) =>
        prev.map((ig) =>
          ig.id === configuring?.id
            ? { ...ig, scopes: ig.scopes.map((sc) => (sc.id === scopeId ? { ...sc, granted } : sc)) }
            : ig,
        ),
      );
      pushToast('Scope preference saved.', 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update scope.', 'danger');
    }
  };

  const handleCheckOAuth = async (ig: IntegrationRecord) => {
    setBusyKey(ig.providerKey);
    try {
      const data = await apiJson<OAuthCheckResult>(`/api/v1/integrations/${ig.providerKey}/oauth-url`);
      setOauthDialog({ title: ig.providerName, data });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to inspect OAuth setup.', 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSync = async (key: string) => {
    setBusyKey(key);
    try {
      const res = await apiJson<{ syncRun: { summary: string } }>(`/api/v1/integrations/${key}/sync`, {
        method: 'POST',
      });
      pushToast(res.syncRun.summary, 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Sync failed.', 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDisconnect = async (key: string) => {
    setBusyKey(key);
    try {
      await apiJson(`/api/v1/integrations/${key}`, { method: 'DELETE' });
      pushToast('Integration disconnected. Existing audit records remain under retention policy.', 'info');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to disconnect.', 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportAuthorityAcknowledged(false);
    setImportPreview(null);
    if (file.name.toLowerCase().endsWith('.vcf')) setImportFormat('vcard');
    else setImportFormat('csv');
    const reader = new FileReader();
    reader.onload = () => {
      setImportContent(String(reader.result || ''));
      setImportPreview(null);
      setImportAuthorityAcknowledged(false);
    };
    reader.readAsText(file);
  };

  const runImport = async (dryRun: boolean) => {
    if (!importAuthorityAcknowledged) return;
    setImporting(true);
    try {
      if (dryRun) {
        const res = await apiJson<ImportPreview>('/api/v1/imports/contacts', {
          method: 'POST',
          body: JSON.stringify({
            format: importFormat,
            content: importContent,
            visibilityScope: importScope,
            dryRun: true,
            authorityAttestation: { accepted: true, version: CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION },
          }),
        });
        setImportPreview(res);
      } else {
        const res = await apiJson<{ imported: number; duplicates: number; skipped: number }>('/api/v1/imports/contacts', {
          method: 'POST',
          body: JSON.stringify({
            format: importFormat,
            content: importContent,
            visibilityScope: importScope,
            dryRun: false,
            authorityAttestation: { accepted: true, version: CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION },
          }),
        });
        pushToast(`Imported ${res.imported} contact(s). Skipped ${res.duplicates} duplicate(s).`, 'ok');
        setImportOpen(false);
        setImportContent('');
        setImportAuthorityAcknowledged(false);
        setImportPreview(null);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Import failed.', 'danger');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Connectivity"
        title="Integrations Hub"
        description="Every adapter defaults to metadata-first scope. Import contacts via CSV or vCard directly, or inspect environment-backed OAuth 2.0 readiness."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canImport ? (
              <Button size="sm" variant="primary" onClick={() => setImportOpen(true)}>
                <Upload className="h-3.5 w-3.5" />
                <span>Import CSV / vCard</span>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                title="Available on the Business plan"
                onClick={() => {
                  if (canBill) navigate('/org/billing');
                  else pushToast('Ask your workspace administrator to upgrade to Business for CSV / vCard import.', 'info');
                }}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Import (Business+)</span>
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => apiDownload('/api/v1/exports/contacts.csv', 'tessera-contacts-export.csv').catch(() => pushToast('Export failed.', 'danger'))}
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => apiDownload('/api/v1/exports/contacts-template.csv', 'tessera-contacts-template.csv').catch(() => pushToast('Download failed.', 'danger'))}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>Sample template</span>
            </Button>
          </div>
        }
      />

      <SegmentedControl
        items={categories.map((c) => ({ value: c, label: c === 'all' ? 'All providers' : c.replace(/_/g, ' ') }))}
        value={filter}
        onChange={setFilter}
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-44" />)}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visible.map((ig) => {
            const st = formatStatus(ig.status);
            const rdy = readiness[ig.providerKey];
            return (
              <Surface key={ig.id} className="flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-ink">{ig.providerName}</h2>
                      <MetaLine
                        items={[
                          ig.category.replace(/_/g, ' '),
                          ig.metadataOnly ? 'Metadata-first' : 'Extended scope',
                          rdy ? (rdy.configured ? 'OAuth env ready' : 'OAuth env unset') : null,
                        ]}
                      />
                    </div>
                    <StatusLine tone={rdy?.configured ? 'ok' : st.tone} label={rdy?.configured ? 'Env credentials ready' : st.label} />
                  </div>
                  <p className="text-xs leading-relaxed text-ink-secondary">{ig.description}</p>
                  <MetaLine
                    items={[
                      ig.connectedAccount ? `Account: ${ig.connectedAccount}` : null,
                      ig.lastSyncedAt ? `Last sync: ${formatDateTime(ig.lastSyncedAt)}` : 'Never synced',
                    ]}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setConfiguring(ig);
                      setMetaOnly(ig.metadataOnly);
                      setAccountLabel(ig.connectedAccount || '');
                    }}
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    <span>Configure policy</span>
                  </Button>
                  {rdy && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busyKey === ig.providerKey}
                      onClick={() => handleCheckOAuth(ig)}
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>{rdy.configured ? 'Launch OAuth' : 'Check OAuth setup'}</span>
                    </Button>
                  )}
                  {ig.status === 'active_local_adapter' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busyKey === ig.providerKey}
                      onClick={() => handleSync(ig.providerKey)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Verify sync</span>
                    </Button>
                  )}
                  {(ig.status === 'active_local_adapter' || ig.status === 'configured_metadata_only') && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busyKey === ig.providerKey}
                      onClick={() => handleDisconnect(ig.providerKey)}
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      <span>Disconnect</span>
                    </Button>
                  )}
                </div>
              </Surface>
            );
          })}
        </div>
      )}

      <Dialog
        open={Boolean(configuring)}
        onClose={() => setConfiguring(null)}
        title={configuring ? `Configure ${configuring.providerName}` : ''}
        description="Save least-privilege scope rules. External OAuth secrets are never entered in the browser."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfiguring(null)}>Cancel</Button>
            <Button variant="primary" loading={busyKey === configuring?.providerKey} onClick={handleSaveConfig}>
              Save scope policy
            </Button>
          </>
        }
      >
        {configuring && (
          <div className="space-y-4">
            {configuring.status !== 'active_local_adapter' && !readiness[configuring.providerKey]?.configured && (
              <Alert tone="warn" title="External credentials required">
                No fake OAuth handshake runs here. Configure this provider’s client credentials in
                your deployment environment to authorize live synchronization.
              </Alert>
            )}
            <div className="flex items-center justify-between gap-4 border-b border-line pb-4">
              <div>
                <p className="text-xs font-semibold text-ink">Metadata-only sync</p>
                <p className="text-xs text-ink-muted">
                  Restricts sync to headers, names, and relationship timestamps rather than full message bodies.
                </p>
              </div>
              <Switch checked={metaOnly} onChange={setMetaOnly} label="Metadata-only sync" />
            </div>
            <Field label="Target account label">
              <Input
                value={accountLabel}
                onChange={(e) => setAccountLabel(e.target.value)}
                placeholder="e.g., workspace@organization.com"
              />
            </Field>
            {configuring.scopes && configuring.scopes.length > 0 && (
              <div className="space-y-2 border-t border-line pt-3">
                <p className="text-xs font-semibold text-ink">Granular provider scopes</p>
                <div className="divide-y divide-line">
                  {configuring.scopes.map((sc) => (
                    <div key={sc.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                      <div>
                        <p className="text-ink-secondary">{sc.label}</p>
                        <p className="font-mono text-[10px] text-ink-muted">
                          {sc.scopeKey} {sc.isWrite ? '· write' : '· read'}
                        </p>
                      </div>
                      <Switch
                        checked={sc.granted}
                        onChange={(v) => handleToggleScope(sc.id, v)}
                        label={sc.label}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(oauthDialog)}
        onClose={() => setOauthDialog(null)}
        title={oauthDialog ? `OAuth 2.0 · ${oauthDialog.title}` : ''}
        description="Server environment credentials stay strictly outside the browser."
      >
        {oauthDialog && (
          <div className="space-y-4 text-xs">
            {oauthDialog.data.configured && oauthDialog.data.authorizationUrl ? (
              <>
                <Alert tone="ok" title="OAuth credentials detected">
                  This provider is configured in server environment secrets. Continue below to authorize access.
                </Alert>
                <a href={oauthDialog.data.authorizationUrl} className="inline-block">
                  <Button variant="primary" size="sm">
                    <span>Continue to provider</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                </a>
              </>
            ) : (
              <>
                <Alert tone="warn" title="Environment variables not yet configured">
                  {oauthDialog.data.message}
                </Alert>
              </>
            )}
            <div className="space-y-1 border-t border-line pt-3">
              <p className="font-semibold text-ink">Authorized redirect URI</p>
              <code className="block break-all rounded-[3px] border border-line bg-surface-muted px-2.5 py-1.5 font-mono text-[11px] text-ink-secondary">
                {oauthDialog.data.redirectUri}
              </code>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={importOpen}
        onClose={() => {
          setImportOpen(false);
          setImportAuthorityAcknowledged(false);
        }}
        title="Import contacts (CSV or vCard)"
        description="A dry-run preview also processes contact data. Confirm your authority before previewing or importing."
        maxWidth="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              items={[
                { value: 'csv', label: 'CSV' },
                { value: 'vcard', label: 'vCard (.vcf)' },
              ]}
              value={importFormat}
              onChange={(v) => {
                setImportFormat(v as 'csv' | 'vcard');
                setImportPreview(null);
                setImportAuthorityAcknowledged(false);
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-[4px] border border-line-strong px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-muted cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Choose file</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.vcf,.txt"
              className="hidden"
              onChange={handleFileUpload}
              aria-hidden="true"
              tabIndex={-1}
            />
          </div>

          <Field label="Default visibility tier for imported contacts">
            <Select
              value={importScope}
              onChange={(e) => {
                setImportScope(e.target.value as 'private_agent' | 'approved_network' | 'never_match');
                setImportPreview(null);
                setImportAuthorityAcknowledged(false);
              }}
            >
              <option value="private_agent">Private agent (only visible to you)</option>
              <option value="approved_network">Approved workspace network</option>
              <option value="never_match">Never use for matching</option>
            </Select>
          </Field>

          <Field label={`Paste ${importFormat.toUpperCase()} content`}>
            <Textarea
              rows={6}
              value={importContent}
              onChange={(e) => {
                setImportContent(e.target.value);
                setImportPreview(null);
                setImportAuthorityAcknowledged(false);
              }}
              placeholder={
                importFormat === 'csv'
                  ? 'Full Name,Email,Title,Company,Industry,Region\nAmara Okafor,amara@example.com,Managing Partner,Helios Ventures,Climate Tech,Nigeria'
                  : 'BEGIN:VCARD\nVERSION:3.0\nFN:Amara Okafor\nEMAIL:amara@example.com\nORG:Helios Ventures\nTITLE:Managing Partner\nEND:VCARD'
              }
            />
          </Field>

          <label className="flex items-start gap-2 rounded-[4px] border border-line bg-surface-muted/40 p-3 text-xs text-ink-secondary">
            <input
              type="checkbox"
              className="mt-0.5 accent-current"
              checked={importAuthorityAcknowledged}
              onChange={(e) => setImportAuthorityAcknowledged(e.target.checked)}
            />
            <span>{CONTACT_IMPORT_AUTHORITY_ATTESTATION_TEXT}</span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              loading={importing}
              disabled={importContent.trim().length < 5 || !importAuthorityAcknowledged}
              onClick={() => runImport(true)}
            >
              Preview import (dry run)
            </Button>
            {importPreview && importPreview.readyToImport > 0 && (
              <Button
                size="sm"
                variant="primary"
                loading={importing}
                disabled={!importAuthorityAcknowledged}
                onClick={() => runImport(false)}
              >
                Commit {importPreview.readyToImport} contact{importPreview.readyToImport === 1 ? '' : 's'}
              </Button>
            )}
          </div>

          {importPreview && (
            <div className="space-y-3 border-t border-line pt-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                {[
                  ['Parsed', importPreview.totalParsed],
                  ['Ready to import', importPreview.readyToImport],
                  ['Duplicates skipped', importPreview.duplicates],
                  ['Invalid rows', importPreview.skipped],
                ].map(([label, val]) => (
                  <div key={label as string} className="rounded-[4px] border border-line bg-surface-muted/40 p-2.5">
                    <p className="text-[10px] text-ink-muted">{label}</p>
                    <p className="font-mono text-base font-semibold tabular-nums text-ink">{val}</p>
                  </div>
                ))}
              </div>
              {importPreview.preview.length > 0 && (
                <div className="max-h-44 overflow-auto rounded-[4px] border border-line">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-line bg-surface-muted/60 text-[11px] text-ink-muted">
                      <tr>
                        <th className="px-3 py-2 font-medium">Name</th>
                        <th className="px-3 py-2 font-medium">Email</th>
                        <th className="px-3 py-2 font-medium">Title</th>
                        <th className="px-3 py-2 font-medium">Region</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {importPreview.preview.map((r, i) => (
                        <tr key={i}>
                          <td className="px-3 py-1.5 font-medium text-ink">{r.fullName}</td>
                          <td className="px-3 py-1.5 font-mono text-[11px] text-ink-muted">{r.email || '—'}</td>
                          <td className="px-3 py-1.5 text-ink-secondary">{r.title}</td>
                          <td className="px-3 py-1.5 text-ink-muted">{r.region}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
