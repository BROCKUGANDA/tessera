import clsx from 'clsx';
import {
  ArrowRight,
  Check,
  Clock,
  EyeOff,
  Lock,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type { IntroductionState } from '../../domain/introductionStateMachine';
import { formatStateLabel, isRevealedState } from '../../domain/introductionStateMachine';
import type { AgentTask, IntentRecord, MatchCandidate } from '../../lib/types';
import { formatCategory, formatDateTime, formatProvenance, formatRelativeDays } from '../../lib/format';
import { Button, MetaLine, StatusLine } from '../ui';

// 1. PrivacyBoundaryIndicator
export function PrivacyBoundaryIndicator({
  scope,
  compact = false,
}: {
  scope: 'private' | 'blind' | 'organization' | 'revealed' | 'federated';
  compact?: boolean;
}) {
  const cfg = {
    private: { icon: Lock, label: 'Private to you', tone: 'text-tone-blind' },
    blind: { icon: EyeOff, label: 'Blind until mutual approval', tone: 'text-tone-blind' },
    organization: { icon: ShieldCheck, label: 'Authorized workspace only', tone: 'text-ink-muted' },
    revealed: { icon: UserCheck, label: 'Mutually approved', tone: 'text-tone-ok' },
    federated: { icon: ShieldCheck, label: 'Federated · purpose-bound', tone: 'text-warm' },
  }[scope];
  const Icon = cfg.icon;
  return (
    <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap font-medium', compact ? 'text-[11px]' : 'text-xs', cfg.tone)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{cfg.label}</span>
    </span>
  );
}

// 2. ConsentSeal (explicitly states it is a UI representation of server-verified approvals)
export function ConsentSeal({
  requesterApproved,
  counterpartyApproved,
  requiresConnector = false,
  connectorApproved = true,
  version,
  revealed,
}: {
  requesterApproved: boolean;
  counterpartyApproved: boolean;
  requiresConnector?: boolean;
  connectorApproved?: boolean;
  version: number;
  revealed: boolean;
}) {
  const gap = revealed ? 0 : 3.2;
  return (
    <div className="flex items-center gap-4">
      <svg
        width="54"
        height="54"
        viewBox="0 0 56 56"
        aria-label={revealed ? 'All required approvals recorded' : 'Awaiting required approvals'}
        className="shrink-0"
      >
        <g transform={`translate(${-gap}, 0)`} className="transition-transform duration-500">
          <path
            d="M26 7C14.8 8 6 17 6 28C6 39 14.8 48 26 49V39.5C20.2 38.6 15.8 33.8 15.8 28C15.8 22.2 20.2 17.4 26 16.5V7Z"
            fill={requesterApproved ? '#265C44' : '#4B303B'}
            opacity={requesterApproved ? 1 : 0.3}
          />
        </g>
        <g transform={`translate(${gap}, 0)`} className="transition-transform duration-500">
          <path
            d="M30 7V16.5C35.8 17.4 40.2 22.2 40.2 28C40.2 33.8 35.8 38.6 30 39.5V49C41.2 48 50 39 50 28C50 17 41.2 8 30 7Z"
            fill={counterpartyApproved ? '#265C44' : '#C69B73'}
            opacity={counterpartyApproved ? 1 : 0.32}
          />
        </g>
        {requiresConnector && (
          <circle
            cx="28"
            cy="28"
            r="4.5"
            fill={connectorApproved ? '#265C44' : '#865518'}
            stroke="#F7F1EA"
            strokeWidth="1.5"
          />
        )}
      </svg>
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-semibold text-ink">
          {revealed ? 'Mutual consent verified' : 'Awaiting paired approval'}
        </p>
        <p className="text-xs text-ink-muted">
          Proposal v{version} · Server-verified state indicator (not a client-side cryptographic seal).
        </p>
      </div>
    </div>
  );
}

// 3. IntroductionProgressRail
const RAIL_STEPS = [
  { key: 'prepared', label: 'Prepared' },
  { key: 'connector', label: 'Connector' },
  { key: 'approval', label: 'Mutual approval' },
  { key: 'active', label: 'Active room' },
  { key: 'completed', label: 'Completed' },
];

export function IntroductionProgressRail({
  state,
  requiresConnector,
}: {
  state: IntroductionState;
  requiresConnector: boolean;
}) {
  const steps = requiresConnector ? RAIL_STEPS : RAIL_STEPS.filter((s) => s.key !== 'connector');
  const isClosedNegative = ['declined', 'expired', 'withdrawn', 'blocked', 'cancelled', 'failed'].includes(state);

  let activeIdx = 0;
  if (state === 'awaiting_connector_approval') activeIdx = steps.findIndex((s) => s.key === 'connector');
  else if (state === 'awaiting_participant_approvals' || state === 'mutually_approved' || state === 'identity_release_pending')
    activeIdx = steps.findIndex((s) => s.key === 'approval');
  else if (state === 'introduction_active' || state === 'meeting_scheduled')
    activeIdx = steps.findIndex((s) => s.key === 'active');
  else if (state === 'completed') activeIdx = steps.length - 1;
  else if (isClosedNegative) activeIdx = Math.max(0, steps.findIndex((s) => s.key === 'approval'));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <StatusLine
          tone={isClosedNegative ? 'danger' : isRevealedState(state) ? 'ok' : 'warn'}
          label={formatStateLabel(state)}
        />
      </div>
      <ol className="grid gap-2" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((step, i) => {
          const done = !isClosedNegative && (i < activeIdx || state === 'completed');
          const current = !isClosedNegative && i === activeIdx && state !== 'completed';
          const halted = isClosedNegative && i === activeIdx;
          return (
            <li key={step.key} className="space-y-1.5">
              <div
                className={clsx(
                  'h-1.5 w-full rounded-[2px]',
                  done
                    ? 'bg-tone-ok'
                    : current
                      ? 'bg-accent'
                      : halted
                        ? 'bg-tone-danger'
                        : 'bg-line',
                )}
              />
              <span
                className={clsx(
                  'flex items-center gap-1 text-[11px] leading-tight',
                  current || done ? 'font-medium text-ink' : halted ? 'font-medium text-tone-danger' : 'text-ink-muted',
                )}
              >
                {done && <Check className="h-3 w-3 text-tone-ok shrink-0" aria-hidden="true" />}
                {halted && <XCircle className="h-3 w-3 text-tone-danger shrink-0" aria-hidden="true" />}
                {current && <Clock className="h-3 w-3 text-accent shrink-0" aria-hidden="true" />}
                <span className="truncate">{step.label}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// 4. TrustProvenancePanel
export function TrustProvenancePanel({
  provenanceTier,
  freshnessDays,
  source,
  scopeLabel,
}: {
  provenanceTier: string;
  freshnessDays?: number;
  source?: string;
  scopeLabel?: string;
}) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-line pt-4 text-xs sm:grid-cols-4">
      <div>
        <dt className="text-ink-muted">Provenance</dt>
        <dd className="mt-0.5 font-medium text-ink">{formatProvenance(provenanceTier)}</dd>
      </div>
      <div>
        <dt className="text-ink-muted">Freshness</dt>
        <dd className="mt-0.5 font-medium text-ink">
          {typeof freshnessDays === 'number' ? formatRelativeDays(freshnessDays) : 'Recent'}
        </dd>
      </div>
      <div>
        <dt className="text-ink-muted">Source</dt>
        <dd className="mt-0.5 font-medium text-ink">{source || 'Authorized workspace'}</dd>
      </div>
      <div>
        <dt className="text-ink-muted">Disclosure</dt>
        <dd className="mt-0.5 font-medium text-ink">{scopeLabel || 'Blind until approved'}</dd>
      </div>
    </dl>
  );
}

// 5. MutualMatchCard
export function MutualMatchCard({
  match,
  onInspect,
  onPropose,
  proposing,
}: {
  match: MatchCandidate;
  onInspect?: () => void;
  onPropose?: () => void;
  proposing?: boolean;
}) {
  return (
    <article className="flex flex-col justify-between gap-4 border-b border-line py-5 first:pt-2 last:border-b-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <MetaLine
            items={[
              match.intentTitle,
              match.industry,
              match.region,
              formatProvenance(match.provenanceTier),
              match.isDemo && 'Demo record',
            ]}
          />
          <h3 className="text-base font-semibold text-ink">{match.anonymizedDescriptor}</h3>
          <p className="max-w-2xl text-sm leading-relaxed text-ink-secondary">
            {match.anonymizedSummary}
          </p>
        </div>
        <div className="flex shrink-0 items-baseline gap-2 sm:flex-col sm:items-end sm:gap-0.5">
          <span className="font-mono text-2xl font-semibold tabular-nums text-ink">
            {match.compositeScore}
          </span>
          <span className="text-[11px] text-ink-muted">
            {match.confidenceBand} confidence
          </span>
        </div>
      </div>

      {/* Compact 3-signal bar preview */}
      <div className="grid gap-3 sm:grid-cols-3">
        {match.signals.slice(0, 3).map((sig) => (
          <div key={sig.key} className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="truncate text-ink-secondary">{sig.label}</span>
              <span className="font-mono tabular-nums text-ink-muted">{sig.score}</span>
            </div>
            <div className="h-1 w-full rounded-[1px] bg-line">
              <div className="h-1 rounded-[1px] bg-accent" style={{ width: `${Math.min(100, sig.score)}%` }} />
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <MetaLine
          items={[
            formatRelativeDays(match.freshnessDays),
            match.hasConnectorPath ? 'Warm 2-hop connector path' : 'Direct blind proposal',
            match.status === 'proposed' ? 'Proposal already opened' : null,
          ]}
        />
        <div className="flex items-center gap-2">
          {onInspect && (
            <Button size="sm" variant="ghost" onClick={onInspect}>
              Inspect signals
            </Button>
          )}
          {onPropose && match.status !== 'proposed' && match.status !== 'suppressed' && (
            <Button size="sm" variant="primary" loading={proposing} onClick={onPropose}>
              <span>Propose blind intro</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>
    </article>
  );
}

// 6. AgentActivityChronicle
export function AgentActivityChronicle({ tasks }: { tasks: AgentTask[] }) {
  if (tasks.length === 0) {
    return <p className="py-6 text-sm text-ink-muted">No agent actions recorded yet.</p>;
  }
  return (
    <ol className="divide-y divide-line">
      {tasks.map((t) => (
        <li key={t.id} className="flex flex-col gap-1 py-3.5 first:pt-1 last:pb-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm text-ink">
              <span className="font-medium">{t.agentName}</span>{' '}
              <span className="text-ink-muted">· {t.purpose}</span>
            </p>
            <p className="text-xs leading-relaxed text-ink-secondary">{t.summary}</p>
            <MetaLine
              mono
              items={[
                t.source,
                `Policy: ${t.policyCheckResult}`,
                t.modelUsed ? `Model: ${t.modelUsed}` : null,
                t.latencyMs ? `${t.latencyMs}ms` : null,
              ]}
            />
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:flex-col sm:items-end sm:gap-1">
            <StatusLine
              tone={t.policyCheckResult === 'denied' || t.status === 'failed' ? 'danger' : 'ok'}
              label={t.policyCheckResult === 'denied' ? 'Blocked' : t.status}
            />
            <span className="font-mono text-[11px] tabular-nums text-ink-muted">
              {formatDateTime(t.createdAt)}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}

// 7. IntentConstellation
export function IntentConstellation({
  intents,
  onSelect,
}: {
  intents: IntentRecord[];
  onSelect: (intent: IntentRecord) => void;
}) {
  if (intents.length === 0) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {intents.slice(0, 6).map((intent) => (
        <button
          key={intent.id}
          type="button"
          onClick={() => onSelect(intent)}
          className="group flex flex-col justify-between gap-4 rounded-[6px] border border-line bg-surface p-5 text-left transition-colors hover:border-line-strong hover:bg-surface-muted/40 cursor-pointer"
        >
          <div className="space-y-2">
            <MetaLine
              items={[
                formatCategory(intent.category),
                `${intent.priority} priority`,
                `L${intent.autonomyLevel}`,
              ]}
            />
            <h3 className="text-sm font-semibold leading-snug text-ink group-hover:text-accent">
              {intent.title}
            </h3>
            <p className="line-clamp-2 text-xs leading-relaxed text-ink-muted">
              {intent.desiredOutcome}
            </p>
          </div>
          <div className="flex items-center justify-between border-t border-line pt-3 text-xs">
            <StatusLine
              tone={intent.status === 'active' ? 'ok' : intent.status === 'paused' ? 'warn' : 'neutral'}
              label={intent.status}
            />
            <span className="text-ink-muted">
              {intent.geographies[0] || 'Global'}
            </span>
          </div>
        </button>
      ))}
    </div>
  );
}

// 8. RelationshipPathExplorer
export function RelationshipPathExplorer({
  path,
  loading,
}: {
  path: Array<{ id: string; label: string; title: string; role: string; approvalRequired: boolean }>;
  loading?: boolean;
}) {
  if (loading) {
    return <p className="text-xs text-ink-muted">Computing shortest authorized path…</p>;
  }
  if (path.length === 0) {
    return (
      <p className="text-xs leading-relaxed text-ink-muted">
        No intermediate connection path is visible inside your authorized scope. You may still submit a direct blind proposal where policy permits.
      </p>
    );
  }
  return (
    <ol className="space-y-3">
      {path.map((step, idx) => (
        <li key={step.id} className="flex items-start gap-3">
          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-muted font-mono text-[11px] text-ink">
            {idx}
          </span>
          <div className="min-w-0 flex-1 border-b border-line pb-3 last:border-b-0">
            <p className="text-xs font-semibold text-ink">{step.label}</p>
            <MetaLine
              items={[
                step.role,
                step.title,
                step.approvalRequired ? 'Approval required' : 'Origin',
              ]}
            />
          </div>
        </li>
      ))}
    </ol>
  );
}
