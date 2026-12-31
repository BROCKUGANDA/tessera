import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Plus, Sparkles } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import type { AgentTask, IntentRecord } from '../../lib/types';
import { formatDate, formatProvenance } from '../../lib/format';
import { formatStateLabel, type IntroductionState } from '../../domain/introductionStateMachine';
import {
  Alert,
  Button,
  MetaLine,
  PageHeader,
  Skeleton,
  StatusLine,
  Surface,
  useToast,
} from '../../components/ui';
import { AgentActivityChronicle, PrivacyBoundaryIndicator } from '../../components/signature';

interface HomePayload {
  counts: {
    activeIntents: number;
    pendingApprovals: number;
    awaitingConnector: number;
    activeRooms: number;
    completedIntros: number;
    newMatches: number;
    activeAgents: number;
  };
  pendingDecisions: Array<{
    id: string;
    title: string;
    anonymizedHeadline: string;
    sectorLabel: string;
    regionLabel: string;
    state: IntroductionState;
    requiresConnector: boolean;
    version: number;
    expiresAt: string;
    isDemo: boolean;
  }>;
  activeRooms: Array<{
    id: string;
    title: string;
    state: IntroductionState;
    sectorLabel: string;
    regionLabel: string;
    scheduledSlot: string | null;
    isDemo: boolean;
  }>;
  activeIntents: Array<Pick<IntentRecord, 'id' | 'title' | 'category' | 'autonomyLevel' | 'priority'>>;
  topMatches: Array<{
    id: string;
    intentId: string;
    compositeScore: number;
    confidenceBand: string;
    provenanceTier: string;
    freshnessDays: number;
    anonymizedSummary: string;
    status: string;
    isDemo: boolean;
  }>;
  recentTasks: AgentTask[];
  networkCoverage: Array<{ industry: string; count: number }>;
  aiConfigured: boolean;
}

interface AiBrief {
  summary: string;
  prioritizedActions: Array<{ sourceId: string; recommendation: string; actionType: string }>;
  model: string;
}

