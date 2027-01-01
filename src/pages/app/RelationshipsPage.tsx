import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowUpDown, Columns3, List, Plus, Trash2 } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import type { OpportunityRecord, RelationshipRecord } from '../../lib/types';
import { formatCategory, formatDate, formatDateTime, formatProvenance, formatUsd } from '../../lib/format';
import { summarizeOpportunityPipeline } from '../../domain/billingAndTools';
import {
  Alert,
  AvatarMonogram,
  Button,
  Dialog,
  Drawer,
  EmptyState,
  Field,
  Input,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  StatusLine,
  Surface,
  Textarea,
  useToast,
} from '../../components/ui';

interface RelationshipHealth {
  score: number;
  band: string;
  notesCount: number;
}

interface TouchpointNote {
  id: string;
  interactionType: 'meeting' | 'call' | 'email' | 'dinner' | 'intro' | 'note';
  content: string;
  occurredAt: string;
}

const CATEGORIES = [
  { value: 'all', label: 'All' },
  { value: 'investor', label: 'Investor' },
  { value: 'partnership', label: 'Partnership' },
  { value: 'recruiting', label: 'Recruiting' },
  { value: 'research', label: 'Research' },
  { value: 'advisory', label: 'Advisory' },
];

const STAGES: Array<{ value: OpportunityRecord['stage']; label: string }> = [
  { value: 'exploring', label: 'Exploring' },
  { value: 'meeting_held', label: 'Meeting held' },
  { value: 'diligence', label: 'Diligence' },
  { value: 'active_collaboration', label: 'Active collaboration' },
  { value: 'archived', label: 'Archived' },
];

