import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { CalendarClock, MessageSquare, ShieldCheck, Sparkles } from 'lucide-react';
import type { IntroductionMessage, IntroductionRoom as Room } from '../../lib/types';
import { Button, Field, Input, Select, Surface, Textarea } from '../ui';

export interface IntroductionRoomProps {
  room: Room | null;
  brief?: string | null;
  schedulingOptions?: string[];
  messages?: IntroductionMessage[];
  activityLog?: Array<{ id: string; label: string; detail: string; createdAt: string }>;
  contactSharingConsented?: boolean;
  onToggleContactSharing?: (next: boolean) => void;
  onSendMessage?: (body: string) => void;
  onSchedule?: (slot: string) => void;
  onFeedback?: (rating: number, notes: string) => void;
  className?: string;
}

export function IntroductionRoom({
  room,
  brief,
  schedulingOptions = [],
  messages = [],
  activityLog = [],
  contactSharingConsented = false,
  onToggleContactSharing,
  onSendMessage,
  onSchedule,
  onFeedback,
  className,
}: IntroductionRoomProps) {
  const [draft, setDraft] = useState('');
  const [slot, setSlot] = useState(schedulingOptions[0] ?? '');
  const [rating, setRating] = useState(5);
  const [notes, setNotes] = useState('');

  const effectiveBrief = brief ?? room?.brief ?? '';
  const effectiveTopics = room?.suggestedTopics ?? [];
  const effectiveSlots = schedulingOptions.length ? schedulingOptions : room?.schedulingOptions ?? [];
  const effectiveMessages = messages.length ? messages : room?.messages ?? [];

  return (
    <div className={clsx('space-y-6', className)}>
      <Surface padding="lg" className="space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-warm">Introduction room</p>
            <h2 className="text-xl font-semibold text-ink">Coordinated workspace</h2>
            <p className="text-sm leading-relaxed text-ink-muted">
              Both parties have mutually approved this introduction. Contact details remain separate until explicitly shared.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-tone-ok">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Mutually approved
          </span>
        </div>

        {effectiveBrief && (
          <div className="space-y-1.5 border-t border-line pt-4">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-muted">Shared brief</p>
            <p className="text-sm leading-relaxed text-ink-secondary">{effectiveBrief}</p>
          </div>
        )}

        {effectiveTopics.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-muted">Suggested topics</p>
            <ul className="flex flex-wrap gap-2">
              {effectiveTopics.map((t) => (
                <li key={t} className="rounded-[3px] border border-line bg-surface-muted px-2.5 py-1 text-xs text-ink-secondary">
                  {t}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-[5px] border border-line bg-surface-muted/60 px-4 py-3">
          <div className="space-y-0.5">
            <p className="text-sm font-medium text-ink">Share contact details</p>
            <p className="text-xs text-ink-muted">
              Separate consent. Does not affect the introduction approval already recorded.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={contactSharingConsented}
            aria-label="Share contact details toggle"
            onClick={() => onToggleContactSharing?.(!contactSharingConsented)}
            className={clsx(
              'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors',
              contactSharingConsented ? 'border-accent bg-accent' : 'border-line-strong bg-surface',
            )}
          >
            <span
              className={clsx(
                'inline-block h-4 w-4 rounded-full transition-transform',
                contactSharingConsented ? 'translate-x-5.5 bg-accent-ink' : 'translate-x-0.5 bg-ink-muted',
              )}
            />
          </button>
        </div>
      </Surface>

      <div className="grid gap-6 lg:grid-cols-2">
        <Surface padding="md" className="space-y-4">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-warm" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-ink">Scheduling</h3>
          </div>
          {effectiveSlots.length > 0 ? (
            <div className="space-y-2">
              <Field label="Proposed slot">
                <Select value={slot} onChange={(e) => setSlot(e.target.value)}>
                  {effectiveSlots.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button size="sm" variant="primary" onClick={() => onSchedule?.(slot)}>
                Confirm slot
              </Button>
            </div>
          ) : (
            <p className="text-xs text-ink-muted">No scheduling options proposed yet.</p>
          )}
        </Surface>

        <Surface padding="md" className="space-y-4">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-warm" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-ink">Messages</h3>
          </div>
          <div className="max-h-48 space-y-2 overflow-y-auto">
            {effectiveMessages.length === 0 && (
              <p className="text-xs text-ink-muted">No messages yet. Start the conversation.</p>
            )}
            {effectiveMessages.map((m) => (
              <div key={m.id} className="rounded-[4px] border border-line bg-surface-muted/40 px-3 py-2">
                <p className="text-[11px] font-medium text-ink-secondary">
                  {m.senderName} · {m.senderRole}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-ink">{m.body}</p>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Write a message"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && draft.trim()) {
                  onSendMessage?.(draft.trim());
                  setDraft('');
                }
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                if (draft.trim()) {
                  onSendMessage?.(draft.trim());
                  setDraft('');
                }
              }}
            >
              Send
            </Button>
          </div>
        </Surface>
      </div>

      {activityLog.length > 0 && (
        <Surface padding="md" className="space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-warm" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-ink">Activity log</h3>
          </div>
          <ol className="space-y-2">
            {activityLog.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 border-b border-line pb-2 last:border-b-0 last:pb-0">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink">{a.label}</p>
                  <p className="text-xs text-ink-muted">{a.detail}</p>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-ink-muted">{a.createdAt}</span>
              </li>
            ))}
          </ol>
        </Surface>
      )}

      {onFeedback && (
        <Surface padding="md" className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Feedback</h3>
          <div className="flex items-center gap-2">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={rating === n}
                onClick={() => setRating(n)}
                className={clsx(
                  'h-8 w-8 rounded-[4px] border text-xs font-medium transition-colors',
                  rating === n ? 'border-accent bg-accent text-accent-ink' : 'border-line text-ink-muted hover:text-ink',
                )}
              >
                {n}
              </button>
            ))}
          </div>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="What worked, what didn't?" />
          <Button size="sm" variant="secondary" onClick={() => onFeedback(rating, notes)}>
            Submit feedback
          </Button>
        </Surface>
      )}
    </div>
  );
}

export default IntroductionRoom;