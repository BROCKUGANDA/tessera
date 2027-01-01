import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiJson } from '../../lib/firebase';
import type { Portfolio, PortfolioCoverage } from '../../lib/types';
import {
  Alert,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Surface,
  useToast,
} from '../../components/ui';

type Option = { id: string; label: string };

export function PortfoliosPage() {
  const { pushToast } = useToast();
  const [portfolios, setPortfolios] = useState<Portfolio[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<PortfolioCoverage | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [itemType, setItemType] = useState<'person' | 'opportunity'>('person');
  const [itemId, setItemId] = useState('');
  const [personOptions, setPersonOptions] = useState<Option[]>([]);
  const [opportunityOptions, setOpportunityOptions] = useState<Option[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<{ portfolios: Portfolio[] }>('/api/v1/portfolios');
      setPortfolios(res.portfolios);
      if (!selectedId && res.portfolios[0]) setSelectedId(res.portfolios[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load portfolios.');
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const loadCoverage = useCallback(async (id: string) => {
    setCoverageLoading(true);
    try {
      const res = await apiJson<{ coverage: PortfolioCoverage }>(`/api/v1/portfolios/${encodeURIComponent(id)}/coverage`);
      setCoverage(res.coverage);
    } catch (err) {
      setCoverage(null);
      pushToast(err instanceof Error ? err.message : 'Unable to compute coverage.', 'danger');
    } finally {
      setCoverageLoading(false);
    }
  }, [pushToast]);

  const loadOptions = useCallback(async () => {
    try {
      const [network, opportunities] = await Promise.all([
        apiJson<{ nodes: Array<{ id: string; label: string; nodeKind: string }> }>('/api/v1/network?mode=organizational'),
        apiJson<{ opportunities: Array<{ id: string; title: string }> }>('/api/v1/opportunities'),
      ]);
      setPersonOptions(
        network.nodes.filter((n) => n.nodeKind === 'person').map((n) => ({ id: n.id, label: n.label })),
      );
      setOpportunityOptions(opportunities.opportunities.map((o) => ({ id: o.id, label: o.title })));
    } catch {
      /* option lists are optional for the page */
    }
  }, []);

  useEffect(() => {
    void load();
    void loadOptions();
  }, [load, loadOptions]);

  useEffect(() => {
    if (selectedId) void loadCoverage(selectedId);
  }, [selectedId, loadCoverage]);

  const selected = useMemo(() => portfolios.find((p) => p.id === selectedId) ?? null, [portfolios, selectedId]);
  const options = itemType === 'person' ? personOptions : opportunityOptions;

  const createPortfolio = async () => {
    if (name.trim().length < 2) {
      pushToast('Enter a portfolio name.', 'danger');
      return;
    }
    setBusy('create');
    try {
      const res = await apiJson<{ portfolio: Portfolio }>('/api/v1/portfolios', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), description: description.trim() }),
      });
      setName('');
      setDescription('');
      pushToast('Portfolio created.');
      setSelectedId(res.portfolio.id);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create portfolio.', 'danger');
    } finally {
      setBusy(null);
    }
  };

  const removePortfolio = async (id: string) => {
    setBusy(`delete:${id}`);
    try {
      await apiJson(`/api/v1/portfolios/${encodeURIComponent(id)}`, { method: 'DELETE' });
      pushToast('Portfolio deleted.');
      if (selectedId === id) setSelectedId(null);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete portfolio.', 'danger');
    } finally {
      setBusy(null);
    }
  };

  const addItem = async () => {
    if (!selected || !itemId) {
      pushToast('Select an item to add.', 'danger');
      return;
    }
    setBusy('add');
    try {
      const res = await apiJson<{ duplicate: boolean }>(`/api/v1/portfolios/${encodeURIComponent(selected.id)}/items`, {
        method: 'POST',
        body: JSON.stringify({ itemType, itemId }),
      });
      pushToast(res.duplicate ? 'Item already in portfolio.' : 'Item added to portfolio.');
      setItemId('');
      await loadCoverage(selected.id);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to add item.', 'danger');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Relationship Manager"
        title="Portfolios & Coverage"
        description="Curate named portfolios of people, companies, opportunities and relationships, then measure sector coverage, warm-path reach and gaps against active objectives."
      />

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <div className="space-y-4">
          <Surface className="space-y-3">
            <h2 className="text-sm font-semibold text-ink">New portfolio</h2>
            <Field label="Name" required>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="European Climate Fund III" />
            </Field>
            <Field label="Description">
              <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Grid and storage coverage" />
            </Field>
            <Button size="sm" variant="primary" loading={busy === 'create'} onClick={() => void createPortfolio()}>
              Create portfolio
            </Button>
          </Surface>

          <Surface padding="none">
            {loading ? (
              <Skeleton className="h-32 w-full" />
            ) : portfolios.length === 0 ? (
              <EmptyState title="No portfolios yet" description="Create a portfolio to track coverage and connector reach." />
            ) : (
              <div className="divide-y divide-line">
                {portfolios.map((p) => (
                  <div key={p.id} className={`flex items-center justify-between gap-2 px-4 py-3 ${selectedId === p.id ? 'bg-surface-muted' : ''}`}>
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelectedId(p.id)}>
                      <p className="truncate text-sm font-medium text-ink">{p.name}</p>
                      <p className="truncate text-xs text-ink-muted">{p.description || p.status}</p>
                    </button>
                    <Button size="sm" variant="ghost" loading={busy === `delete:${p.id}`} onClick={() => void removePortfolio(p.id)}>
                      Delete
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Surface>
        </div>

        <div className="space-y-6">
          {!selected ? (
            <Surface>
              <EmptyState title="Select a portfolio" description="Choose or create a portfolio to view coverage and add items." />
            </Surface>
          ) : (
            <>
              <Surface className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-ink">{selected.name}</h2>
                    <p className="text-xs text-ink-muted">{selected.description || 'No description'}</p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => selected && void loadCoverage(selected.id)} loading={coverageLoading}>
                    Refresh coverage
                  </Button>
                </div>
                <div className="flex flex-wrap items-end gap-3 border-t border-line pt-3">
                  <Field label="Item type">
                    <Select value={itemType} onChange={(e) => { setItemType(e.target.value as 'person' | 'opportunity'); setItemId(''); }}>
                      <option value="person">Person</option>
                      <option value="opportunity">Opportunity</option>
                    </Select>
                  </Field>
                  <Field label="Item">
                    <Select value={itemId} onChange={(e) => setItemId(e.target.value)}>
                      <option value="">Select…</option>
                      {options.map((opt) => (
                        <option key={opt.id} value={opt.id}>{opt.label}</option>
                      ))}
                    </Select>
                  </Field>
                  <Button size="sm" variant="primary" loading={busy === 'add'} onClick={() => void addItem()}>
                    Add item
                  </Button>
                </div>
              </Surface>

              {coverageLoading || !coverage ? (
                <Skeleton className="h-64 w-full" />
              ) : (
                <div className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <Surface padding="sm" className="space-y-1">
                      <p className="text-xs text-ink-muted">Items</p>
                      <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{coverage.totalItems}</p>
                    </Surface>
                    <Surface padding="sm" className="space-y-1">
                      <p className="text-xs text-ink-muted">Warm paths</p>
                      <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{coverage.warmPaths.connected}</p>
                      <p className="text-[11px] text-ink-muted">{coverage.warmPaths.viaConnector} via connector · {coverage.warmPaths.none} none</p>
                    </Surface>
                    <Surface padding="sm" className="space-y-1">
                      <p className="text-xs text-ink-muted">Industries covered</p>
                      <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{coverage.industries.length}</p>
                    </Surface>
                    <Surface padding="sm" className="space-y-1">
                      <p className="text-xs text-ink-muted">Regions covered</p>
                      <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{coverage.regions.length}</p>
                    </Surface>
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    <Surface className="space-y-2">
                      <h3 className="text-sm font-semibold text-ink">Industries</h3>
                      {coverage.industries.length === 0 ? (
                        <p className="text-xs text-ink-muted">No industry data yet.</p>
                      ) : (
                        <ul className="divide-y divide-line text-xs">
                          {coverage.industries.map((row) => (
                            <li key={row.value} className="flex justify-between py-2">
                              <span className="text-ink">{row.value}</span>
                              <span className="font-mono tabular-nums text-ink-muted">{row.count}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Surface>
                    <Surface className="space-y-2">
                      <h3 className="text-sm font-semibold text-ink">Regions</h3>
                      {coverage.regions.length === 0 ? (
                        <p className="text-xs text-ink-muted">No region data yet.</p>
                      ) : (
                        <ul className="divide-y divide-line text-xs">
                          {coverage.regions.map((row) => (
                            <li key={row.value} className="flex justify-between py-2">
                              <span className="text-ink">{row.value}</span>
                              <span className="font-mono tabular-nums text-ink-muted">{row.count}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Surface>
                  </div>

                  <Surface className="space-y-2">
                    <h3 className="text-sm font-semibold text-ink">Gaps against active objectives</h3>
                    {coverage.gapAnalysis.length === 0 ? (
                      <p className="text-xs text-ink-muted">No active objectives to compare.</p>
                    ) : (
                      <div className="divide-y divide-line text-xs">
                        {coverage.gapAnalysis.map((gap) => (
                          <div key={gap.intentId} className="space-y-1 py-2">
                            <p className="text-sm font-medium text-ink">{gap.title}</p>
                            <p className="text-ink-muted">
                              Missing industries: {gap.missingIndustries.length ? gap.missingIndustries.join(', ') : 'none'} · Missing regions: {gap.missingRegions.length ? gap.missingRegions.join(', ') : 'none'}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </Surface>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
