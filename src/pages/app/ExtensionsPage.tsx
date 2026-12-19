import { useEffect, useState } from 'react';
import { apiJson } from '../../lib/firebase';
import { Button, EmptyState, PageHeader, Surface } from '../../components/ui';
import { StatusLine } from '../../components/ui';

export function ExtensionsPage() {
  const [caps, setCaps] = useState<string[]>([]);
  const [health, setHealth] = useState<any>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [activity, setActivity] = useState<any[]>([]);

  useEffect(() => {
    const load = async () => {
      try {
        const caps = await apiJson<{ capabilities: string[] }>('/api/v1/extensions/capabilities');
        setCaps(caps.capabilities);
      } catch (e) {
        console.error('[Tessera] capabilities load failed:', e);
      }
      try {
        const healthScore = await apiJson<any>('/api/v1/extensions/health-score');
        setHealth(healthScore);
      } catch (e) {
        console.error('[Tessera] health score load failed:', e);
      }
      try {
        const activity = await apiJson<{ activity: any[] }>('/api/v1/extensions/activity');
        setActivity(activity.activity);
      } catch (e) {
        console.error('[Tessera] activity load failed:', e);
      }
    };
    load();
  }, []);

  const runSearch = async () => {
    if (!search.trim()) return;
    try {
      const d = await apiJson<{ results: any[] }>(`/api/v1/extensions/search?q=${encodeURIComponent(search)}`);
      setResults(d.results);
    } catch (e) {
      console.error('[Tessera] extension search failed:', e);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="World-class extensions" title="Platform Extensions" description="Search, activity, health, favorites, tags, and more." />
      <Surface padding="md" className="space-y-3">
        <h3 className="text-sm font-semibold text-ink">Global search</h3>
        <div className="flex gap-2">
          <input className="flex-1 rounded border border-line bg-surface px-3 py-2 text-sm" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search people, companies, intents…" />
          <Button size="sm" onClick={runSearch}>Search</Button>
        </div>
        {results.length > 0 && (
          <ul className="space-y-1 text-sm">
            {results.map((r) => (<li key={r.id} className="text-ink-secondary">{r.kind}: {r.label}</li>))}
          </ul>
        )}
      </Surface>
      <div className="grid gap-6 lg:grid-cols-2">
        <Surface padding="md" className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Health score</h3>
          {health ? (
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-3xl font-semibold tabular-nums text-ink">{health.score}</span>
              <StatusLine tone="ok" label="composite" />
            </div>
          ) : <p className="text-xs text-ink-muted">Loading…</p>}
        </Surface>
        <Surface padding="md" className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Capabilities</h3>
          <div className="flex flex-wrap gap-1.5">
            {caps.map((c) => (<span key={c} className="rounded border border-line px-2 py-0.5 text-xs text-ink-secondary">{c}</span>))}
          </div>
        </Surface>
      </div>
      <Surface padding="md" className="space-y-3">
        <h3 className="text-sm font-semibold text-ink">Recent activity</h3>
        {activity.length === 0 ? <EmptyState title="No activity yet" description="Actions will appear here." /> : (
          <ul className="space-y-1 text-xs text-ink-secondary">
            {activity.slice(0, 10).map((a: any) => (<li key={a.id}>{a.action} — {a.summary || ''}</li>))}
          </ul>
        )}
      </Surface>
    </div>
  );
}