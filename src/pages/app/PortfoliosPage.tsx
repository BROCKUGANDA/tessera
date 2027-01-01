import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiJson } from '../../lib/firebase';
import type {
  Portfolio,
  PortfolioCoverage,
  PortfolioItem,
  PortfolioItemType,
  PortfolioOptions,
} from '../../lib/types';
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

const ITEM_TYPES: Array<{ value: PortfolioItemType; label: string }> = [
  { value: 'person', label: 'Person' },
  { value: 'company', label: 'Company' },
  { value: 'opportunity', label: 'Opportunity' },
  { value: 'relationship', label: 'Relationship' },
];

const TYPE_LABEL: Record<PortfolioItemType, string> = {
  person: 'Person',
  company: 'Company',
  opportunity: 'Opportunity',
  relationship: 'Relationship',
};

const EMPTY_OPTIONS: PortfolioOptions = { people: [], companies: [], opportunities: [], relationships: [] };

export function PortfoliosPage() {
  const { pushToast } = useToast();
  const [portfolios, setPortfolios] = useState<Portfolio[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<PortfolioCoverage | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(false);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [items, setItems] = useState<PortfolioItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [options, setOptions] = useState<PortfolioOptions>(EMPTY_OPTIONS);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [itemType, setItemType] = useState<PortfolioItemType>('person');
  const [itemId, setItemId] = useState('');
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');

  // Stable loader: selection is updated functionally so changing the selected
  // portfolio does not recreate this callback and retrigger the mount effect
  // (the previous [selectedId] dependency caused a refetch + skeleton flash on
  // every selection and a double fetch on mount).
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<{ portfolios: Portfolio[] }>('/api/v1/portfolios');
      setPortfolios(res.portfolios);
      setSelectedId((current) => current ?? res.portfolios[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load portfolios.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadOptions = useCallback(async () => {
    try {
      const res = await apiJson<{ options: PortfolioOptions }>('/api/v1/portfolios/options');
      setOptions(res.options ?? EMPTY_OPTIONS);
    } catch {
      /* Picker options are optional; the add form still shows empty states. */
    }
  }, []);

  const loadCoverage = useCallback(
    async (id: string) => {
      setCoverageLoading(true);
      setCoverageError(null);
      try {
        const res = await apiJson<{ coverage: PortfolioCoverage }>(
          `/api/v1/portfolios/${encodeURIComponent(id)}/coverage`,
        );
        setCoverage(res.coverage);
      } catch (err) {
        setCoverage(null);
        setCoverageError(err instanceof Error ? err.message : 'Unable to compute coverage.');
      } finally {
        setCoverageLoading(false);
      }
    },
    [],
  );

  const loadItems = useCallback(async (id: string) => {
    setItemsLoading(true);
    try {
      const res = await apiJson<{ items: PortfolioItem[] }>(
        `/api/v1/portfolios/${encodeURIComponent(id)}/items`,
      );
      setItems(res.items);
    } catch {
      setItems([]);
    } finally {
      setItemsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadOptions();
  }, [load, loadOptions]);

  useEffect(() => {
    if (!selectedId) {
      setCoverage(null);
      setCoverageError(null);
      setItems([]);
      setEditing(false);
      return;
    }
    setEditing(false);
    void loadCoverage(selectedId);
    void loadItems(selectedId);
  }, [selectedId, loadCoverage, loadItems]);

  const selected = useMemo(() => portfolios.find((p) => p.id === selectedId) ?? null, [portfolios, selectedId]);

  const typeOptions = useMemo(() => {
    if (itemType === 'person') return options.people;
    if (itemType === 'company') return options.companies;
    if (itemType === 'opportunity') return options.opportunities;
    return options.relationships;
  }, [itemType, options]);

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
      const res = await apiJson<{ duplicate: boolean }>(
        `/api/v1/portfolios/${encodeURIComponent(selected.id)}/items`,
        {
          method: 'POST',
          body: JSON.stringify({ itemType, itemId }),
        },
      );
      pushToast(res.duplicate ? 'Item already in portfolio.' : 'Item added to portfolio.');
      setItemId('');
      await Promise.all([loadItems(selected.id), loadCoverage(selected.id)]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to add item.', 'danger');
    } finally {
      setBusy(null);
    }
  };

  const removeItem = async (item: PortfolioItem) => {
    if (!selected) return;
    setBusy(`remove-item:${item.id}`);
    try {
      await apiJson(
        `/api/v1/portfolios/${encodeURIComponent(selected.id)}/items/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' },
      );
      pushToast('Item removed.');
      await Promise.all([loadItems(selected.id), loadCoverage(selected.id)]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to remove item.', 'danger');
    } finally {
      setBusy(null);
    }
  };

  const startEdit = () => {
    if (!selected) return;
    setEditName(selected.name);
    setEditDescription(selected.description);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!selected) return;
    if (editName.trim().length < 2) {
      pushToast('Portfolio name must be at least 2 characters.', 'danger');
      return;
    }
    setBusy('rename');
    try {
      await apiJson(`/api/v1/portfolios/${encodeURIComponent(selected.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: editName.trim(), description: editDescription.trim() }),
      });
      pushToast('Portfolio updated.');
      setEditing(false);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update portfolio.', 'danger');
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
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    {editing ? (
                      <div className="space-y-2">
                        <Field label="Name">
                          <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
                        </Field>
                        <Field label="Description">
                          <Input value={editDescription} onChange={(e) => setEditDescription(e.target.value)} />
                        </Field>
                      </div>
                    ) : (
                      <>
                        <h2 className="text-sm font-semibold text-ink">{selected.name}</h2>
                        <p className="text-xs text-ink-muted">{selected.description || 'No description'}</p>
                      </>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {editing ? (
                      <>
                        <Button size="sm" variant="primary" loading={busy === 'rename'} onClick={() => void saveEdit()}>
                          Save
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={busy === 'rename'}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={startEdit}>
                        Rename
                      </Button>
                    )}
                    <Button size="sm" variant="secondary" onClick={() => void loadCoverage(selected.id)} loading={coverageLoading}>
                      Refresh
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-end gap-3 border-t border-line pt-3">
                  <Field label="Item type">
                    <Select
                      value={itemType}
                      onChange={(e) => {
                        setItemType(e.target.value as PortfolioItemType);
                        setItemId('');
                      }}
                    >
                      {ITEM_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Item">
                    <Select value={itemId} onChange={(e) => setItemId(e.target.value)}>
                      <option value="">{typeOptions.length === 0 ? 'No records available' : 'Select…'}</option>
                      {typeOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button size="sm" variant="primary" loading={busy === 'add'} onClick={() => void addItem()}>
                    Add item
                  </Button>
                </div>
              </Surface>

              <Surface padding="none">
                <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
                  <h3 className="text-sm font-semibold text-ink">Items ({items.length})</h3>
                  {itemsLoading ? <span className="text-[11px] text-ink-muted">Loading…</span> : null}
                </div>
                {itemsLoading ? (
                  <div className="p-4">
                    <Skeleton className="h-20 w-full" />
                  </div>
                ) : items.length === 0 ? (
                  <div className="p-4">
                    <EmptyState title="No items yet" description="Add people, companies, opportunities or relationships to this portfolio." />
                  </div>
                ) : (
                  <ul className="divide-y divide-line">
                    {items.map((item) => (
                      <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-sm text-ink">{item.label}</p>
                          <p className="truncate text-[11px] text-ink-muted">
                            <span className="font-medium">{TYPE_LABEL[item.itemType] ?? item.itemType}</span>
                            {item.secondary ? ` · ${item.secondary}` : ''}
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busy === `remove-item:${item.id}`}
                          onClick={() => void removeItem(item)}
                        >
                          Remove
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Surface>

              {coverageLoading && !coverage ? (
                <Skeleton className="h-64 w-full" />
              ) : coverageError && !coverage ? (
                <Surface className="space-y-3">
                  <Alert tone="danger">{coverageError}</Alert>
                  <Button size="sm" variant="secondary" onClick={() => void loadCoverage(selected.id)}>
                    Retry coverage
                  </Button>
                </Surface>
              ) : coverage ? (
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
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
