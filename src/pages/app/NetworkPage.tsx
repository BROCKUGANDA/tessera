import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, EyeOff, Search } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import type { NetworkEdge, NetworkInsight, NetworkNode } from '../../lib/types';
import { formatDate, formatProvenance } from '../../lib/format';
import { VISIBILITY_TIER_INFO } from '../../domain/policyEngine';
import {
  Alert,
  AvatarMonogram,
  Button,
  Drawer,
  Input,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Skeleton,
  Surface,
  useToast,
} from '../../components/ui';
import { RelationshipOrbit } from '../../components/signature/RelationshipOrbit';
import { RelationshipPathExplorer, TrustProvenancePanel } from '../../components/signature';

const MODES = [
  { value: 'individual', label: 'Individual' },
  { value: 'organizational', label: 'Organizational' },
  { value: 'team', label: 'Team' },
  { value: 'opportunity', label: 'Opportunity' },
  { value: 'intro_path', label: 'Intro paths' },
  { value: 'development', label: 'All scopes' },
];

interface PathStep {
  id: string;
  label: string;
  title: string;
  role: string;
  approvalRequired: boolean;
}

export function NetworkPage() {
  const { id: paramId } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [mode, setMode] = useState('individual');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nodes, setNodes] = useState<NetworkNode[]>([]);
  const [edges, setEdges] = useState<NetworkEdge[]>([]);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [selected, setSelected] = useState<NetworkNode | null>(null);
  const [path, setPath] = useState<PathStep[]>([]);
  const [alternatives, setAlternatives] = useState<PathStep[][]>([]);
  const [insights, setInsights] = useState<NetworkInsight | null>(null);
  const [loadingPath, setLoadingPath] = useState(false);
  const [proposing, setProposing] = useState(false);

  const loadReqRef = useRef(0);
  const loadGraph = useCallback(async () => {
    const reqId = ++loadReqRef.current;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ mode });
      if (query.trim()) qs.set('q', query.trim());
      const data = await apiJson<{
        nodes: NetworkNode[];
        edges: NetworkEdge[];
        hiddenPrivateCount: number;
      }>(`/api/v1/network?${qs.toString()}`);
      if (loadReqRef.current !== reqId) return;
      setNodes(data.nodes);
      setEdges(data.edges);
      setHiddenCount(data.hiddenPrivateCount);
      if (paramId) {
        const match = data.nodes.find((n) => n.id === paramId);
        if (match) setSelected(match);
      }
    } catch (err) {
      if (loadReqRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Unable to load relationship graph.');
    } finally {
      if (loadReqRef.current === reqId) setLoading(false);
    }
  }, [mode, query, paramId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadGraph(), 180);
    return () => window.clearTimeout(timer);
  }, [loadGraph]);

  useEffect(() => {
    if (!selected || selected.isSelf) {
      setPath([]);
      setAlternatives([]);
      return;
    }
    let cancelled = false;
    setLoadingPath(true);
    apiJson<{ path: PathStep[]; alternatives?: PathStep[][] }>(`/api/v1/network/paths/${encodeURIComponent(selected.id)}`)
      .then((res) => {
        if (!cancelled) {
          setPath(res.path);
          setAlternatives(res.alternatives ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPath([]);
          setAlternatives([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPath(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  useEffect(() => {
    let cancelled = false;
    apiJson<NetworkInsight>('/api/v1/network/insights')
      .then((res) => {
        if (!cancelled) setInsights(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePropose = async (node: NetworkNode) => {
    setProposing(true);
    try {
      const res = await apiJson<{ introduction: { id: string } }>('/api/v1/introductions', {
        method: 'POST',
        body: JSON.stringify({
          personId: node.id,
          requiresConnector: path.length > 2,
        }),
      });
      pushToast('Blind introduction proposal v1 prepared.');
      navigate(`/app/introductions/${res.introduction.id}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create proposal.', 'danger');
    } finally {
      setProposing(false);
    }
  };

  const modeLabel = MODES.find((m) => m.value === mode)?.label ?? 'Individual';

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Relationship Intelligence"
        title="Network Orbit"
        description="Inspect authorized relationships across six perspectives. Private colleague contacts and never-match records are excluded server-side."
      />

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <SegmentedControl items={MODES} value={mode} onChange={setMode} />
        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by name, sector, company…"
            className="pl-9"
            aria-label="Filter network nodes"
          />
        </div>
      </div>

      {hiddenCount > 0 && (
        <p className="inline-flex items-center gap-2 text-xs text-ink-muted">
          <EyeOff className="h-3.5 w-3.5 text-tone-blind shrink-0" />
          <span>
            {hiddenCount} private or never-match record{hiddenCount === 1 ? '' : 's'} withheld from
            this workspace by server-side privacy boundary.
          </span>
        </p>
      )}

      {error && <Alert tone="danger">{error}</Alert>}

      {insights && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Top connectors</h2>
            {insights.topConnectors.length === 0 ? (
              <p className="text-xs text-ink-muted">No multi-hop connector paths yet.</p>
            ) : (
              <ul className="divide-y divide-line text-xs">
                {insights.topConnectors.slice(0, 5).map((c) => (
                  <li key={c.personId} className="flex items-center justify-between py-2">
                    <span className="text-ink">{c.label}</span>
                    <span className="font-mono tabular-nums text-ink-muted">{c.pathsThrough} paths · {c.totalScore.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Surface>
          <Surface className="space-y-2">
            <h2 className="text-sm font-semibold text-ink">Relationship health</h2>
            <p className="text-xs text-ink-secondary">
              Warm {insights.health.warm} · Steady {insights.health.steady} · Cooling {insights.health.cooling} · Dormant {insights.health.dormant}
            </p>
            <h3 className="pt-2 text-xs font-semibold text-ink">Centrality leaders</h3>
            <ul className="divide-y divide-line text-xs">
              {insights.centrality.slice(0, 5).map((c) => (
                <li key={c.personId} className="flex items-center justify-between py-2">
                  <span className="text-ink">{c.label}</span>
                  <span className="font-mono tabular-nums text-ink-muted">PR {c.pagerank.toFixed(3)} · deg {c.degree}</span>
                </li>
              ))}
            </ul>
          </Surface>
        </div>
      )}

      {loading ? (
        <Skeleton className="h-[520px] w-full" />
      ) : (
        <RelationshipOrbit
          nodes={nodes}
          edges={edges}
          selectedId={selected?.id ?? null}
          onSelect={(n) => setSelected(n)}
          highlightedPathIds={path.map((p) => p.id)}
          modeLabel={`${modeLabel} perspective`}
        />
      )}

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected?.label || ''}
        subtitle={selected ? [selected.title, selected.company].filter(Boolean).join(' · ') : ''}
      >
        {selected && (
          <div className="space-y-6">
            <div className="flex items-center gap-3.5">
              <AvatarMonogram label={selected.label} size="lg" />
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-semibold text-ink">{selected.label}</p>
                <MetaLine
                  items={[
                    selected.industry,
                    selected.region,
                    selected.isSelf ? 'Origin' : `${selected.hop}-hop`,
                    selected.isDemo && 'Demo record',
                  ]}
                />
              </div>
            </div>

            <TrustProvenancePanel
              provenanceTier={selected.verificationStatus}
              source={selected.source}
              scopeLabel={VISIBILITY_TIER_INFO[selected.visibilityScope]?.label ?? selected.visibilityScope}
            />

            {selected.expertise.length > 0 && (
              <div className="space-y-1.5 border-t border-line pt-4">
                <h3 className="text-xs font-semibold text-ink">Declared expertise</h3>
                <p className="text-xs leading-relaxed text-ink-secondary">
                  {selected.expertise.join(' · ')}
                </p>
              </div>
            )}

            <div className="space-y-1 text-xs text-ink-muted">
              <p>Last confirmed: {formatDate(selected.lastConfirmedAt)}</p>
              <p>Provenance status: {formatProvenance(selected.verificationStatus)}</p>
            </div>

            {!selected.isSelf && (
              <div className="space-y-3 border-t border-line pt-4">
                <h3 className="text-xs font-semibold text-ink">Strongest authorized path</h3>
                <RelationshipPathExplorer path={path} loading={loadingPath} />
                {alternatives.length > 0 && (
                  <div className="space-y-2 border-t border-line pt-3">
                    <p className="text-xs font-semibold text-ink">Alternative paths</p>
                    {alternatives.map((alt, idx) => (
                      <p key={idx} className="text-[11px] leading-relaxed text-ink-muted">
                        {alt.map((step) => step.label).join(' → ')}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!selected.isSelf && selected.nodeKind === 'person' && (
              <div className="border-t border-line pt-4">
                <Button
                  variant="primary"
                  className="w-full"
                  loading={proposing}
                  onClick={() => handlePropose(selected)}
                >
                  <span>
                    {path.length > 2 ? 'Request connector-gated intro' : 'Propose blind introduction'}
                  </span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
                <p className="mt-2 text-[11px] leading-relaxed text-ink-muted">
                  Prepares a version-1 blind proposal. No message is sent automatically without explicit approval.
                </p>
              </div>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}
