import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { apiFetch, apiJson } from '../../lib/firebase';
import type {
  AgentMemory,
  AgentRecord,
  AgentTask,
  McpTool,
  RemoteAgent,
} from '../../lib/types';
import { AUTONOMY_LEVEL_INFO, type AutonomyLevel } from '../../domain/policyEngine';
import { formatDateTime } from '../../lib/format';
import {
  Alert,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  MetaLine,
  PageHeader,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Switch,
  Tabs,
  useToast,
} from '../../components/ui';
import { AgentActivityChronicle } from '../../components/signature';
import { PlanGate } from '../../components/billing/PlanGate';

type AgentTab = 'registry' | 'permissions' | 'activity' | 'memories' | 'a2a' | 'mcp';

function initialTab(pathname: string): AgentTab {
  if (pathname.endsWith('/activity')) return 'activity';
  if (pathname.endsWith('/permissions')) return 'permissions';
  return 'registry';
}

export function AgentControlPage() {
  const { pathname } = useLocation();
  const { pushToast } = useToast();
  const [tab, setTab] = useState<AgentTab>(() => initialTab(pathname));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [versionDrafts, setVersionDrafts] = useState<Record<string, string>>({});
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [remoteAgents, setRemoteAgents] = useState<RemoteAgent[]>([]);
  const [mcpTools, setMcpTools] = useState<McpTool[]>([]);
  const [mcpAgentId, setMcpAgentId] = useState<string | null>(null);

  // A2A console
  const [selectedRemoteId, setSelectedRemoteId] = useState('');
  const [a2aSector, setA2aSector] = useState('AI Infrastructure');
  const [a2aRegion, setA2aRegion] = useState('Western Europe');
  const [a2aLoading, setA2aLoading] = useState(false);
  const [lastNonce, setLastNonce] = useState<string | null>(null);
  const [a2aResult, setA2aResult] = useState<{
    status: number;
    nonce?: string;
    latencyMs?: number;
    body: unknown;
  } | null>(null);

  const [registerOpen, setRegisterOpen] = useState(false);
  const [regName, setRegName] = useState('');
  const [regOrg, setRegOrg] = useState('');
  const [regUrl, setRegUrl] = useState('');
  const [regCard, setRegCard] = useState('');
  const [regSaving, setRegSaving] = useState(false);

  // MCP console
  const [mcpQuery, setMcpQuery] = useState('climate');
  const [mcpBusy, setMcpBusy] = useState<string | null>(null);
  const [mcpResult, setMcpResult] = useState<{ toolKey: string; status: number; body: unknown } | null>(null);

  useEffect(() => {
    setTab(initialTab(pathname));
  }, [pathname]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [aRes, rRes, mRes] = await Promise.all([
        apiJson<{ agents: AgentRecord[]; tasks: AgentTask[]; memories: AgentMemory[] }>('/api/v1/agents'),
        apiJson<{ remoteAgents: RemoteAgent[] }>('/api/v1/a2a/remote-agents'),
        apiJson<{ agentId: string | null; tools: McpTool[] }>('/api/v1/mcp/tools'),
      ]);
      setAgents(aRes.agents);
      setTasks(aRes.tasks);
      setMemories(aRes.memories);
      setRemoteAgents(rRes.remoteAgents);
      setMcpTools(mRes.tools);
      setMcpAgentId(mRes.agentId);
      const trusted = rRes.remoteAgents.find((r) => r.trustStatus === 'trusted') || rRes.remoteAgents[0];
      // Functional update: never overwrite a user/manual selection, and keep
      // `load` identity stable so mount does not double-fetch the registry.
      if (trusted) setSelectedRemoteId((prev) => prev || trusted.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load agent registry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateAgent = async (id: string, patch: { autonomyLevel?: number; status?: 'active' | 'paused' }) => {
    try {
      await apiJson(`/api/v1/agents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      pushToast('Agent configuration updated.');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update agent.', 'danger');
    }
  };

  const toggleCapability = async (capabilityId: string, enabled: boolean) => {
    try {
      await apiJson(`/api/v1/agents/capabilities/${encodeURIComponent(capabilityId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
      pushToast(enabled ? 'Capability enabled.' : 'Capability disabled.');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update capability.', 'danger');
    }
  };

  const publishVersion = async (agentId: string) => {
    const version = (versionDrafts[agentId] ?? '').trim();
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      pushToast('Enter a semantic version (x.y.z).', 'danger');
      return;
    }
    try {
      await apiJson(`/api/v1/agents/${encodeURIComponent(agentId)}/versions`, {
        method: 'POST',
        body: JSON.stringify({ version }),
      });
      setVersionDrafts((prev) => ({ ...prev, [agentId]: '' }));
      pushToast(`Agent version ${version} published.`);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to publish version.', 'danger');
    }
  };

  const togglePermission = async (authId: string, allowed: boolean) => {
    try {
      await apiJson(`/api/v1/agents/authorizations/${authId}`, {
        method: 'PATCH',
        body: JSON.stringify({ allowed }),
      });
      pushToast(allowed ? 'Permission granted.' : 'Permission revoked.');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update permission.', 'danger');
    }
  };

  const deleteMemory = async (id: string) => {
    try {
      await apiJson(`/api/v1/agents/memories/${id}`, { method: 'DELETE' });
      setMemories((prev) => prev.filter((m) => m.id !== id));
      pushToast('Memory item deleted.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete memory.', 'danger');
    }
  };

  const runA2A = async (opts?: { forbidden?: boolean }) => {
    if (!selectedRemoteId) {
      pushToast('Select a remote agent peer first.', 'info');
      return;
    }
    setA2aLoading(true);
    try {
      const res = await apiFetch('/api/v1/a2a/discover', {
        method: 'POST',
        body: JSON.stringify({
          remoteAgentId: selectedRemoteId,
          sector: a2aSector,
          region: a2aRegion,
          requestedScope: opts?.forbidden ? ['private_memory', 'contact_database'] : undefined,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { nonce?: string; latencyMs?: number };
      setA2aResult({ status: res.status, nonce: body.nonce, latencyMs: body.latencyMs, body });
      if (body.nonce) setLastNonce(body.nonce);
      if (res.ok) pushToast('Signed A2A discovery completed with anonymized response.');
      else if (res.status === 409) pushToast('Replay nonce rejected as expected.', 'info');
      else if (res.status === 403) pushToast('Forbidden scope or untrusted peer denied.', 'info');
      else pushToast('The A2A gateway request failed.', 'danger');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'A2A gateway request failed.', 'danger');
    } finally {
      setA2aLoading(false);
    }
  };

  const handleRegisterRemote = async (e: FormEvent) => {
    e.preventDefault();
    setRegSaving(true);
    try {
      await apiJson('/api/v1/a2a/remote-agents', {
        method: 'POST',
        body: JSON.stringify({
          name: regName,
          operatorOrg: regOrg,
          endpointUrl: regUrl,
          agentCardUrl: regCard,
        }),
      });
      pushToast('Remote agent registered in pending_review status (never auto-trusted).');
      setRegisterOpen(false);
      setRegName('');
      setRegOrg('');
      setRegUrl('');
      setRegCard('');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to register remote agent.', 'danger');
    } finally {
      setRegSaving(false);
    }
  };

  const runMcp = async (toolKey: string) => {
    if (!mcpAgentId) {
      pushToast('Select an agent before running an MCP tool.', 'info');
      return;
    }
    setMcpBusy(toolKey);
    try {
      const res = await apiFetch('/api/v1/mcp/execute', {
        method: 'POST',
        body: JSON.stringify({ agentId: mcpAgentId, toolKey, query: mcpQuery }),
      });
      const body = await res.json().catch(() => ({}));
      setMcpResult({ toolKey, status: res.status, body });
      if (res.ok) pushToast(`MCP tool "${toolKey}" executed cleanly.`);
      else pushToast(`MCP tool "${toolKey}" denied.`, 'info');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'MCP tool request failed.', 'danger');
    } finally {
      setMcpBusy(null);
    }
  };

  const allAuths = agents.flatMap((a) =>
    a.authorizations.map((auth) => ({ ...auth, agentName: a.name })),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Supervised Autonomy"
        title="Agent Control Center"
        description="Inspect specialized agents (strictly capped at Level 3), revoke tool permissions, review separated memory, and test the A2A and MCP layers."
      />

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as AgentTab)}
        items={[
          { value: 'registry', label: 'Agents', count: agents.length },
          { value: 'permissions', label: 'Permissions', count: allAuths.length },
          { value: 'activity', label: 'Chronicle', count: tasks.length },
          { value: 'memories', label: 'Memory', count: memories.length },
          { value: 'a2a', label: 'A2A Gateway', count: remoteAgents.length },
          { value: 'mcp', label: 'MCP Tools', count: mcpTools.length },
        ]}
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <Skeleton className="h-80 w-full" />
      ) : tab === 'registry' ? (
        <div className="grid gap-4 md:grid-cols-2">
          {agents.map((ag) => (
            <Surface key={ag.id} className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-ink">{ag.name}</h2>
                  <MetaLine items={[ag.agentType.replace(/_/g, ' '), `${ag.tasksUsedThisMonth} / ${ag.monthlyTaskBudget} tasks`]} />
                </div>
                <StatusLine
                  tone={ag.status === 'active' ? 'ok' : 'warn'}
                  label={ag.status}
                />
              </div>
              <p className="text-xs leading-relaxed text-ink-secondary">{ag.description}</p>
              {(ag.capabilities?.length ?? 0) > 0 && (
                <div className="space-y-2 border-t border-line pt-3">
                  <p className="text-xs font-semibold text-ink">Capabilities</p>
                  <div className="space-y-2">
                    {ag.capabilities!.map((cap) => (
                      <div key={cap.id} className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-mono text-[11px] text-ink">{cap.capabilityKey}</p>
                          <p className="text-[11px] leading-relaxed text-ink-muted">{cap.description}</p>
                        </div>
                        <Switch checked={cap.enabled} onChange={(next) => void toggleCapability(cap.id, next)} label={`${ag.name} ${cap.capabilityKey}`} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="space-y-2 border-t border-line pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-ink">Versions</p>
                  <div className="flex items-center gap-2">
                    <Input
                      value={versionDrafts[ag.id] ?? ''}
                      onChange={(e) => setVersionDrafts((prev) => ({ ...prev, [ag.id]: e.target.value }))}
                      placeholder="1.1.0"
                      className="h-8 w-24 text-xs"
                      aria-label={`New version for ${ag.name}`}
                    />
                    <Button size="sm" variant="secondary" onClick={() => void publishVersion(ag.id)}>
                      Publish
                    </Button>
                  </div>
                </div>
                {(ag.versions?.length ?? 0) === 0 ? (
                  <p className="text-[11px] text-ink-muted">No versions recorded yet.</p>
                ) : (
                  <ul className="space-y-1 text-[11px] text-ink-muted">
                    {ag.versions!.slice(0, 4).map((v) => (
                      <li key={v.id} className="font-mono">
                        {v.version} · {v.modelId} · {formatDateTime(v.createdAt)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                <div className="flex items-center gap-2">
                  <label htmlFor={`aut-${ag.id}`} className="text-xs text-ink-muted">
                    Autonomy:
                  </label>
                  <Select
                    id={`aut-${ag.id}`}
                    value={String(ag.autonomyLevel)}
                    onChange={(e) => updateAgent(ag.id, { autonomyLevel: Number(e.target.value) })}
                    className="h-8 w-44 text-xs"
                  >
                    {([0, 1, 2, 3] as AutonomyLevel[]).map((lvl) => (
                      <option key={lvl} value={lvl}>
                        L{lvl} · {AUTONOMY_LEVEL_INFO[lvl].name}
                      </option>
                    ))}
                  </Select>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => updateAgent(ag.id, { status: ag.status === 'active' ? 'paused' : 'active' })}
                >
                  {ag.status === 'active' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  <span>{ag.status === 'active' ? 'Pause' : 'Activate'}</span>
                </Button>
              </div>
            </Surface>
          ))}
        </div>
      ) : tab === 'permissions' ? (
        <Surface padding="none" className="divide-y divide-line">
          {allAuths.map((auth) => {
            const locked = auth.scopeKey === 'release_identity' || auth.requiresHumanApproval;
            return (
              <div key={auth.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-ink">
                    {auth.label}{' '}
                    <span className="font-mono text-[11px] font-normal text-ink-muted">
                      · {auth.agentName}
                    </span>
                  </p>
                  <p className="text-xs text-ink-secondary">{auth.description}</p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {locked ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-tone-blind">
                      <Lock className="h-3.5 w-3.5" />
                      <span>Human-only (locked)</span>
                    </span>
                  ) : (
                    <Switch
                      checked={auth.allowed}
                      onChange={(next) => togglePermission(auth.id, next)}
                      label={`Toggle ${auth.label}`}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </Surface>
      ) : tab === 'activity' ? (
        <Surface>
          <AgentActivityChronicle tasks={tasks} />
        </Surface>
      ) : tab === 'memories' ? (
        memories.length === 0 ? (
          <EmptyState
            title="No private agent memories stored"
            description="Your personal agent stores separated memories strictly scoped to your user account."
          />
        ) : (
          <Surface padding="none" className="divide-y divide-line">
            {memories.map((m) => (
              <div key={m.id} className="flex items-start justify-between gap-4 px-5 py-4">
                <div className="space-y-1">
                  <MetaLine items={[m.tier.replace(/_/g, ' '), m.category, m.source, formatDateTime(m.createdAt)]} />
                  <p className="text-xs leading-relaxed text-ink-secondary">{m.content}</p>
                </div>
                <Button size="sm" variant="ghost" aria-label="Delete memory" onClick={() => deleteMemory(m.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </Surface>
        )
      ) : tab === 'a2a' ? (
        <PlanGate feature="a2aGatewayAllowlist">
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-2xl text-xs leading-relaxed text-ink-muted">
              A2A handles cross-organization blind discovery only. Requests carry HMAC-SHA256
              signatures, 5-minute timestamp windows, and PostgreSQL single-use nonces. New agents
              enter <code className="font-mono text-ink">pending_review</code> and are never
              auto-trusted from an Agent Card.
            </p>
            <Button size="sm" variant="secondary" onClick={() => setRegisterOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              <span>Register remote agent</span>
            </Button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {remoteAgents.map((ra) => (
              <Surface key={ra.id} className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{ra.name}</h3>
                    <p className="text-xs text-ink-muted">{ra.operatorOrg}</p>
                  </div>
                  <StatusLine
                    tone={ra.trustStatus === 'trusted' ? 'ok' : 'warn'}
                    label={ra.trustStatus.replace(/_/g, ' ')}
                  />
                </div>
                <p className="truncate font-mono text-[11px] text-ink-muted">{ra.endpointUrl}</p>
                <MetaLine items={[`Scopes: ${ra.allowedScopes.join(', ')}`]} />
              </Surface>
            ))}
          </div>

          <Surface className="space-y-4">
            <h3 className="text-sm font-semibold text-ink">Live signed discovery & replay test</h3>
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Target peer">
                <Select value={selectedRemoteId} onChange={(e) => setSelectedRemoteId(e.target.value)}>
                  {remoteAgents.map((ra) => (
                    <option key={ra.id} value={ra.id}>
                      {ra.name} ({ra.trustStatus})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Sector">
                <Input value={a2aSector} onChange={(e) => setA2aSector(e.target.value)} />
              </Field>
              <Field label="Region">
                <Input value={a2aRegion} onChange={(e) => setA2aRegion(e.target.value)} />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" loading={a2aLoading} onClick={() => runA2A()}>
                <Send className="h-3.5 w-3.5" />
                <span>Dispatch signed query</span>
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={a2aLoading}
                disabled={!lastNonce}
                onClick={() => runA2A()}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Test nonce replay (expect rejection)</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={a2aLoading}
                onClick={() => runA2A({ forbidden: true })}
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>Test forbidden scope (expect denial)</span>
              </Button>
            </div>

            {a2aResult && (
              <div className="space-y-1.5 border-t border-line pt-4">
                <MetaLine
                  mono
                  items={[
                    `HTTP ${a2aResult.status}`,
                    a2aResult.latencyMs ? `${a2aResult.latencyMs}ms` : null,
                    a2aResult.nonce ? `nonce: ${a2aResult.nonce}` : null,
                  ]}
                />
                <pre className="max-h-72 overflow-auto rounded-[4px] border border-line bg-surface-muted p-3 font-mono text-[11px] leading-relaxed text-ink">
                  {JSON.stringify(a2aResult.body, null, 2)}
                </pre>
              </div>
            )}
          </Surface>
        </div>
        </PlanGate>
      ) : (
        <div className="space-y-6">
          <p className="max-w-2xl text-xs leading-relaxed text-ink-muted">
            MCP governs your own agent’s internal access to authorized tools and records—strictly
            separate from A2A. Denied tools are rejected and record a policy check entry in your
            activity chronicle.
          </p>

          <Field label="Sample query argument" className="max-w-md">
            <Input value={mcpQuery} onChange={(e) => setMcpQuery(e.target.value)} placeholder="climate" />
          </Field>

          <Surface padding="none" className="divide-y divide-line">
            {mcpTools.map((tool) => (
              <div key={tool.key} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-ink">
                    {tool.name}{' '}
                    <span className="font-mono text-[11px] font-normal text-ink-muted">
                      · {tool.key} · {tool.risk} risk
                    </span>
                  </p>
                  <p className="text-xs text-ink-secondary">{tool.description}</p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <StatusLine tone={tool.allowed ? 'ok' : 'danger'} label={tool.allowed ? 'Authorized' : 'Denied'} />
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={mcpBusy === tool.key}
                    onClick={() => runMcp(tool.key)}
                  >
                    Invoke
                  </Button>
                </div>
              </div>
            ))}
          </Surface>

          {mcpResult && (
            <Surface className="space-y-2">
              <MetaLine mono items={[mcpResult.toolKey, `HTTP ${mcpResult.status}`]} />
              <pre className="max-h-72 overflow-auto rounded-[4px] border border-line bg-surface-muted p-3 font-mono text-[11px] leading-relaxed text-ink">
                {JSON.stringify(mcpResult.body, null, 2)}
              </pre>
            </Surface>
          )}
        </div>
      )}

      <Dialog
        open={registerOpen}
        onClose={() => setRegisterOpen(false)}
        title="Register remote A2A agent"
        description="Only public HTTPS endpoints are accepted; private and loopback addresses are rejected by URL guard."
      >
        <form onSubmit={handleRegisterRemote} className="space-y-4">
          <Field label="Agent name" required>
            <Input required value={regName} onChange={(e) => setRegName(e.target.value)} placeholder="Partner Discovery Envoy" />
          </Field>
          <Field label="Operating organization" required>
            <Input required value={regOrg} onChange={(e) => setRegOrg(e.target.value)} placeholder="Northwind Ventures" />
          </Field>
          <Field label="Task endpoint URL (HTTPS)" required>
            <Input required type="url" value={regUrl} onChange={(e) => setRegUrl(e.target.value)} placeholder="https://agent.partner.example/a2a/tasks" />
          </Field>
          <Field label="Agent Card URL (HTTPS)" required>
            <Input required type="url" value={regCard} onChange={(e) => setRegCard(e.target.value)} placeholder="https://agent.partner.example/.well-known/agent.json" />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setRegisterOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={regSaving}>Submit for review</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
