import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Play, Search } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import type { DiscoverItem, DiscoveryRun, IntentRecord } from '../../lib/types';
import { formatDate, formatDiscoveryMode, formatProvenance } from '../../lib/format';
import {
  Alert,
  AvatarMonogram,
  Button,
  EmptyState,
  Input,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  Surface,
  useToast,
} from '../../components/ui';
import { PrivacyBoundaryIndicator } from '../../components/signature';

const DISCOVERY_MODES = [
  'intent',
  'relationship',
  'internal_network',
  'federated',
  'event_ecosystem',
  'serendipity',
  'offer_reciprocal',
].map((value) => ({ value, label: formatDiscoveryMode(value) }));

export function DiscoverPage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [mode, setMode] = useState('intent');
  const [q, setQ] = useState('');
  const [industry, setIndustry] = useState('');
  const [region, setRegion] = useState('');
  const [results, setResults] = useState<DiscoverItem[]>([]);
  const [runs, setRuns] = useState<DiscoveryRun[]>([]);
  const [intents, setIntents] = useState<IntentRecord[]>([]);
  const [selectedIntentId, setSelectedIntentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [proposingId, setProposingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [intentsError, setIntentsError] = useState<string | null>(null);
  const loadIntents = useCallback(async () => {
    setIntentsError(null);
    try {
      const res = await apiJson<{ intents: IntentRecord[] }>('/api/v1/intents');
      const active = (res.intents ?? []).filter((i) => i.status === 'active');
      setIntents(active);
      if (active[0]) setSelectedIntentId((prev) => prev || active[0].id);
    } catch (e) {
      console.error('[Tessera] intent load failed:', e);
      setIntentsError(e instanceof Error ? e.message : 'Unable to load intentions.');
    }
  }, []);

  useEffect(() => {
    void loadIntents();
  }, [loadIntents]);

  const loadReqRef = useRef(0);
  const load = useCallback(async () => {
    const reqId = ++loadReqRef.current;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ mode });
      if (q.trim()) qs.set('q', q.trim());
      if (industry.trim()) qs.set('industry', industry.trim());
      if (region.trim()) qs.set('region', region.trim());
      const res = await apiJson<{ results: DiscoverItem[]; recentRuns: DiscoveryRun[] }>(
        `/api/v1/discover?${qs.toString()}`,
      );
      // Ignore stale responses from superseded param changes so an older, slower
      // request can never overwrite a newer result set.
      if (loadReqRef.current !== reqId) return;
      setResults(res.results);
      setRuns(res.recentRuns);
    } catch (err) {
      if (loadReqRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Unable to query discovery.');
    } finally {
      if (loadReqRef.current === reqId) setLoading(false);
    }
  }, [mode, q, industry, region]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);

  const handleRun = async () => {
    if (!selectedIntentId) {
      pushToast('Create an active intention first.', 'info');
      return;
    }
    setRunning(true);
    try {
      const res = await apiJson<{ candidatesFound: number; suppressedCount: number }>('/api/v1/discover/run', {
        method: 'POST',
        body: JSON.stringify({ intentId: selectedIntentId, mode }),
      });
      pushToast(`Scored ${res.candidatesFound} eligible matches (${res.suppressedCount} suppressed by policy).`);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Discovery run failed.', 'danger');
    } finally {
      setRunning(false);
    }
  };

  const handlePropose = async (personId: string) => {
    setProposingId(personId);
    try {
      const res = await apiJson<{ introduction: { id: string } }>('/api/v1/introductions', {
        method: 'POST',
        body: JSON.stringify({ personId }),
      });
      pushToast('Blind introduction proposal v1 prepared.');
      navigate(`/app/introductions/${res.introduction.id}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create proposal.', 'danger');
    } finally {
      setProposingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Private Discovery"
        title="Discover"
        description="Explore authorized records across seven discovery lenses. Non-direct external candidates stay anonymized until mutual approval."
      />

      {/* Run engine against intent */}
      <Surface padding="sm" className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
          <label htmlFor="discover-intent-select" className="text-xs font-medium text-ink-secondary whitespace-nowrap">
            Evaluate against intention:
          </label>
          <Select
            id="discover-intent-select"
            value={selectedIntentId}
            onChange={(e) => setSelectedIntentId(e.target.value)}
            className="sm:max-w-md"
          >
            {intents.length === 0 ? (
              <option value="">{intentsError ? 'Intentions failed to load' : 'No active intentions'}</option>
            ) : (
              intents.map((i) => (
                <option key={i.id} value={i.id}>{i.title}</option>
              ))
            )}
          </Select>
          {intentsError && (
            <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
              <span role="alert">{intentsError}</span>
              <Button variant="secondary" size="sm" onClick={() => void loadIntents()}>Retry</Button>
            </span>
          )}
        </div>
        <Button variant="primary" size="sm" loading={running} disabled={!selectedIntentId} onClick={handleRun}>
          <Play className="h-3.5 w-3.5" />
          <span>Run hybrid scoring</span>
        </Button>
      </Surface>

      <SegmentedControl items={DISCOVERY_MODES} value={mode} onChange={setMode} />

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search descriptor, expertise, or region…"
            className="pl-9"
            aria-label="Search discovery"
          />
        </div>
        <Input
          value={industry}
          onChange={(e) => setIndustry(e.target.value)}
          placeholder="Filter by industry (e.g., Climate Tech)…"
          aria-label="Filter by industry"
        />
        <Input
          value={region}
          onChange={(e) => setRegion(e.target.value)}
          placeholder="Filter by region (e.g., Nordics)…"
          aria-label="Filter by region"
        />
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <Skeleton className="h-72 w-full" />
      ) : results.length === 0 ? (
        <EmptyState
          title="No candidates match these filters"
          description="Try broadening your search, switching discovery modes, or confirming that exclusions are not filtering out this sector."
        />
      ) : (
        <Surface padding="none" className="divide-y divide-line">
          {results.map((item) => (
            <div key={item.id} className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex min-w-0 items-start gap-3.5">
                <AvatarMonogram label={item.displayLabel} blind={!item.isIdentityVisible} />
                <div className="min-w-0 space-y-1">
                  <MetaLine
                    items={[
                      item.industry,
                      item.region,
                      item.seniority,
                      formatProvenance(item.verificationStatus),
                      item.isFederated ? `Federated · ${item.federatedNetworkName || 'External'}` : null,
                      item.isDemo && 'Demo',
                    ]}
                  />
                  <h2 className="text-sm font-semibold text-ink">{item.displayLabel}</h2>
                  <p className="text-xs text-ink-muted">{item.organizationLabel}</p>
                  {item.expertise.length > 0 && (
                    <p className="text-xs text-ink-secondary">{item.expertise.slice(0, 4).join(' · ')}</p>
                  )}
                  <PrivacyBoundaryIndicator scope={item.isIdentityVisible ? 'organization' : 'blind'} compact />
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {item.nodeKind === 'person' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={proposingId === item.id}
                    onClick={() => handlePropose(item.id)}
                  >
                    <span>Propose intro</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          ))}
        </Surface>
      )}

      {runs.length > 0 && (
        <Surface className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">
            Recent discovery runs
          </h2>
          <div className="divide-y divide-line text-xs">
            {runs.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="text-ink-secondary">
                  <strong className="font-medium text-ink">{r.queryText}</strong> · {formatDiscoveryMode(r.mode)}
                </span>
                <MetaLine
                  mono
                  items={[
                    `${r.candidatesFound} matched`,
                    `${r.suppressedCount} suppressed`,
                    formatDate(r.createdAt),
                  ]}
                />
              </div>
            ))}
          </div>
        </Surface>
      )}
    </div>
  );
}
