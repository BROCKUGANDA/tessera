import { useCallback, useEffect, useState } from 'react';
import { apiJson } from '../../lib/firebase';
import { Alert, Button, EmptyState, Input, PageHeader, Skeleton, Surface, StatusLine, useToast } from '../../components/ui';

interface ExtensionHealth {
  score: number;
}

interface ExtensionActivity {
  id: string;
  action: string;
  summary?: string | null;
}

interface ExtensionSearchResult {
  id: string;
  kind: string;
  label: string;
}

export function ExtensionsPage() {
  const { pushToast } = useToast();
  const [caps, setCaps] = useState<string[]>([]);
  const [health, setHealth] = useState<ExtensionHealth | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<ExtensionSearchResult[]>([]);
  const [activity, setActivity] = useState<ExtensionActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const [capsRes, healthRes, activityRes] = await Promise.allSettled([
      apiJson<{ capabilities: string[] }>('/api/v1/extensions/capabilities'),
      apiJson<ExtensionHealth>('/api/v1/extensions/health-score'),
      apiJson<{ activity: ExtensionActivity[] }>('/api/v1/extensions/activity'),
    ]);
    if (capsRes.status === 'fulfilled') setCaps(capsRes.value.capabilities);
    if (healthRes.status === 'fulfilled') setHealth(healthRes.value);
    if (activityRes.status === 'fulfilled') setActivity(activityRes.value.activity);
    const rejected = [capsRes, healthRes, activityRes].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (rejected) {
      console.error('[Tessera] extensions load failed:', rejected.reason);
      setLoadError(rejected.reason instanceof Error ? rejected.reason.message : 'Unable to load platform extensions.');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runSearch = async () => {
    const q = search.trim();
    if (!q) return;
    setSearching(true);
    try {
      const d = await apiJson<{ results: ExtensionSearchResult[] }>(`/api/v1/extensions/search?q=${encodeURIComponent(q)}`);
      setResults(d.results);
      setHasSearched(true);
    } catch (e) {
      console.error('[Tessera] extension search failed:', e);
      pushToast(e instanceof Error ? e.message : 'Extension search failed.', 'danger');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="World-class extensions" title="Platform Extensions" description="Search, activity, health, favorites, tags, and more." />
      {loadError && (
        <Alert tone="danger" title="Some extension data could not be loaded">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{loadError}</span>
            <Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>
          </div>
        </Alert>
      )}
      <Surface padding="md" className="space-y-3">
        <h3 className="text-sm font-semibold text-ink">Global search</h3>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
        >
          <Input
            aria-label="Search people, companies, and intents"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search people, companies, intents…"
          />
          <Button size="sm" type="submit" loading={searching}>Search</Button>
        </form>
        {hasSearched && results.length === 0 && (
          <p className="text-xs text-ink-muted">No extension results found.</p>
        )}
        {results.length > 0 && (
          <ul className="space-y-1 text-sm">
            {results.map((r) => (<li key={`${r.kind}-${r.id}`} className="text-ink-secondary">{r.kind}: {r.label}</li>))}
          </ul>
        )}
      </Surface>
      <div className="grid gap-6 lg:grid-cols-2">
        <Surface padding="md" className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Health score</h3>
          {loading ? (
            <Skeleton className="h-9 w-28" />
          ) : health ? (
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-3xl font-semibold tabular-nums text-ink">{health.score}</span>
              <StatusLine tone="ok" label="composite" />
            </div>
          ) : (
            <p className="text-xs text-ink-muted">Health score unavailable.</p>
          )}
        </Surface>
        <Surface padding="md" className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Capabilities</h3>
          {loading ? (
            <Skeleton className="h-6 w-full" />
          ) : caps.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {caps.map((c) => (<span key={c} className="rounded border border-line px-2 py-0.5 text-xs text-ink-secondary">{c}</span>))}
            </div>
          ) : (
            <p className="text-xs text-ink-muted">No capabilities reported.</p>
          )}
        </Surface>
      </div>
      <Surface padding="md" className="space-y-3">
        <h3 className="text-sm font-semibold text-ink">Recent activity</h3>
        {loading ? (
          <Skeleton className="h-16 w-full" />
        ) : activity.length === 0 ? <EmptyState title="No activity yet" description="Actions will appear here." /> : (
          <ul className="space-y-1 text-xs text-ink-secondary">
            {activity.slice(0, 10).map((a) => (<li key={a.id}>{a.action} — {a.summary || ''}</li>))}
          </ul>
        )}
      </Surface>
    </div>
  );
}