export function RelationshipsPage({ mode }: { mode: 'relationships' | 'opportunities' }) {
  const { id: paramId } = useParams();
  const { pushToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [relationships, setRelationships] = useState<RelationshipRecord[]>([]);
  const [relationshipsTruncated, setRelationshipsTruncated] = useState(false);
  const [loadingMoreRelationships, setLoadingMoreRelationships] = useState(false);
  const [healthMap, setHealthMap] = useState<Record<string, RelationshipHealth>>({});
  const [opportunities, setOpportunities] = useState<OpportunityRecord[]>([]);
  const [category, setCategory] = useState('all');

  const [selectedRel, setSelectedRel] = useState<RelationshipRecord | null>(null);
  const [relNote, setRelNote] = useState('');
  const [savingRel, setSavingRel] = useState(false);
  const [touchpoints, setTouchpoints] = useState<TouchpointNote[]>([]);
  const [tpType, setTpType] = useState<TouchpointNote['interactionType']>('note');
  const [tpContent, setTpContent] = useState('');
  const [savingTp, setSavingTp] = useState(false);

  const [selectedOpp, setSelectedOpp] = useState<OpportunityRecord | null>(null);
  const [oppTitle, setOppTitle] = useState('');
  const [oppCategory, setOppCategory] = useState<OpportunityRecord['category']>('partnership');
  const [oppStage, setOppStage] = useState<OpportunityRecord['stage']>('exploring');
  const [oppValueUsd, setOppValueUsd] = useState('');
  const [oppFollowUp, setOppFollowUp] = useState('');
  const [oppNext, setOppNext] = useState('');
  const [oppNotes, setOppNotes] = useState('');
  const [savingOpp, setSavingOpp] = useState(false);
  const [deletingOpp, setDeletingOpp] = useState(false);

  const [viewMode, setViewMode] = useState<'board' | 'list'>(() => {
    try {
      return window.localStorage.getItem('tessera.opps.view') === 'list' ? 'list' : 'board';
    } catch {
      return 'board';
    }
  });
  const [showArchived, setShowArchived] = useState(false);
  const [sortBy, setSortBy] = useState<'updated' | 'value_desc' | 'value_asc'>('updated');
  const [draggedOppId, setDraggedOppId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<OpportunityRecord['stage'] | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState<OpportunityRecord['category']>('partnership');
  const [newCounterparty, setNewCounterparty] = useState('');
  const [newCompany, setNewCompany] = useState('');
  const [newValueUsd, setNewValueUsd] = useState('');
  const [newFollowUp, setNewFollowUp] = useState('');
  const [newNext, setNewNext] = useState('');
  const [creating, setCreating] = useState(false);

  const loadReqRef = useRef(0);
  const loadData = useCallback(async () => {
    const reqId = ++loadReqRef.current;
    setLoading(true);
    setError(null);
    try {
      if (mode === 'relationships') {
        const [res, hRes] = await Promise.all([
          apiJson<{ relationships: RelationshipRecord[]; truncated?: boolean }>('/api/v1/relationships'),
          apiJson<{ health: Record<string, RelationshipHealth> }>('/api/v1/relationships/health').catch(() => ({ health: {} })),
        ]);
        if (loadReqRef.current !== reqId) return;
        setRelationships(res.relationships);
        setRelationshipsTruncated(Boolean(res.truncated));
        setHealthMap(hRes.health);
      } else {
        const res = await apiJson<{ opportunities: OpportunityRecord[] }>('/api/v1/opportunities');
        if (loadReqRef.current !== reqId) return;
        setOpportunities(res.opportunities);
      }
    } catch (err) {
      if (loadReqRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Unable to load records.');
    } finally {
      if (loadReqRef.current === reqId) setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadMoreRelationships = async () => {
    if (loadingMoreRelationships || !relationshipsTruncated) return;
    setLoadingMoreRelationships(true);
    try {
      const res = await apiJson<{ relationships: RelationshipRecord[]; truncated?: boolean }>(
        `/api/v1/relationships?limit=100&offset=${relationships.length}`,
      );
      setRelationships((prev) => {
        const seen = new Set(prev.map((row) => row.id));
        return [...prev, ...res.relationships.filter((row) => !seen.has(row.id))];
      });
      setRelationshipsTruncated(Boolean(res.truncated));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load more relationships.', 'danger');
    } finally {
      setLoadingMoreRelationships(false);
    }
  };

  const handleSaveRel = async () => {
    if (!selectedRel) return;
    setSavingRel(true);
    try {
      await apiJson(`/api/v1/relationships/${selectedRel.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ privateNote: relNote, userAuthorized: true }),
      });
      pushToast('Relationship note saved.');
      setSelectedRel(null);
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save relationship.', 'danger');
    } finally {
      setSavingRel(false);
    }
  };

  const openRelDrawer = async (r: RelationshipRecord) => {
    setSelectedRel(r);
    setRelNote(r.privateNote || '');
    setTouchpoints([]);
    try {
      const res = await apiJson<{ notes: TouchpointNote[] }>(`/api/v1/relationships/${r.id}/notes`);
      setTouchpoints(res.notes);
    } catch {
      setTouchpoints([]);
    }
  };

  const handleAddTouchpoint = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRel || !tpContent.trim()) return;
    setSavingTp(true);
    try {
      const res = await apiJson<{ note: TouchpointNote }>(`/api/v1/relationships/${selectedRel.id}/notes`, {
        method: 'POST',
        body: JSON.stringify({ interactionType: tpType, content: tpContent.trim() }),
      });
      setTouchpoints((prev) => [res.note, ...prev]);
      setTpContent('');
      pushToast('Touchpoint logged.', 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save touchpoint.', 'danger');
    } finally {
      setSavingTp(false);
    }
  };

  const handleDeleteTouchpoint = async (noteId: string) => {
    try {
      await apiJson(`/api/v1/relationships/notes/${noteId}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete touchpoint.', 'danger');
      return;
    }
    setTouchpoints((prev) => prev.filter((n) => n.id !== noteId));
  };

  const parseOptionalUsd = (raw: string): number | null => {
    const cleaned = raw.replace(/[^0-9]/g, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? Math.min(1_000_000_000, Math.round(n)) : null;
  };

  const changeViewMode = (next: 'board' | 'list') => {
    setViewMode(next);
    try {
      window.localStorage.setItem('tessera.opps.view', next);
    } catch {
      // Ignore storage errors in restricted contexts
    }
  };

  const openOppDrawer = (opp: OpportunityRecord) => {
    setSelectedOpp(opp);
    setOppTitle(opp.title);
    setOppCategory(opp.category);
    setOppStage(opp.stage);
    setOppValueUsd(typeof opp.estimatedValueUsd === 'number' ? String(opp.estimatedValueUsd) : '');
    setOppFollowUp(opp.followUpDate ? opp.followUpDate.slice(0, 10) : '');
    setOppNext(opp.nextStep || '');
    setOppNotes(opp.privateNotes || '');
  };

  // Deep links (/app/opportunities/:id, /app/relationships/:id) open the matching drawer.
  useEffect(() => {
    if (!paramId) return;
    if (mode === 'opportunities') {
      const opp = opportunities.find((o) => o.id === paramId);
      if (opp) openOppDrawer(opp);
    } else {
      const rel = relationships.find((r) => r.id === paramId);
      if (rel) void openRelDrawer(rel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramId, mode, opportunities, relationships]);

  const handleCreateOpp = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      await apiJson('/api/v1/opportunities', {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle,
          category: newCategory,
          counterpartyLabel: newCounterparty,
          companyName: newCompany,
          estimatedValueUsd: parseOptionalUsd(newValueUsd),
          followUpDate: newFollowUp ? `${newFollowUp}T09:00:00Z` : null,
          nextStep: newNext,
        }),
      });
      pushToast('Opportunity created.');
      setCreateOpen(false);
      setNewTitle('');
      setNewCounterparty('');
      setNewCompany('');
      setNewValueUsd('');
      setNewFollowUp('');
      setNewNext('');
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create opportunity.', 'danger');
    } finally {
      setCreating(false);
    }
  };

  const handleSaveOpp = async () => {
    if (!selectedOpp) return;
    setSavingOpp(true);
    try {
      await apiJson(`/api/v1/opportunities/${selectedOpp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: oppTitle.trim() || selectedOpp.title,
          category: oppCategory,
          stage: oppStage,
          estimatedValueUsd: parseOptionalUsd(oppValueUsd),
          followUpDate: oppFollowUp ? `${oppFollowUp}T09:00:00Z` : null,
          nextStep: oppNext,
          privateNotes: oppNotes,
        }),
      });
      pushToast('Opportunity updated.');
      setSelectedOpp(null);
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update opportunity.', 'danger');
    } finally {
      setSavingOpp(false);
    }
  };

  const handleQuickStageChange = async (opp: OpportunityRecord, nextStage: OpportunityRecord['stage']) => {
    if (opp.stage === nextStage) return;
    const previous = opportunities;
    setOpportunities((prev) => prev.map((o) => (o.id === opp.id ? { ...o, stage: nextStage } : o)));
    try {
      const res = await apiJson<{ opportunity: OpportunityRecord }>(`/api/v1/opportunities/${opp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ stage: nextStage }),
      });
      setOpportunities((prev) => prev.map((o) => (o.id === opp.id ? res.opportunity : o)));
      const label = STAGES.find((s) => s.value === nextStage)?.label ?? nextStage;
      pushToast(`Moved “${opp.title}” to ${label}.`, 'ok');
    } catch (err) {
      setOpportunities(previous);
      pushToast(err instanceof Error ? err.message : 'Unable to move opportunity.', 'danger');
    }
  };

  const handleDeleteOpp = async () => {
    if (!selectedOpp) return;
    setDeletingOpp(true);
    try {
      await apiJson(`/api/v1/opportunities/${selectedOpp.id}`, { method: 'DELETE' });
      pushToast('Opportunity removed.', 'info');
      setSelectedOpp(null);
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete opportunity.', 'danger');
    } finally {
      setDeletingOpp(false);
    }
  };

  const filteredOpps = useMemo(
    () => (category === 'all' ? opportunities : opportunities.filter((o) => o.category === category)),
    [opportunities, category],
  );

  const pipelineSummary = useMemo(() => summarizeOpportunityPipeline(filteredOpps), [filteredOpps]);

  const sortedOpps = useMemo(() => {
    const base = showArchived ? filteredOpps : filteredOpps.filter((o) => o.stage !== 'archived');
    if (sortBy === 'value_desc') {
      return [...base].sort((a, b) => (b.estimatedValueUsd ?? -1) - (a.estimatedValueUsd ?? -1));
    }
    if (sortBy === 'value_asc') {
      return [...base].sort((a, b) => (a.estimatedValueUsd ?? Number.MAX_SAFE_INTEGER) - (b.estimatedValueUsd ?? Number.MAX_SAFE_INTEGER));
    }
    return base;
  }, [filteredOpps, showArchived, sortBy]);

  if (mode === 'relationships') {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Continuity"
          title="Relationships"
          description="Provenance-tagged connections across your authorized workspace. Confirming or annotating records keeps notes private to you."
          actions={
            <Link to="/app/opportunities">
              <Button variant="secondary" size="sm">View opportunity pipeline</Button>
            </Link>
          }
        />

        {error && <Alert tone="danger">{error}</Alert>}

        {loading ? (
          <Skeleton className="h-72 w-full" />
        ) : relationships.length === 0 ? (
          <EmptyState
            title="No visible relationships yet"
            description="Complete a mutual introduction or connect an authorized registry to populate your relationship ledger."
            action={<Link to="/app/discover"><Button size="sm">Open Discovery</Button></Link>}
          />
        ) : (
          <Surface padding="none" className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="border-b border-line bg-surface-muted/60 text-xs text-ink-muted">
                <tr>
                  <th className="px-5 py-3 font-medium">Connection</th>
                  <th className="px-5 py-3 font-medium">Type</th>
                  <th className="px-5 py-3 font-medium">Provenance</th>
                  <th className="px-5 py-3 font-medium">Strength</th>
                  <th className="px-5 py-3 font-medium">Health</th>
                  <th className="px-5 py-3 font-medium">Confirmed</th>
                  <th className="px-5 py-3 font-medium text-right">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {relationships.map((r) => {
                  const h = healthMap[r.id];
                  const hTone = !h ? 'neutral' : h.band === 'warm' ? 'ok' : h.band === 'steady' ? 'neutral' : h.band === 'cooling' ? 'warn' : 'danger';
                  return (
                  <tr key={r.id} className="hover:bg-surface-muted/35">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3">
                        <AvatarMonogram label={r.toName} size="sm" />
                        <div className="min-w-0">
                          <p className="font-medium text-ink">{r.toName}</p>
                          <p className="text-xs text-ink-muted">
                            {[r.toTitle, r.toCompany].filter(Boolean).join(' · ') || r.toIndustry}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-ink-secondary">
                      {r.relationshipType.replace(/_/g, ' ')}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-ink-muted">
                      {formatProvenance(r.verificationStatus)}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-ink">
                      {r.strength} / 100
                    </td>
                    <td className="px-5 py-3.5">
                      {h ? <StatusLine tone={hTone} label={`${h.band} (${h.score})`} /> : <span className="text-xs text-ink-muted">—</span>}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-ink-muted">
                      {formatDate(r.lastConfirmedAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void openRelDrawer(r)}
                      >
                        Manage
                      </Button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </Surface>
        )}

        {relationshipsTruncated && (
          <div className="flex justify-center">
            <Button variant="secondary" loading={loadingMoreRelationships} onClick={() => void loadMoreRelationships()}>
              Load more relationships
            </Button>
          </div>
        )}

        <Drawer
          open={Boolean(selectedRel)}
          onClose={() => setSelectedRel(null)}
          title={selectedRel?.toName || ''}
          subtitle={selectedRel ? `${selectedRel.toTitle} · ${selectedRel.toCompany}` : ''}
        >
          {selectedRel && (
            <div className="space-y-5">
              <MetaLine
                items={[
                  selectedRel.relationshipType.replace(/_/g, ' '),
                  formatProvenance(selectedRel.verificationStatus),
                  `Source: ${selectedRel.source}`,
                ]}
              />
              <Field label="Private relationship note" hint="Visible only inside your workspace; never shared during introductions.">
                <Textarea value={relNote} onChange={(e) => setRelNote(e.target.value)} rows={6} />
              </Field>
              <Button variant="primary" loading={savingRel} onClick={handleSaveRel}>
                Save & confirm relationship
              </Button>

              <div className="space-y-3 border-t border-line pt-5">
                <p className="text-xs font-semibold text-ink">Private touchpoint timeline</p>
                <form onSubmit={handleAddTouchpoint} className="space-y-2.5">
                  <div className="flex gap-2">
                    <Select
                      aria-label="Interaction type"
                      value={tpType}
                      onChange={(e) => setTpType(e.target.value as TouchpointNote['interactionType'])}
                      className="w-32 shrink-0"
                    >
                      <option value="note">Note</option>
                      <option value="meeting">Meeting</option>
                      <option value="call">Call</option>
                      <option value="email">Email</option>
                      <option value="dinner">Dinner</option>
                      <option value="intro">Intro</option>
                    </Select>
                    <Input
                      required
                      value={tpContent}
                      onChange={(e) => setTpContent(e.target.value)}
                      placeholder="Log a private touchpoint…"
                    />
                  </div>
                  <Button type="submit" size="sm" variant="secondary" loading={savingTp}>
                    Log touchpoint
                  </Button>
                </form>
                {touchpoints.length === 0 ? (
                  <p className="text-xs text-ink-muted">No touchpoints logged yet.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {touchpoints.map((tp) => (
                      <div key={tp.id} className="flex items-start justify-between gap-2 py-2.5 text-xs">
                        <div className="space-y-0.5">
                          <MetaLine items={[tp.interactionType, formatDateTime(tp.occurredAt)]} />
                          <p className="text-ink-secondary">{tp.content}</p>
                        </div>
                        <button
                          type="button"
                          aria-label="Delete note"
                          onClick={() => handleDeleteTouchpoint(tp.id)}
                          className="text-ink-muted hover:text-tone-danger cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </Drawer>
      </div>
    );
  }

  const visibleBoardStages = showArchived ? STAGES : STAGES.filter((s) => s.value !== 'archived');

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Continuity"
        title="Opportunity Pipelines"
        description="Track post-introduction follow-through and estimated value across investor, partnership, recruiting, research, and advisory workflows."
        actions={
          <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>New opportunity</span>
          </Button>
        }
      />

      {!loading && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['Active pipeline value', formatUsd(pipelineSummary.totalActiveValueUsd), `${pipelineSummary.valuedCount} valued opportunities`],
            ['Active opportunities', String(pipelineSummary.totalActiveCount), pipelineSummary.archivedCount > 0 ? `${pipelineSummary.archivedCount} archived` : 'Across 4 active stages'],
            ['In diligence', formatUsd(pipelineSummary.byStage.diligence.totalValueUsd), `${pipelineSummary.byStage.diligence.count} in diligence`],
            ['Active collaboration', formatUsd(pipelineSummary.byStage.active_collaboration.totalValueUsd), `${pipelineSummary.byStage.active_collaboration.count} ${pipelineSummary.byStage.active_collaboration.count === 1 ? 'active collaboration' : 'active collaborations'}`],
          ].map(([label, val, sub]) => (
            <Surface key={label} padding="sm" className="space-y-1">
              <p className="text-xs text-ink-muted">{label}</p>
              <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{val}</p>
              <p className="text-[11px] text-ink-muted">{sub}</p>
            </Surface>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl items={CATEGORIES} value={category} onChange={setCategory} />
          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-line accent-accent"
            />
            <span>Show archived ({pipelineSummary.archivedCount})</span>
          </label>
        </div>

        <div className="inline-flex items-center rounded-[6px] border border-line bg-surface-muted p-0.5 text-xs" role="group" aria-label="Pipeline view mode">
          <button
            type="button"
            aria-pressed={viewMode === 'board'}
            onClick={() => changeViewMode('board')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 font-medium transition-colors ${
              viewMode === 'board' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Columns3 className="h-3.5 w-3.5" />
            <span>Board</span>
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'list'}
            onClick={() => changeViewMode('list')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 font-medium transition-colors ${
              viewMode === 'list' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            <span>List</span>
          </button>
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <Skeleton className="h-72 w-full" />
      ) : sortedOpps.length === 0 ? (
        <EmptyState
          title="No opportunities in this view"
          description="Create an opportunity to record next steps and estimated value after a mutually approved introduction."
          action={<Button size="sm" onClick={() => setCreateOpen(true)}>Create opportunity</Button>}
        />
      ) : viewMode === 'board' ? (
        <div className="overflow-x-auto pb-2">
          <div
            className={`grid gap-4 ${
              visibleBoardStages.length === 5
                ? 'min-w-[1280px] grid-cols-5'
                : 'min-w-[980px] grid-cols-4'
            }`}
          >
            {visibleBoardStages.map((stage) => {
              const items = filteredOpps.filter((o) => o.stage === stage.value);
              const stageTotals = pipelineSummary.byStage[stage.value];
              const isDropTarget = dragOverStage === stage.value;
              return (
                <section
                  key={stage.value}
                  aria-label={`${stage.label} stage`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverStage !== stage.value) setDragOverStage(stage.value);
                  }}
                  onDragLeave={() => {
                    if (dragOverStage === stage.value) setDragOverStage(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverStage(null);
                    const id = draggedOppId || e.dataTransfer.getData('text/plain');
                    setDraggedOppId(null);
                    const target = opportunities.find((o) => o.id === id);
                    if (target) void handleQuickStageChange(target, stage.value);
                  }}
                  className={`flex min-h-[360px] flex-col rounded-[6px] border p-3 transition-colors ${
                    isDropTarget
                      ? 'border-accent bg-accent/5'
                      : 'border-line bg-surface-muted/55'
                  }`}
                >
                  <header className="mb-3 flex items-baseline justify-between gap-2 border-b border-line pb-2.5">
                    <div className="min-w-0">
                      <h2 className="truncate text-xs font-semibold text-ink">
                        {stage.label} <span className="font-mono font-normal text-ink-muted">({stageTotals.count})</span>
                      </h2>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-warm">
                      {stageTotals.totalValueUsd > 0 ? formatUsd(stageTotals.totalValueUsd) : '—'}
                    </span>
                  </header>

                  <div className="flex flex-1 flex-col gap-3">
                    {items.length === 0 ? (
                      <p className="py-8 text-center text-[11px] text-ink-muted">
                        Drop an opportunity here
                      </p>
                    ) : (
                      items.map((opp) => (
                        <div
                          key={opp.id}
                          draggable
                          onDragStart={(e) => {
                            setDraggedOppId(opp.id);
                            e.dataTransfer.setData('text/plain', opp.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragEnd={() => {
                            setDraggedOppId(null);
                            setDragOverStage(null);
                          }}
                          className={`cursor-grab active:cursor-grabbing ${
                            draggedOppId === opp.id ? 'opacity-60' : ''
                          }`}
                        >
                        <Surface
                          padding="sm"
                          className="flex flex-col justify-between gap-3"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <MetaLine items={[formatCategory(opp.category), opp.isDemo && 'Demo']} />
                              {typeof opp.estimatedValueUsd === 'number' && opp.estimatedValueUsd > 0 && (
                                <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-ink">
                                  {formatUsd(opp.estimatedValueUsd)}
                                </span>
                              )}
                            </div>
                            <h3 className="text-sm font-semibold leading-snug text-ink">{opp.title}</h3>
                            <p className="text-xs text-ink-secondary">
                              {[opp.counterpartyLabel, opp.companyName].filter(Boolean).join(' · ')}
                            </p>
                            {opp.nextStep && (
                              <p className="border-t border-line pt-2 text-[11px] leading-relaxed text-ink-muted">
                                Next: {opp.nextStep}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-1.5 border-t border-line pt-2.5">
                            <div className="min-w-0 flex-1">
                              <Select
                                aria-label={`Move ${opp.title} stage`}
                                value={opp.stage}
                                onChange={(e) => void handleQuickStageChange(opp, e.target.value as OpportunityRecord['stage'])}
                                className="h-7 px-2 text-[11px]"
                              >
                                {STAGES.map((st) => (
                                  <option key={st.value} value={st.value}>{st.label}</option>
                                ))}
                              </Select>
                            </div>
                            <Button size="sm" variant="ghost" onClick={() => openOppDrawer(opp)} className="shrink-0 px-2">
                              Edit
                            </Button>
                          </div>
                        </Surface>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      ) : (
        <Surface padding="none" className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead className="border-b border-line bg-surface-muted/60 text-xs text-ink-muted">
              <tr>
                <th className="px-5 py-3 font-medium">Opportunity</th>
                <th className="px-5 py-3 font-medium">Category</th>
                <th className="px-5 py-3 font-medium">Stage</th>
                <th className="px-5 py-3 font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => setSortBy((s) => (s === 'value_desc' ? 'value_asc' : 'value_desc'))}
                    className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap hover:text-ink"
                  >
                    <span>Est. Value</span>
                    <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-5 py-3 font-medium">Next Step</th>
                <th className="px-5 py-3 font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => setSortBy('updated')}
                    className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap hover:text-ink"
                  >
                    <span>Updated</span>
                  </button>
                </th>
                <th className="px-5 py-3 font-medium text-right whitespace-nowrap">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {sortedOpps.map((opp) => (
                <tr key={opp.id} className="hover:bg-surface-muted/35">
                  <td className="px-5 py-3.5">
                    <p className="font-medium text-ink">{opp.title}</p>
                    <p className="text-xs text-ink-muted">
                      {[opp.counterpartyLabel, opp.companyName].filter(Boolean).join(' · ')}
                    </p>
                  </td>
                  <td className="px-5 py-3.5 text-xs whitespace-nowrap text-ink-secondary">{formatCategory(opp.category)}</td>
                  <td className="px-5 py-3.5">
                    <div className="w-48">
                      <Select
                        aria-label={`Stage for ${opp.title}`}
                        value={opp.stage}
                        onChange={(e) => void handleQuickStageChange(opp, e.target.value as OpportunityRecord['stage'])}
                        className="h-8 text-xs"
                      >
                        {STAGES.map((st) => (
                          <option key={st.value} value={st.value}>{st.label}</option>
                        ))}
                      </Select>
                    </div>
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs font-medium whitespace-nowrap tabular-nums text-ink">
                    {typeof opp.estimatedValueUsd === 'number' && opp.estimatedValueUsd > 0
                      ? formatUsd(opp.estimatedValueUsd)
                      : '—'}
                  </td>
                  <td className="max-w-[240px] truncate px-5 py-3.5 text-xs text-ink-muted" title={opp.nextStep}>
                    {opp.nextStep || '—'}
                  </td>
                  <td className="px-5 py-3.5 text-xs whitespace-nowrap text-ink-muted">
                    {formatDate(opp.updatedAt)}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <Button size="sm" variant="ghost" onClick={() => openOppDrawer(opp)}>
                      Update
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Surface>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New opportunity"
        description="Track an ongoing thread from a confirmed relationship or active introduction."
      >
        <form id="create-opp-form" onSubmit={handleCreateOpp} className="space-y-4">
          <Field label="Title" required>
            <Input required minLength={3} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Series A co-investment review" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category">
              <Select value={newCategory} onChange={(e) => setNewCategory(e.target.value as OpportunityRecord['category'])}>
                {CATEGORIES.filter((c) => c.value !== 'all').map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Counterparty" required>
              <Input required value={newCounterparty} onChange={(e) => setNewCounterparty(e.target.value)} placeholder="Name or descriptor" />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Company">
              <Input value={newCompany} onChange={(e) => setNewCompany(e.target.value)} placeholder="Organization" />
            </Field>
            <Field label="Estimated value (USD)" hint="Optional">
              <Input
                type="number"
                min={0}
                step={1000}
                value={newValueUsd}
                onChange={(e) => setNewValueUsd(e.target.value)}
                placeholder="250000"
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Next step">
              <Input value={newNext} onChange={(e) => setNewNext(e.target.value)} placeholder="Schedule technical walkthrough" />
            </Field>
            <Field label="Target follow-up date">
              <Input type="date" value={newFollowUp} onChange={(e) => setNewFollowUp(e.target.value)} />
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={creating}>Create</Button>
          </div>
        </form>
      </Dialog>

      <Drawer
        open={Boolean(selectedOpp)}
        onClose={() => setSelectedOpp(null)}
        title={selectedOpp?.title || ''}
        subtitle={selectedOpp?.counterpartyLabel}
      >
        {selectedOpp && (
          <div className="space-y-4">
            <Field label="Title">
              <Input value={oppTitle} onChange={(e) => setOppTitle(e.target.value)} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Category">
                <Select value={oppCategory} onChange={(e) => setOppCategory(e.target.value as OpportunityRecord['category'])}>
                  {CATEGORIES.filter((c) => c.value !== 'all').map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Pipeline stage">
                <Select value={oppStage} onChange={(e) => setOppStage(e.target.value as OpportunityRecord['stage'])}>
                  {STAGES.map((st) => (
                    <option key={st.value} value={st.value}>{st.label}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Estimated value (USD)" hint="Leave blank if unvalued">
                <Input
                  type="number"
                  min={0}
                  step={1000}
                  value={oppValueUsd}
                  onChange={(e) => setOppValueUsd(e.target.value)}
                  placeholder="250000"
                />
              </Field>
              <Field label="Target follow-up">
                <Input type="date" value={oppFollowUp} onChange={(e) => setOppFollowUp(e.target.value)} />
              </Field>
            </div>
            <Field label="Next step">
              <Input value={oppNext} onChange={(e) => setOppNext(e.target.value)} />
            </Field>
            <Field label="Private notes">
              <Textarea value={oppNotes} onChange={(e) => setOppNotes(e.target.value)} rows={6} />
            </Field>
            {selectedOpp.linkedIntroductionId && (
              <Link to={`/app/introductions/${selectedOpp.linkedIntroductionId}`} className="block text-xs font-medium text-accent underline">
                Open linked introduction room →
              </Link>
            )}
            <div className="flex items-center justify-between gap-2 border-t border-line pt-4">
              <Button
                variant="ghost"
                size="sm"
                loading={deletingOpp}
                onClick={handleDeleteOpp}
                className="text-tone-danger hover:bg-tone-danger/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </Button>
              <Button variant="primary" loading={savingOpp} onClick={handleSaveOpp}>
                Save changes
              </Button>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