export function HomeDashboard() {
  const { me } = useAuth();
  const { pushToast } = useToast();
  const [data, setData] = useState<HomePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aiBrief, setAiBrief] = useState<AiBrief | null>(null);
  const [loadingAi, setLoadingAi] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<HomePayload>('/api/v1/home');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load command center.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerateBrief = async () => {
    setLoadingAi(true);
    try {
      const res = await apiJson<AiBrief>('/api/v1/home/summary', { method: 'POST' });
      setAiBrief(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'AI summary unavailable.', 'danger');
    } finally {
      setLoadingAi(false);
    }
  };

  const firstName = (me?.actor.displayName || 'there').split(' ')[0];

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow="Command Center"
        title={`Good day, ${firstName}`}
        description="Pending blind decisions, active introduction rooms, and standing objectives—strictly inside your authorized privacy boundary."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              loading={loadingAi}
              onClick={handleGenerateBrief}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Operational brief</span>
            </Button>
            <Link to="/app/intentions/new">
              <Button variant="primary" size="sm">
                <Plus className="h-3.5 w-3.5" />
                <span>New intention</span>
              </Button>
            </Link>
          </>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {aiBrief && (
        <Surface className="space-y-3 border-warm/40 bg-warm-soft/45">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-ink">On-demand envoy brief</p>
            <span className="font-mono text-[11px] text-ink-muted">
              Advisory · {aiBrief.model}
            </span>
          </div>
          <p className="text-sm leading-relaxed text-ink-secondary">{aiBrief.summary}</p>
          {aiBrief.prioritizedActions.length > 0 && (
            <ul className="space-y-1.5 border-t border-line pt-3 text-xs text-ink-secondary">
              {aiBrief.prioritizedActions.map((act, i) => (
                <li key={`${act.sourceId}-${i}`} className="flex items-start justify-between gap-3">
                  <span>{act.recommendation}</span>
                  <Link
                    to={`/app/introductions/${act.sourceId}`}
                    className="shrink-0 font-mono text-[11px] text-accent underline"
                  >
                    {act.sourceId}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Surface>
      )}

      {loading || !data ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}
          </div>
          <Skeleton className="h-72 w-full" />
        </div>
      ) : (
        <>
          {/* Compact 4-KPI strip */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Pending decisions', value: data.counts.pendingApprovals + data.counts.awaitingConnector, sub: `${data.counts.awaitingConnector} awaiting connector`, to: '/app/introductions' },
              { label: 'Active rooms', value: data.counts.activeRooms, sub: `${data.counts.completedIntros} completed total`, to: '/app/introductions' },
              { label: 'Standing intentions', value: data.counts.activeIntents, sub: `${data.counts.newMatches} new matches`, to: '/app/intentions' },
              { label: 'Supervised agents', value: data.counts.activeAgents, sub: 'Capped at Autonomy L3', to: '/app/agent' },
            ].map((kpi) => (
              <Link key={kpi.label} to={kpi.to} className="group block">
                <Surface padding="sm" className="space-y-1 transition-colors group-hover:border-line-strong">
                  <p className="text-xs text-ink-muted">{kpi.label}</p>
                  <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{kpi.value}</p>
                  <p className="text-[11px] text-ink-muted">{kpi.sub}</p>
                </Surface>
              </Link>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            {/* Primary column: Pending decisions + Active rooms + Chronicle */}
            <div className="space-y-6 lg:col-span-8">
              <Surface className="space-y-4">
                <div className="flex items-center justify-between gap-4 border-b border-line pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-ink">Decisions awaiting approval</h2>
                    <PrivacyBoundaryIndicator scope="blind" compact />
                  </div>
                  <Link to="/app/introductions" className="text-xs font-medium text-accent hover:underline">
                    View all →
                  </Link>
                </div>

                {data.pendingDecisions.length === 0 ? (
                  <p className="py-6 text-sm text-ink-muted">
                    No blind proposals are awaiting your decision right now.
                  </p>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.pendingDecisions.map((p) => (
                      <li key={p.id} className="flex flex-col gap-3 py-4 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0 space-y-1">
                          <MetaLine
                            items={[
                              `v${p.version}`,
                              p.sectorLabel,
                              p.regionLabel,
                              `Expires ${formatDate(p.expiresAt)}`,
                              p.isDemo && 'Demo',
                            ]}
                          />
                          <p className="text-sm font-semibold text-ink">{p.title}</p>
                          <p className="text-xs text-ink-secondary">{p.anonymizedHeadline}</p>
                          <StatusLine tone="warn" label={formatStateLabel(p.state)} />
                        </div>
                        <Link to={`/app/introductions/${p.id}`} className="shrink-0">
                          <Button size="sm" variant="primary">
                            <span>Review blind</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Button>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Surface>

              <Surface className="space-y-4">
                <div className="flex items-center justify-between gap-4 border-b border-line pb-3">
                  <h2 className="text-sm font-semibold text-ink">Active introduction rooms</h2>
                  <Link to="/app/introductions" className="text-xs font-medium text-accent hover:underline">
                    All introductions →
                  </Link>
                </div>
                {data.activeRooms.length === 0 ? (
                  <p className="py-4 text-sm text-ink-muted">No open introduction rooms yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.activeRooms.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-1 last:pb-1">
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-sm font-medium text-ink">{r.title}</p>
                          <MetaLine
                            items={[
                              r.sectorLabel,
                              r.regionLabel,
                              r.scheduledSlot ? `Scheduled: ${r.scheduledSlot}` : 'Awaiting meeting slot',
                            ]}
                          />
                        </div>
                        <Link to={`/app/introductions/${r.id}`}>
                          <Button size="sm" variant="secondary">Enter room</Button>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Surface>

              <Surface className="space-y-3">
                <div className="flex items-center justify-between gap-4 border-b border-line pb-3">
                  <h2 className="text-sm font-semibold text-ink">Recent agent activity</h2>
                  <Link to="/app/agent/activity" className="text-xs font-medium text-accent hover:underline">
                    Full chronicle →
                  </Link>
                </div>
                <AgentActivityChronicle tasks={data.recentTasks} />
              </Surface>
            </div>

            {/* Side rail: Top matches + Active objectives + Coverage */}
            <div className="space-y-6 lg:col-span-4">
              <Surface className="space-y-4">
                <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
                  <h2 className="text-sm font-semibold text-ink">Highest-alignment matches</h2>
                  <Link to="/app/matches" className="text-xs font-medium text-accent hover:underline">
                    Inspect →
                  </Link>
                </div>
                {data.topMatches.length === 0 ? (
                  <p className="text-xs text-ink-muted">Run discovery on an active intention to evaluate candidates.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.topMatches.map((m) => (
                      <li key={m.id} className="py-3.5 first:pt-0 last:pb-0 space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-mono text-lg font-semibold tabular-nums text-ink">
                            {m.compositeScore}
                          </span>
                          <span className="text-[11px] text-ink-muted">
                            {formatProvenance(m.provenanceTier)}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-xs leading-relaxed text-ink-secondary">
                          {m.anonymizedSummary}
                        </p>
                        <Link to={`/app/matches/${m.id}`} className="inline-block text-xs font-medium text-accent hover:underline">
                          Inspect 7 signals →
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Surface>

              <Surface className="space-y-4">
                <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
                  <h2 className="text-sm font-semibold text-ink">Active objectives</h2>
                  <Link to="/app/intentions" className="text-xs font-medium text-accent hover:underline">
                    Manage →
                  </Link>
                </div>
                {data.activeIntents.length === 0 ? (
                  <p className="text-xs text-ink-muted">No active intentions yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.activeIntents.map((intent) => (
                      <li key={intent.id} className="py-3 first:pt-0 last:pb-0">
                        <Link to={`/app/intentions/${intent.id}`} className="block group">
                          <p className="text-xs font-semibold text-ink group-hover:text-accent">
                            {intent.title}
                          </p>
                          <MetaLine items={[intent.category, `L${intent.autonomyLevel}`, intent.priority]} />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Surface>

              <Surface className="space-y-3">
                <h2 className="text-sm font-semibold text-ink">Authorized coverage</h2>
                {data.networkCoverage.length === 0 ? (
                  <p className="text-xs text-ink-muted">No authorized network records indexed yet.</p>
                ) : (
                  <div className="space-y-2.5">
                    {data.networkCoverage.map((row) => (
                      <div key={row.industry} className="flex items-center justify-between text-xs">
                        <span className="truncate text-ink-secondary">{row.industry}</span>
                        <span className="font-mono tabular-nums text-ink-muted">{row.count}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Surface>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
