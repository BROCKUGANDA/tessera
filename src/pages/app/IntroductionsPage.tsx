import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Calendar,
  Check,
  EyeOff,
  Mail,
  Send,
  Sparkles,
  Undo2,
  UserCheck,
  X,
} from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import type { IntroductionProposal } from '../../lib/types';
import { formatDate, formatDateTime } from '../../lib/format';
import {
  formatStateLabel,
  TERMINAL_STATES,
} from '../../domain/introductionStateMachine';
import {
  Alert,
  AvatarMonogram,
  Button,
  EmptyState,
  Field,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Skeleton,
  StatusLine,
  Surface,
  Switch,
  Textarea,
  useToast,
} from '../../components/ui';
import {
  ConsentSeal,
  IntroductionProgressRail,
  PrivacyBoundaryIndicator,
} from '../../components/signature';

const QUEUE_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending approval' },
  { value: 'active', label: 'Active rooms' },
  { value: 'closed', label: 'Closed' },
];

export function IntroductionsPage() {
  const { id: paramId } = useParams();
  const navigate = useNavigate();
  const { me } = useAuth();
  const { pushToast } = useToast();

  const [list, setList] = useState<IntroductionProposal[]>([]);
  const [detail, setDetail] = useState<IntroductionProposal | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [filter, setFilter] = useState('all');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paramIdRef = useRef(paramId);
  useEffect(() => {
    paramIdRef.current = paramId;
  }, [paramId]);
  const detailReqRef = useRef(0);

  const [suppressOnDecline, setSuppressOnDecline] = useState(false);
  const [messageBody, setMessageBody] = useState('');
  const [feedbackRating, setFeedbackRating] = useState(5);
  const [feedbackNote, setFeedbackNote] = useState('');

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await apiJson<{ introductions: IntroductionProposal[] }>('/api/v1/introductions');
      setList(res.introductions);
      if (!paramIdRef.current && res.introductions[0]) {
        navigate(`/app/introductions/${res.introductions[0].id}`, { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load introductions.');
    } finally {
      setLoadingList(false);
    }
  }, [navigate]);

  const loadDetail = useCallback(async (id: string) => {
    const reqId = ++detailReqRef.current;
    setLoadingDetail(true);
    setError(null);
    // Never carry a draft message, rating, or decline preference into another room.
    setSuppressOnDecline(false);
    setMessageBody('');
    setFeedbackRating(5);
    setFeedbackNote('');
    try {
      const res = await apiJson<{ introduction: IntroductionProposal }>(`/api/v1/introductions/${id}`);
      if (detailReqRef.current !== reqId) return;
      setDetail(res.introduction);
    } catch (err) {
      if (detailReqRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Unable to load proposal.');
    } finally {
      if (detailReqRef.current === reqId) setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (paramId) void loadDetail(paramId);
  }, [paramId, loadDetail]);

  const filtered = list.filter((p) => {
    if (filter === 'pending')
      return p.state === 'awaiting_participant_approvals' || p.state === 'awaiting_connector_approval';
    if (filter === 'active') return p.state === 'introduction_active' || p.state === 'meeting_scheduled';
    if (filter === 'closed') return TERMINAL_STATES.has(p.state);
    return true;
  });

  const handleApprove = async (role: 'requester' | 'counterparty' | 'connector') => {
    if (!detail) return;
    setBusyAction(`approve_${role}`);
    try {
      const res = await apiJson<{ introduction: IntroductionProposal; revealed: boolean }>(
        `/api/v1/introductions/${detail.id}/approve`,
        {
          method: 'POST',
          body: JSON.stringify({ proposalVersion: detail.version, actAsRole: role }),
        },
      );
      setDetail(res.introduction);
      setList((prev) => prev.map((x) => (x.id === res.introduction.id ? res.introduction : x)));
      pushToast(
        res.revealed
          ? 'All required approvals recorded. Atomic reveal completed and introduction room opened.'
          : `Approval recorded for ${role}. Counterparty identity stays sealed until all required parties approve.`,
        'ok',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Approval rejected.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDecline = async (role: 'requester' | 'counterparty' | 'connector') => {
    if (!detail) return;
    setBusyAction(`decline_${role}`);
    try {
      const res = await apiJson<{ introduction: IntroductionProposal }>(
        `/api/v1/introductions/${detail.id}/decline`,
        {
          method: 'POST',
          body: JSON.stringify({ actAsRole: role, suppressFuture: suppressOnDecline }),
        },
      );
      setDetail(res.introduction);
      setList((prev) => prev.map((x) => (x.id === res.introduction.id ? res.introduction : x)));
      pushToast('Proposal declined cleanly. Undisclosed identities remain permanently sealed.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to decline proposal.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const handleWithdraw = async () => {
    if (!detail) return;
    setBusyAction('withdraw');
    try {
      const res = await apiJson<{ introduction: IntroductionProposal }>(
        `/api/v1/introductions/${detail.id}/withdraw`,
        { method: 'POST' },
      );
      setDetail(res.introduction);
      setList((prev) => prev.map((x) => (x.id === res.introduction.id ? res.introduction : x)));
      pushToast('Pre-disclosure consent withdrawn and linked consent records revoked.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to withdraw consent.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const handleContactShare = async (share: boolean) => {
    if (!detail) return;
    setBusyAction('contact');
    try {
      const res = await apiJson<{ introduction: IntroductionProposal }>(
        `/api/v1/introductions/${detail.id}/contact-share`,
        { method: 'POST', body: JSON.stringify({ share }) },
      );
      setDetail(res.introduction);
      pushToast(share ? 'Direct email sharing authorized in this room.' : 'Direct email hidden.');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to update sharing.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendMessage = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || !messageBody.trim()) return;
    setBusyAction('message');
    try {
      await apiJson(`/api/v1/introductions/${detail.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: messageBody.trim() }),
      });
      setMessageBody('');
      await loadDetail(detail.id);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to send message.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSchedule = async (slot: string) => {
    if (!detail) return;
    setBusyAction('schedule');
    try {
      const res = await apiJson<{ introduction: IntroductionProposal }>(
        `/api/v1/introductions/${detail.id}/schedule`,
        { method: 'POST', body: JSON.stringify({ slot }) },
      );
      setDetail(res.introduction);
      setList((prev) => prev.map((x) => (x.id === res.introduction.id ? res.introduction : x)));
      pushToast('Preferred meeting slot recorded (no external invite sent automatically).');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to schedule slot.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshBrief = async () => {
    if (!detail) return;
    setBusyAction('brief');
    try {
      await apiJson(`/api/v1/introductions/${detail.id}/brief`, { method: 'POST' });
      await loadDetail(detail.id);
      pushToast('Introduction brief refreshed with Gemini.');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Brief generation unavailable.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const handleFeedback = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setBusyAction('feedback');
    try {
      const res = await apiJson<{ introduction: IntroductionProposal }>(
        `/api/v1/introductions/${detail.id}/feedback`,
        {
          method: 'POST',
          body: JSON.stringify({ rating: feedbackRating, note: feedbackNote, markCompleted: true }),
        },
      );
      setDetail(res.introduction);
      setList((prev) => prev.map((x) => (x.id === res.introduction.id ? res.introduction : x)));
      pushToast('Feedback recorded and introduction marked completed.');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to submit feedback.', 'danger');
    } finally {
      setBusyAction(null);
    }
  };

  const requester = detail?.participants.find((p) => p.role === 'requester');
  const counterparty = detail?.participants.find((p) => p.role === 'counterparty');
  const connector = detail?.participants.find((p) => p.role === 'connector');
  const isTerminal = detail ? TERMINAL_STATES.has(detail.state) : false;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Consent Protocol"
        title="Introductions"
        description="Review anonymized proposals, approve independently against locked versions, and collaborate inside mutually approved rooms."
      />

      <SegmentedControl items={QUEUE_FILTERS} value={filter} onChange={setFilter} />

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Queue rail */}
        <div className="lg:col-span-4">
          {loadingList ? (
            <Skeleton className="h-96 w-full" />
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No proposals here"
              description="Propose a blind introduction from Matches or Discover."
            />
          ) : (
            <Surface padding="none" className="divide-y divide-line overflow-hidden">
              {filtered.map((item) => {
                const active = item.id === paramId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(`/app/introductions/${item.id}`)}
                    className={`block w-full px-4 py-4 text-left transition-colors cursor-pointer ${
                      active ? 'bg-warm-soft/65' : 'hover:bg-surface-muted/45'
                    }`}
                  >
                    <MetaLine items={[`v${item.version}`, item.sectorLabel, item.isDemo && 'Demo']} />
                    <p className="mt-1 text-sm font-semibold text-ink">{item.title}</p>
                    <p className="mt-0.5 line-clamp-1 text-xs text-ink-muted">
                      {item.isRevealed
                        ? item.participants.find((p) => p.role === 'counterparty')?.label
                        : item.anonymizedHeadline}
                    </p>
                    <div className="mt-2">
                      <StatusLine
                        tone={
                          TERMINAL_STATES.has(item.state)
                            ? item.state === 'completed'
                              ? 'ok'
                              : 'danger'
                            : item.isRevealed
                              ? 'ok'
                              : 'warn'
                        }
                        label={formatStateLabel(item.state)}
                      />
                    </div>
                  </button>
                );
              })}
            </Surface>
          )}
        </div>

        {/* Detail / Room workspace */}
        <div className="lg:col-span-8">
          {loadingDetail || !detail ? (
            <Skeleton className="h-[520px] w-full" />
          ) : (
            <div className="space-y-6">
              <Surface className="space-y-6">
                <div className="flex flex-col gap-3 border-b border-line pb-5 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <MetaLine
                      items={[
                        `Proposal v${detail.version}`,
                        detail.sectorLabel,
                        detail.regionLabel,
                        `Expires ${formatDate(detail.expiresAt)}`,
                      ]}
                    />
                    <h2 className="font-display text-2xl font-normal text-ink">{detail.title}</h2>
                  </div>
                  <PrivacyBoundaryIndicator scope={detail.isRevealed ? 'revealed' : 'blind'} />
                </div>

                <IntroductionProgressRail
                  state={detail.state}
                  requiresConnector={detail.requiresConnector}
                />

                <div className="rounded-[5px] border border-line bg-surface-muted/45 p-4">
                  <ConsentSeal
                    requesterApproved={requester?.approvalStatus === 'approved'}
                    counterpartyApproved={counterparty?.approvalStatus === 'approved'}
                    requiresConnector={detail.requiresConnector}
                    connectorApproved={connector?.approvalStatus === 'approved'}
                    version={detail.version}
                    revealed={detail.isRevealed}
                  />
                </div>

                {/* Participants */}
                <div className={`grid gap-4 ${detail.requiresConnector ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
                  {detail.participants.map((p) => (
                    <div key={p.id} className="space-y-2.5 rounded-[5px] border border-line p-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
                          {p.role}
                        </span>
                        <StatusLine
                          tone={
                            p.approvalStatus === 'approved'
                              ? 'ok'
                              : p.approvalStatus === 'declined' || p.approvalStatus === 'withdrawn'
                                ? 'danger'
                                : 'warn'
                          }
                          label={p.approvalStatus}
                        />
                      </div>
                      <div className="flex items-center gap-3">
                        <AvatarMonogram label={p.label} blind={!p.isIdentityRevealed} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">{p.label}</p>
                          <p className="truncate text-xs text-ink-muted">
                            {p.isIdentityRevealed
                              ? [p.title, p.organizationName].filter(Boolean).join(' · ')
                              : 'Identity sealed until reveal'}
                          </p>
                        </div>
                      </div>
                      {detail.isRevealed && p.role === 'counterparty' && (
                        <p className="flex items-center gap-1.5 border-t border-line pt-2 text-[11px] text-ink-muted">
                          {p.email ? (
                            <>
                              <Mail className="h-3 w-3 text-tone-ok" />
                              <span className="font-mono text-ink">{p.email}</span>
                            </>
                          ) : (
                            <>
                              <EyeOff className="h-3 w-3" />
                              <span>Direct email hidden</span>
                            </>
                          )}
                        </p>
                      )}
                    </div>
                  ))}
                </div>

                {/* Shared rationale */}
                <div className="space-y-2 border-t border-line pt-5">
                  <h3 className="text-xs font-semibold text-ink">Shared context & overlap</h3>
                  <p className="text-sm leading-relaxed text-ink-secondary">
                    {detail.isRevealed ? detail.approvedBrief || detail.anonymizedSummary : detail.anonymizedSummary}
                  </p>
                  <ul className="mt-2 space-y-1 text-xs text-ink-secondary">
                    {detail.sharedOverlapReasons.map((reason, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warm" />
                        <span>{reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Pre-reveal human decision controls */}
                {!detail.isRevealed && !isTerminal && (
                  <div className="space-y-4 border-t border-line pt-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        {requester?.approvalStatus !== 'approved' && (
                          <Button
                            variant="primary"
                            loading={busyAction === 'approve_requester'}
                            onClick={() => handleApprove('requester')}
                          >
                            <UserCheck className="h-4 w-4" />
                            <span>Approve v{detail.version}</span>
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          loading={busyAction === 'decline_requester'}
                          onClick={() => handleDecline('requester')}
                        >
                          <X className="h-4 w-4" />
                          <span>Decline blindly</span>
                        </Button>
                        <Button
                          variant="ghost"
                          loading={busyAction === 'withdraw'}
                          onClick={handleWithdraw}
                        >
                          <Undo2 className="h-4 w-4" />
                          <span>Withdraw</span>
                        </Button>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-ink-muted cursor-pointer">
                        <input
                          type="checkbox"
                          checked={suppressOnDecline}
                          onChange={(e) => setSuppressOnDecline(e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Suppress future pairing if declined</span>
                      </label>
                    </div>

                    {/* Strictly sandbox-only counterparty/connector simulator */}
                    {me?.actor.isSandbox && (
                      <div className="rounded-[5px] border border-dashed border-line-strong bg-warm-soft/45 p-4 space-y-2.5">
                        <p className="text-xs font-semibold text-ink">
                          Sandbox testing simulator (synthetic workspace only)
                        </p>
                        <p className="text-[11px] leading-relaxed text-ink-muted">
                          On live workspaces, only the designated external participant may submit
                          their own approval. Here you can exercise the full multi-party state
                          machine.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {detail.requiresConnector && connector?.approvalStatus !== 'approved' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={busyAction === 'approve_connector'}
                              onClick={() => handleApprove('connector')}
                            >
                              Simulate connector approval
                            </Button>
                          )}
                          {counterparty?.approvalStatus !== 'approved' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={busyAction === 'approve_counterparty'}
                              onClick={() => handleApprove('counterparty')}
                            >
                              Simulate counterparty approval
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busyAction === 'decline_counterparty'}
                            onClick={() => handleDecline('counterparty')}
                          >
                            Simulate blind decline
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {isTerminal && detail.state !== 'completed' && (
                  <Alert tone="info" title="Proposal closed prior to disclosure">
                    Undisclosed participant names, organizations, and contact addresses remain
                    permanently omitted.
                  </Alert>
                )}
              </Surface>

              {/* Post-reveal Introduction Room */}
              {detail.isRevealed && detail.room && (
                <Surface className="space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-4">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-tone-ok">
                        Private Introduction Room
                      </p>
                      <h3 className="text-base font-semibold text-ink">Mutual brief & conversation</h3>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="flex items-center gap-2 text-xs text-ink-secondary">
                        <span>Share my email</span>
                        <Switch
                          checked={Boolean(requester?.contactShared)}
                          disabled={busyAction === 'contact'}
                          onChange={handleContactShare}
                          label="Authorize direct email sharing in this room"
                        />
                      </div>
                      <Button size="sm" variant="ghost" loading={busyAction === 'brief'} onClick={handleRefreshBrief}>
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Refresh brief</span>
                      </Button>
                    </div>
                  </div>

                  <p className="text-sm leading-relaxed text-ink-secondary">{detail.room.brief}</p>

                  {detail.room.suggestedTopics.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-ink">Suggested topics</p>
                      <ul className="list-disc pl-5 space-y-1 text-xs text-ink-secondary">
                        {detail.room.suggestedTopics.map((t, i) => <li key={i}>{t}</li>)}
                      </ul>
                    </div>
                  )}

                  {/* Scheduling options */}
                  <div className="space-y-2 border-t border-line pt-4">
                    <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                      <Calendar className="h-3.5 w-3.5 text-warm" />
                      <span>Preferred meeting slot</span>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {detail.room.schedulingOptions.map((slot) => {
                        const chosen = detail.scheduledSlot === slot;
                        return (
                          <Button
                            key={slot}
                            size="sm"
                            variant={chosen ? 'primary' : 'secondary'}
                            disabled={busyAction === 'schedule'}
                            onClick={() => handleSchedule(slot)}
                          >
                            {chosen && <Check className="h-3 w-3" />}
                            <span>{slot}</span>
                          </Button>
                        );
                      })}
                    </div>
                    <p className="text-[11px] text-ink-muted">
                      Selecting a slot records your preference in the room without dispatching an external calendar invite automatically.
                    </p>
                  </div>

                  {/* Messages */}
                  <div className="space-y-3 border-t border-line pt-4">
                    <p className="text-xs font-semibold text-ink">Messages</p>
                    <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
                      {detail.room.messages.map((m) => (
                        <div
                          key={m.id}
                          className={`rounded-[5px] border p-3 text-xs ${
                            m.senderRole === 'system'
                              ? 'border-line bg-surface-muted/60 text-ink-muted'
                              : m.senderRole === 'requester'
                                ? 'border-accent/25 bg-warm-soft/50 text-ink'
                                : 'border-line bg-surface text-ink'
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="font-semibold text-ink">{m.senderName}</span>
                            <span className="font-mono text-[10px] text-ink-muted">
                              {formatDateTime(m.createdAt)}
                            </span>
                          </div>
                          <p className="leading-relaxed text-ink-secondary">{m.body}</p>
                        </div>
                      ))}
                    </div>

                    <form onSubmit={handleSendMessage} className="flex gap-2">
                      <Textarea
                        rows={2}
                        value={messageBody}
                        onChange={(e) => setMessageBody(e.target.value)}
                        placeholder="Write a concise introductory note…"
                        aria-label="Write message"
                      />
                      <Button type="submit" variant="primary" loading={busyAction === 'message'} className="self-end">
                        <Send className="h-3.5 w-3.5" />
                        <span>Send</span>
                      </Button>
                    </form>
                  </div>

                  {/* Outcome feedback */}
                  {detail.state !== 'completed' && (
                    <form onSubmit={handleFeedback} className="space-y-3 border-t border-line pt-4">
                      <p className="text-xs font-semibold text-ink">Record outcome & complete</p>
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="text-xs text-ink-muted">Quality rating (1–5):</span>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            type="button"
                            aria-pressed={feedbackRating === n}
                            onClick={() => setFeedbackRating(n)}
                            className={`h-8 w-8 rounded-[4px] border font-mono text-xs cursor-pointer ${
                              feedbackRating === n
                                ? 'border-accent bg-accent text-accent-ink'
                                : 'border-line-strong text-ink hover:bg-surface-muted'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                      <Field label="Private reflection (optional)">
                        <Textarea
                          rows={2}
                          value={feedbackNote}
                          onChange={(e) => setFeedbackNote(e.target.value)}
                          placeholder="Was the overlap accurate? Helps tune future match quality."
                        />
                      </Field>
                      <Button type="submit" size="sm" variant="secondary" loading={busyAction === 'feedback'}>
                        Submit feedback & close room
                      </Button>
                    </form>
                  )}
                </Surface>
              )}

              {/* Event timeline */}
              {detail.events && detail.events.length > 0 && (
                <Surface className="space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">
                    Protocol audit trail
                  </h3>
                  <ol className="divide-y divide-line text-xs">
                    {detail.events.map((ev) => (
                      <li key={ev.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
                        <div className="space-y-0.5">
                          <p className="text-ink-secondary">{ev.summary}</p>
                          <p className="text-[11px] text-ink-muted">Actor: {ev.actorLabel}</p>
                        </div>
                        <span className="font-mono text-[10px] text-ink-muted">
                          {formatDateTime(ev.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </Surface>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
