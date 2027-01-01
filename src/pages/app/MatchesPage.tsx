import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, Ban, Sparkles, ThumbsDown, ThumbsUp } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import type { MatchCandidate } from '../../lib/types';
import { formatProvenance } from '../../lib/format';
import {
  Alert,
  Button,
  Drawer,
  EmptyState,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Skeleton,
  Surface,
  useToast,
} from '../../components/ui';
import { MutualMatchCard, TrustProvenancePanel } from '../../components/signature';

const STATUS_FILTERS = [
  { value: 'active', label: 'Active' },
  { value: 'proposed', label: 'Proposed' },
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'all', label: 'All' },
];

export function MatchesPage() {
  const { id: paramId } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [matches, setMatches] = useState<MatchCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('active');
  const [selected, setSelected] = useState<MatchCandidate | null>(null);
  const [proposingId, setProposingId] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);

  const loadReqRef = useRef(0);
  const load = useCallback(async () => {
    const reqId = ++loadReqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<{ matches: MatchCandidate[] }>('/api/v1/matches');
      if (loadReqRef.current !== reqId) return;
      setMatches(res.matches);
      if (paramId) {
        const found = res.matches.find((m) => m.id === paramId);
        if (found) {
          setSelected(found);
          // Ensure the linked match is visible behind its detail drawer.
          if (found.status === 'proposed') setFilter('proposed');
          else if (found.status === 'dismissed' || found.status === 'suppressed') setFilter('dismissed');
          else if (found.status !== 'new' && found.status !== 'saved') setFilter('all');
        } else {
          setError('That match is not available in this workspace. It may have been removed.');
        }
      }
    } catch (err) {
      if (loadReqRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Unable to load matches.');
    } finally {
      if (loadReqRef.current === reqId) setLoading(false);
    }
  }, [paramId]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = matches.filter((m) => {
    if (filter === 'active') return m.status === 'new' || m.status === 'saved';
    if (filter === 'proposed') return m.status === 'proposed';
    if (filter === 'dismissed') return m.status === 'dismissed' || m.status === 'suppressed';
    return true;
  });

  const handlePropose = async (match: MatchCandidate) => {
    setProposingId(match.id);
    try {
      const res = await apiJson<{ introduction: { id: string } }>('/api/v1/introductions', {
        method: 'POST',
        body: JSON.stringify({ matchId: match.id }),
      });
      pushToast('Blind introduction proposal v1 created.');
      navigate(`/app/introductions/${res.introduction.id}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create proposal.', 'danger');
    } finally {
      setProposingId(null);
    }
  };

  const handleFeedback = async (
    matchId: string,
    verdict: 'relevant' | 'not_relevant' | 'false_positive' | 'exclude_entity',
  ) => {
    try {
      await apiJson(`/api/v1/matches/${matchId}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ verdict }),
      });
      pushToast(
        verdict === 'exclude_entity'
          ? 'Entity suppressed from future discovery.'
          : 'Feedback recorded for match ranking.',
      );
      setSelected(null);
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to record feedback.', 'danger');
    }
  };

  const handleExplain = async (match: MatchCandidate) => {
    setExplaining(true);
    try {
      const res = await apiJson<{ explanation: string; model: string }>(`/api/v1/matches/${match.id}/explain`, {
        method: 'POST',
      });
      setSelected((prev) => (prev ? { ...prev, aiExplanation: res.explanation } : null));
      setMatches((prev) => prev.map((m) => (m.id === match.id ? { ...m, aiExplanation: res.explanation } : m)));
      pushToast(`Explanation drafted by ${res.model}.`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'AI explanation unavailable.', 'danger');
    } finally {
      setExplaining(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Match Intelligence"
        title="Explainable Matches"
        description="Every recommendation decomposes into nine weighted signals with provenance, freshness, reciprocal needs and path strength, then is ranked with feedback and diversity. Identities remain sealed until mutual approval."
      />

      <SegmentedControl items={STATUS_FILTERS} value={filter} onChange={setFilter} />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <Skeleton className="h-80 w-full" />
      ) : visible.length === 0 ? (
        <EmptyState
          title="No matches in this view"
          description="Run hybrid scoring from the Discover page or adjust your filter."
          action={<Button size="sm" onClick={() => navigate('/app/discover')}>Open Discover</Button>}
        />
      ) : (
        <Surface>
          {visible.map((m) => (
            <MutualMatchCard
              key={m.id}
              match={m}
              proposing={proposingId === m.id}
              onInspect={() => setSelected(m)}
              onPropose={() => handlePropose(m)}
            />
          ))}
        </Surface>
      )}

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected?.anonymizedDescriptor || ''}
        subtitle={selected ? `${selected.intentTitle} · Score ${selected.compositeScore}${selected.rankScore !== undefined ? ` · Rank ${selected.rankScore}` : ''}` : ''}
      >
        {selected && (
          <div className="space-y-6">
            <div className="flex items-baseline justify-between">
              <span className="font-mono text-3xl font-semibold tabular-nums text-ink">
                {selected.compositeScore} / 100
              </span>
              <span className="text-xs text-ink-muted">
                {selected.confidenceBand} confidence{selected.rankScore !== undefined ? ` · Rank ${selected.rankScore}` : ''}
              </span>
            </div>

            <p className="text-xs leading-relaxed text-ink-secondary">{selected.anonymizedSummary}</p>

            <TrustProvenancePanel
              provenanceTier={selected.provenanceTier}
              freshnessDays={selected.freshnessDays}
              source={selected.discoveryMode.replace(/_/g, ' ')}
            />

            <div className="space-y-3 border-t border-line pt-4">
              <h3 className="text-xs font-semibold text-ink">Nine-signal breakdown</h3>
              <ul className="space-y-3.5">
                {selected.signals.map((sig) => (
                  <li key={sig.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-ink">{sig.label}</span>
                      <span className="font-mono tabular-nums text-ink-muted">
                        {sig.score} · {Math.round(sig.weight * 100)}% wt
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-[1px] bg-line">
                      <div className="h-1.5 rounded-[1px] bg-accent" style={{ width: `${Math.min(100, sig.score)}%` }} />
                    </div>
                    <p className="text-[11px] leading-relaxed text-ink-muted">{sig.rationale}</p>
                    <MetaLine items={[formatProvenance(sig.provenance)]} />
                  </li>
                ))}
              </ul>
              {selected.explanations && selected.explanations.length > 0 && (
                <div className="space-y-1 border-t border-line pt-3">
                  <p className="text-xs font-semibold text-ink">Persisted explanation evidence</p>
                  <ul className="space-y-1 text-[11px] leading-relaxed text-ink-muted">
                    {selected.explanations.map((ex, idx) => (
                      <li key={`${ex.evidenceSource}-${idx}`}>{ex.reason} ({ex.evidenceSource})</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-ink">Plain-language narrative</h3>
                <Button size="sm" variant="ghost" loading={explaining} onClick={() => handleExplain(selected)}>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{selected.aiExplanation ? 'Refresh' : 'Draft with AI'}</span>
                </Button>
              </div>
              {selected.aiExplanation ? (
                <p className="rounded-[4px] border border-line bg-surface-muted/60 p-3 text-xs leading-relaxed text-ink-secondary">
                  {selected.aiExplanation}
                </p>
              ) : (
                <p className="text-xs text-ink-muted">
                  On-demand narrative grounded strictly in the verified signals above.
                </p>
              )}
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <p className="text-xs font-semibold text-ink">Quality feedback</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => handleFeedback(selected.id, 'relevant')}>
                  <ThumbsUp className="h-3.5 w-3.5" /> Save
                </Button>
                <Button size="sm" variant="ghost" onClick={() => handleFeedback(selected.id, 'not_relevant')}>
                  <ThumbsDown className="h-3.5 w-3.5" /> Dismiss
                </Button>
                <Button size="sm" variant="ghost" onClick={() => handleFeedback(selected.id, 'exclude_entity')}>
                  <Ban className="h-3.5 w-3.5" /> Exclude entity
                </Button>
              </div>
            </div>

            {selected.status !== 'proposed' && selected.status !== 'suppressed' && (
              <Button
                variant="primary"
                className="w-full"
                loading={proposingId === selected.id}
                onClick={() => handlePropose(selected)}
              >
                <span>Propose blind introduction</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}
