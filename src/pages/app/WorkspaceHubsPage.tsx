import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  BookmarkPlus,
  Calendar,
  CalendarPlus,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Gift,
  Plus,
  Sparkles,
  Star,
  Trash2,
  Wine,
  X,
} from 'lucide-react';
import { apiDownload, apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { copyText, formatDate, formatDateTime } from '../../lib/format';
import {
  Alert,
  Button,
  Dialog,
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
  Switch,
  Textarea,
  useToast,
} from '../../components/ui';

// ============================================================================
// 1. TEMPLATES & PLAYBOOKS (/app/templates)
// ============================================================================

interface IntroTemplate {
  id: string;
  title: string;
  category: 'double_opt_in' | 'connector_ask' | 'follow_up' | 'meeting_agenda' | 'decline_note';
  subject: string;
  body: string;
  isShared: boolean;
  isFavorite: boolean;
  updatedAt: string;
}

const TEMPLATE_CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'double_opt_in', label: 'Double opt-in' },
  { value: 'connector_ask', label: 'Connector ask' },
  { value: 'follow_up', label: 'Follow-up' },
  { value: 'meeting_agenda', label: 'Agenda' },
  { value: 'decline_note', label: 'Decline note' },
];

export function TemplatesPage() {
  const { pushToast } = useToast();
  const [items, setItems] = useState<IntroTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [tplCat, setTplCat] = useState<IntroTemplate['category']>('double_opt_in');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [isShared, setIsShared] = useState(true);
  const [saving, setSaving] = useState(false);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiKind, setAiKind] = useState<IntroTemplate['category']>('double_opt_in');
  const [aiTopic, setAiTopic] = useState('');
  const [aiContext, setAiContext] = useState('');
  const [aiTone, setAiTone] = useState<'warm' | 'concise' | 'executive'>('executive');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiDraft, setAiDraft] = useState<{ subject: string; body: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<{ templates: IntroTemplate[] }>('/api/v1/templates');
      setItems(res.templates);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load templates.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = category === 'all' ? items : items.filter((t) => t.category === category);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiJson('/api/v1/templates', {
        method: 'POST',
        body: JSON.stringify({ title, category: tplCat, subject, body, isShared }),
      });
      pushToast('Template saved to library.', 'ok');
      setCreateOpen(false);
      setTitle('');
      setSubject('');
      setBody('');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create template.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const toggleFavorite = async (t: IntroTemplate) => {
    try {
      const res = await apiJson<{ template: IntroTemplate }>(`/api/v1/templates/${t.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isFavorite: !t.isFavorite }),
      });
      setItems((prev) => prev.map((x) => (x.id === t.id ? res.template : x)));
    } catch {
      pushToast('Unable to update favorite.', 'danger');
    }
  };

  const handleCopy = async (t: IntroTemplate) => {
    const text = t.subject ? `Subject: ${t.subject}\n\n${t.body}` : t.body;
    const ok = await copyText(text);
    pushToast(
      ok ? `Copied “${t.title}” to clipboard.` : 'Clipboard access is unavailable. Select and copy the text manually.',
      ok ? 'ok' : 'danger',
    );
  };

  const handleDuplicate = async (id: string) => {
    try {
      await apiJson(`/api/v1/templates/${id}/duplicate`, { method: 'POST' });
      pushToast('Template duplicated.', 'ok');
      await load();
    } catch {
      pushToast('Unable to duplicate template.', 'danger');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiJson(`/api/v1/templates/${id}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((x) => x.id !== id));
      pushToast('Template removed.', 'info');
    } catch {
      pushToast('Unable to delete template.', 'danger');
    }
  };

  const handleGenerateDraft = async (e: FormEvent) => {
    e.preventDefault();
    setAiLoading(true);
    setAiDraft(null);
    try {
      const res = await apiJson<{ subject: string; body: string }>('/api/v1/ai/draft-message', {
        method: 'POST',
        body: JSON.stringify({
          kind: aiKind,
          topic: aiTopic,
          recipientContext: aiContext || 'Anonymized professional counterparty',
          tone: aiTone,
        }),
      });
      setAiDraft({ subject: res.subject, body: res.body });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to generate draft.', 'danger');
    } finally {
      setAiLoading(false);
    }
  };

  const handleSaveAiDraft = async () => {
    if (!aiDraft) return;
    setSaving(true);
    try {
      await apiJson('/api/v1/templates', {
        method: 'POST',
        body: JSON.stringify({
          title: `${aiTopic.slice(0, 80)} (Draft)`,
          category: aiKind,
          subject: aiDraft.subject,
          body: aiDraft.body,
          isShared: true,
        }),
      });
      pushToast('Draft saved as a reusable template.', 'ok');
      setAiOpen(false);
      setAiDraft(null);
      setAiTopic('');
      setAiContext('');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to save draft.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Workflows"
        title="Templates & Playbooks"
        description="Reusable, high-trust correspondence scripts for double opt-in asks, connector notes, meeting agendas, and graceful declines."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setAiOpen(true)}>
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI Draft Writer</span>
            </Button>
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              <span>New template</span>
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl items={TEMPLATE_CATEGORIES} value={category} onChange={setCategory} />
        <p className="font-mono text-[11px] text-ink-muted">
          Placeholders: {'{{topic}}'} · {'{{recipient}}'} · {'{{mutual_signal}}'}
        </p>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-52" />)}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          title="No templates in this category"
          description="Create a reusable template or compose one with the AI Draft Writer."
          action={<Button size="sm" onClick={() => setCreateOpen(true)}>New template</Button>}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visible.map((t) => (
            <Surface key={t.id} className="flex flex-col justify-between gap-4">
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <MetaLine
                      items={[
                        t.category.replace(/_/g, ' '),
                        t.isShared ? 'Workspace shared' : 'Private',
                        formatDate(t.updatedAt),
                      ]}
                    />
                    <h2 className="mt-1 text-base font-semibold text-ink">{t.title}</h2>
                  </div>
                  <button
                    type="button"
                    aria-label={t.isFavorite ? 'Remove favorite' : 'Mark as favorite'}
                    onClick={() => toggleFavorite(t)}
                    className={`rounded-[4px] p-1.5 cursor-pointer transition-colors ${
                      t.isFavorite ? 'text-warm' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <Star className="h-4 w-4" fill={t.isFavorite ? 'currentColor' : 'none'} />
                  </button>
                </div>
                {t.subject && (
                  <p className="text-xs font-medium text-ink-secondary">
                    Subject: <span className="font-normal">{t.subject}</span>
                  </p>
                )}
                <p className="whitespace-pre-line rounded-[4px] border border-line bg-surface-muted/40 p-3 text-xs leading-relaxed text-ink-secondary">
                  {t.body}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => handleCopy(t)}>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => handleDuplicate(t.id)}>
                    <FileText className="h-3.5 w-3.5" />
                    <span>Duplicate</span>
                  </Button>
                </div>
                <Button size="sm" variant="ghost" onClick={() => handleDelete(t.id)} aria-label={`Delete ${t.title}`}>
                  <Trash2 className="h-3.5 w-3.5 text-ink-muted" />
                </Button>
              </div>
            </Surface>
          ))}
        </div>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New correspondence template"
        description="Use tokens like {{topic}}, {{recipient}}, or {{mutual_signal}} when saving scripts."
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <Field label="Template title" required>
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Warm co-investor double opt-in" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category">
              <Select value={tplCat} onChange={(e) => setTplCat(e.target.value as IntroTemplate['category'])}>
                {TEMPLATE_CATEGORIES.filter((c) => c.value !== 'all').map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </Select>
            </Field>
            <div className="flex items-end pb-2">
              <div className="flex w-full items-center justify-between gap-3">
                <span className="text-xs text-ink-secondary">Share with workspace</span>
                <Switch checked={isShared} onChange={setIsShared} label="Share with workspace" />
              </div>
            </div>
          </div>
          <Field label="Subject line">
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Quick permission check: {{topic}}" />
          </Field>
          <Field label="Message body" required>
            <Textarea required minLength={10} rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write a concise, restrained note…" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={saving}>Save template</Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="AI Correspondence Writer"
        description="Compose an understated, privacy-safe draft on the server without exposing confidential identities."
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleGenerateDraft} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Message kind">
              <Select value={aiKind} onChange={(e) => setAiKind(e.target.value as IntroTemplate['category'])}>
                {TEMPLATE_CATEGORIES.filter((c) => c.value !== 'all').map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Tone">
              <Select value={aiTone} onChange={(e) => setAiTone(e.target.value as 'warm' | 'concise' | 'executive')}>
                <option value="executive">Executive & measured</option>
                <option value="warm">Warm & collegial</option>
                <option value="concise">Concise (under 80 words)</option>
              </Select>
            </Field>
          </div>
          <Field label="Topic or purpose" required>
            <Input required minLength={3} value={aiTopic} onChange={(e) => setAiTopic(e.target.value)} placeholder="Grid-scale battery storage Series A co-investment" />
          </Field>
          <Field label="Counterparty context (anonymized)">
            <Input value={aiContext} onChange={(e) => setAiContext(e.target.value)} placeholder="European infrastructure partner, mandate in climate hardware" />
          </Field>
          <Button type="submit" variant="primary" loading={aiLoading}>
            <Sparkles className="h-3.5 w-3.5" />
            <span>Generate draft</span>
          </Button>
        </form>

        {aiDraft && (
          <div className="mt-5 space-y-3 border-t border-line pt-4">
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-warm">Generated preview</p>
            <div className="space-y-2 rounded-[4px] border border-line bg-surface-muted/40 p-3.5 text-xs">
              <p className="font-semibold text-ink">Subject: {aiDraft.subject}</p>
              <p className="whitespace-pre-line leading-relaxed text-ink-secondary">{aiDraft.body}</p>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  const ok = await copyText(`Subject: ${aiDraft.subject}\n\n${aiDraft.body}`);
                  pushToast(ok ? 'Draft copied.' : 'Clipboard access is unavailable. Copy the draft manually.', ok ? 'ok' : 'danger');
                }}
              >
                <Copy className="h-3.5 w-3.5" /> Copy
              </Button>
              <Button size="sm" variant="primary" loading={saving} onClick={handleSaveAiDraft}>
                Save as template
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

// ============================================================================
// 2. MEETINGS & SCHEDULING (/app/meetings)
// ============================================================================

interface MeetingRecord {
  id: string;
  title: string;
  attendeeLabel: string;
  scheduledAt: string;
  durationMinutes: number;
  timezone: string;
  locationOrLink: string;
  agenda: string;
  status: 'proposed' | 'confirmed' | 'completed' | 'cancelled';
}

interface MeetingPrepDossier {
  objective: string;
  talkingPoints: string[];
  diligenceQuestions: string[];
  suggestedFollowUp: string;
}

export function MeetingsPage() {
  const { pushToast } = useToast();
  const [items, setItems] = useState<MeetingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [attendee, setAttendee] = useState('');
  const [when, setWhen] = useState(() => new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 16));
  const [duration, setDuration] = useState(30);
  const [location, setLocation] = useState('Private video room');
  const [agenda, setAgenda] = useState('');
  const [saving, setSaving] = useState(false);

  const [prepTarget, setPrepTarget] = useState<MeetingRecord | null>(null);
  const [prepLoading, setPrepLoading] = useState(false);
  const [prep, setPrep] = useState<MeetingPrepDossier | null>(null);

  const [followTarget, setFollowTarget] = useState<MeetingRecord | null>(null);
  const [followLoading, setFollowLoading] = useState(false);
  const [followDraft, setFollowDraft] = useState<{ subject: string; body: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<{ meetings: MeetingRecord[] }>('/api/v1/meetings');
      setItems(res.meetings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load meetings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiJson('/api/v1/meetings', {
        method: 'POST',
        body: JSON.stringify({
          title,
          attendeeLabel: attendee,
          scheduledAt: new Date(when).toISOString(),
          durationMinutes: duration,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          locationOrLink: location,
          agenda,
        }),
      });
      pushToast('Meeting scheduled.', 'ok');
      setOpen(false);
      setTitle('');
      setAttendee('');
      setAgenda('');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to schedule meeting.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const updateStatus = async (id: string, status: MeetingRecord['status']) => {
    try {
      const res = await apiJson<{ meeting: MeetingRecord }>(`/api/v1/meetings/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setItems((prev) => prev.map((m) => (m.id === id ? res.meeting : m)));
      pushToast(`Meeting marked ${status}.`, 'ok');
    } catch {
      pushToast('Unable to update meeting.', 'danger');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiJson(`/api/v1/meetings/${id}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((m) => m.id !== id));
      pushToast('Meeting removed.', 'info');
    } catch {
      pushToast('Unable to delete meeting.', 'danger');
    }
  };

  const handleDownloadIcs = async (m: MeetingRecord) => {
    try {
      await apiDownload(`/api/v1/meetings/${m.id}/ics`, `tessera-meeting-${m.id}.ics`);
      pushToast('Calendar invite (.ics) downloaded.', 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Download failed.', 'danger');
    }
  };

  const handleOpenPrep = async (m: MeetingRecord) => {
    setPrepTarget(m);
    setPrep(null);
    setPrepLoading(true);
    try {
      const res = await apiJson<MeetingPrepDossier>('/api/v1/ai/meeting-prep', {
        method: 'POST',
        body: JSON.stringify({ title: m.title, attendeeLabel: m.attendeeLabel, agenda: m.agenda }),
      });
      setPrep(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to generate meeting prep.', 'danger');
    } finally {
      setPrepLoading(false);
    }
  };

  const handleDraftFollowUp = async (m: MeetingRecord) => {
    setFollowTarget(m);
    setFollowDraft(null);
    setFollowLoading(true);
    try {
      const res = await apiJson<{ subject: string; body: string }>('/api/v1/ai/draft-message', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'follow_up',
          topic: m.title,
          recipientContext: `Attendee: ${m.attendeeLabel}. ${m.agenda || 'Thank them for the conversation and propose a concise next step.'}`,
          tone: 'warm',
        }),
      });
      setFollowDraft(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to draft follow-up note.', 'danger');
    } finally {
      setFollowLoading(false);
    }
  };

  const statusTone = (st: MeetingRecord['status']): 'ok' | 'warn' | 'danger' | 'neutral' =>
    st === 'confirmed' || st === 'completed' ? 'ok' : st === 'cancelled' ? 'danger' : 'warn';

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Workflows"
        title="Meetings & Scheduling"
        description="Coordinate post-reveal conversations, export RFC-5545 calendar invites (.ics), and prepare concise briefing dossiers."
        actions={
          <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
            <CalendarPlus className="h-3.5 w-3.5" />
            <span>Schedule meeting</span>
          </Button>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading ? (
        <Skeleton className="h-72 w-full" />
      ) : items.length === 0 ? (
        <EmptyState
          title="No meetings scheduled"
          description="Schedule a call after a mutual introduction to generate an .ics invite and briefing dossier."
          action={<Button size="sm" onClick={() => setOpen(true)}>Schedule meeting</Button>}
        />
      ) : (
        <div className="space-y-3">
          {items.map((m) => (
            <Surface key={m.id} className="space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <MetaLine
                    items={[
                      formatDateTime(m.scheduledAt),
                      `${m.durationMinutes} min`,
                      m.timezone,
                      m.locationOrLink,
                    ]}
                  />
                  <h2 className="text-base font-semibold text-ink">{m.title}</h2>
                  <p className="text-xs text-ink-secondary">With: {m.attendeeLabel}</p>
                </div>
                <StatusLine tone={statusTone(m.status)} label={m.status} />
              </div>

              {m.agenda && (
                <p className="border-t border-line pt-3 text-xs leading-relaxed text-ink-muted">
                  Agenda: {m.agenda}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  {m.status === 'proposed' && (
                    <Button size="sm" variant="primary" onClick={() => updateStatus(m.id, 'confirmed')}>
                      Confirm
                    </Button>
                  )}
                  {(m.status === 'proposed' || m.status === 'confirmed') && (
                    <Button size="sm" variant="secondary" onClick={() => updateStatus(m.id, 'completed')}>
                      Complete
                    </Button>
                  )}
                  {m.status !== 'cancelled' && m.status !== 'completed' && (
                    <Button size="sm" variant="ghost" onClick={() => updateStatus(m.id, 'cancelled')}>
                      Cancel
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" onClick={() => handleDownloadIcs(m)}>
                    <Download className="h-3.5 w-3.5" />
                    <span>Download .ics</span>
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => handleOpenPrep(m)}>
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>AI Prep Dossier</span>
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => handleDraftFollowUp(m)}>
                    <FileText className="h-3.5 w-3.5" />
                    <span>Draft follow-up</span>
                  </Button>
                </div>
                <Button size="sm" variant="ghost" onClick={() => handleDelete(m.id)} aria-label={`Delete ${m.title}`}>
                  <Trash2 className="h-3.5 w-3.5 text-ink-muted" />
                </Button>
              </div>
            </Surface>
          ))}
        </div>
      )}

      <Dialog open={open} onClose={() => setOpen(false)} title="Schedule meeting">
        <form onSubmit={handleCreate} className="space-y-4">
          <Field label="Meeting title" required>
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Introductory walkthrough · Grid storage" />
          </Field>
          <Field label="Attendee name or descriptor" required>
            <Input required value={attendee} onChange={(e) => setAttendee(e.target.value)} placeholder="Dr. Elena Vance, Nordic Grid" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Date & time" required>
              <Input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} />
            </Field>
            <Field label="Duration (minutes)">
              <Select value={String(duration)} onChange={(e) => setDuration(Number(e.target.value))}>
                <option value="20">20 minutes</option>
                <option value="30">30 minutes</option>
                <option value="45">45 minutes</option>
                <option value="60">60 minutes</option>
              </Select>
            </Field>
          </div>
          <Field label="Location or meeting room">
            <Input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Private video room / London Mayfair" />
          </Field>
          <Field label="Agenda">
            <Textarea rows={3} value={agenda} onChange={(e) => setAgenda(e.target.value)} placeholder="Key questions, shared overlap, and desired next step…" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={saving}>Schedule</Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={Boolean(prepTarget)}
        onClose={() => setPrepTarget(null)}
        title={prepTarget ? `Prep dossier · ${prepTarget.title}` : 'Prep dossier'}
        description={prepTarget ? `Prepared strictly from meeting notes with ${prepTarget.attendeeLabel}.` : ''}
        maxWidth="max-w-xl"
      >
        {prepLoading ? (
          <Skeleton className="h-44 w-full" />
        ) : !prep ? (
          <p className="text-xs text-ink-muted">Unable to generate a briefing right now.</p>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="space-y-1">
              <p className="font-semibold uppercase tracking-[0.1em] text-warm">Objective</p>
              <p className="leading-relaxed text-ink-secondary">{prep.objective}</p>
            </div>
            <div className="space-y-1.5 border-t border-line pt-3">
              <p className="font-semibold uppercase tracking-[0.1em] text-warm">Talking points</p>
              <ul className="list-disc space-y-1 pl-4 text-ink-secondary">
                {prep.talkingPoints.map((pt, i) => <li key={i}>{pt}</li>)}
              </ul>
            </div>
            <div className="space-y-1.5 border-t border-line pt-3">
              <p className="font-semibold uppercase tracking-[0.1em] text-warm">Diligence questions</p>
              <ul className="list-disc space-y-1 pl-4 text-ink-secondary">
                {prep.diligenceQuestions.map((q, i) => <li key={i}>{q}</li>)}
              </ul>
            </div>
            <div className="space-y-1 border-t border-line pt-3">
              <p className="font-semibold uppercase tracking-[0.1em] text-warm">Suggested follow-up</p>
              <p className="leading-relaxed text-ink-secondary">{prep.suggestedFollowUp}</p>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(followTarget)}
        onClose={() => setFollowTarget(null)}
        title={followTarget ? `Follow-up draft · ${followTarget.title}` : 'Follow-up draft'}
        description={followTarget ? `Review and copy before sending to ${followTarget.attendeeLabel}. Nothing is sent automatically.` : ''}
        maxWidth="max-w-xl"
      >
        {followLoading ? (
          <Skeleton className="h-44 w-full" />
        ) : !followDraft ? (
          <p className="text-xs text-ink-muted">Unable to generate a follow-up draft right now.</p>
        ) : (
          <div className="space-y-4">
            <Field label="Subject">
              <Input
                value={followDraft.subject}
                onChange={(e) => setFollowDraft({ ...followDraft, subject: e.target.value })}
              />
            </Field>
            <Field label="Message">
              <Textarea
                rows={7}
                value={followDraft.body}
                onChange={(e) => setFollowDraft({ ...followDraft, body: e.target.value })}
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setFollowTarget(null)}>Close</Button>
              <Button
                variant="primary"
                onClick={async () => {
                  const text = followDraft.subject ? `Subject: ${followDraft.subject}\n\n${followDraft.body}` : followDraft.body;
                  const ok = await copyText(text);
                  pushToast(
                    ok ? 'Follow-up draft copied to clipboard.' : 'Clipboard access is unavailable. Copy the draft manually.',
                    ok ? 'ok' : 'danger',
                  );
                }}
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Copy draft</span>
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

// ============================================================================
// 3. FOLLOW-UP TASKS & SAVED VIEWS (/app/tasks)
// ============================================================================

interface TaskRecord {
  id: string;
  title: string;
  notes: string;
  priority: 'high' | 'medium' | 'low';
  dueAt: string | null;
  linkedLabel: string | null;
  status: 'open' | 'done';
  createdAt: string;
}

interface SavedView {
  id: string;
  module: string;
  name: string;
  filters: Record<string, string>;
}

export function TasksPage() {
  const { pushToast } = useToast();
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [views, setViews] = useState<SavedView[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('open');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<TaskRecord['priority']>('medium');
  const [dueAt, setDueAt] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const [viewName, setViewName] = useState('');
  const [savingView, setSavingView] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [tRes, vRes] = await Promise.all([
        apiJson<{ tasks: TaskRecord[] }>('/api/v1/tasks'),
        apiJson<{ views: SavedView[] }>('/api/v1/saved-views?module=tasks'),
      ]);
      setTasks(tRes.tasks);
      setViews(vRes.views);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load tasks.');
      pushToast(err instanceof Error ? err.message : 'Unable to load tasks.', 'danger');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiJson<{ task: TaskRecord }>('/api/v1/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title,
          priority,
          dueAt: dueAt ? new Date(dueAt).toISOString() : null,
          notes,
        }),
      });
      setTasks((prev) => [res.task, ...prev]);
      setTitle('');
      setNotes('');
      setDueAt('');
      pushToast('Task added.', 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to add task.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const toggleTask = async (t: TaskRecord) => {
    const next = t.status === 'done' ? 'open' : 'done';
    try {
      const res = await apiJson<{ task: TaskRecord }>(`/api/v1/tasks/${t.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      setTasks((prev) => prev.map((x) => (x.id === t.id ? res.task : x)));
    } catch {
      pushToast('Unable to update task.', 'danger');
    }
  };

  const deleteTask = async (id: string) => {
    try {
      await apiJson(`/api/v1/tasks/${id}`, { method: 'DELETE' });
      setTasks((prev) => prev.filter((x) => x.id !== id));
    } catch {
      pushToast('Unable to delete task.', 'danger');
    }
  };

  const handleSaveView = async (e: FormEvent) => {
    e.preventDefault();
    if (!viewName.trim()) return;
    setSavingView(true);
    try {
      const res = await apiJson<{ view: SavedView }>('/api/v1/saved-views', {
        method: 'POST',
        body: JSON.stringify({
          module: 'tasks',
          name: viewName.trim(),
          filters: { status: statusFilter, priority: priorityFilter },
        }),
      });
      setViews((prev) => [res.view, ...prev]);
      setViewName('');
      pushToast('Saved filter view.', 'ok');
    } catch {
      pushToast('Unable to save view.', 'danger');
    } finally {
      setSavingView(false);
    }
  };

  const deleteView = async (id: string) => {
    try {
      await apiJson(`/api/v1/saved-views/${id}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete view.', 'danger');
      return;
    }
    setViews((prev) => prev.filter((v) => v.id !== id));
  };

  const visible = useMemo(() => {
    return tasks.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
      return true;
    });
  }, [tasks, statusFilter, priorityFilter]);

  const overdueCount = tasks.filter(
    (t) => t.status === 'open' && t.dueAt && new Date(t.dueAt).getTime() < Date.now(),
  ).length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Workflows"
        title="Follow-Up Tasks"
        description="Private action items linked to introductions, diligence rooms, and salon conversations."
      />
      {loadError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {loadError}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}

      {overdueCount > 0 && (
        <Alert tone="warn" title={`${overdueCount} overdue follow-up${overdueCount === 1 ? '' : 's'}`}>
          Review past-due items below to keep active introduction momentum intact.
        </Alert>
      )}

      <Surface>
        <form onSubmit={handleAdd} className="grid gap-3 sm:grid-cols-12 sm:items-end">
          <Field label="Quick-add task" required className="sm:col-span-5">
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Send thank-you note to connector" />
          </Field>
          <Field label="Priority" className="sm:col-span-2">
            <Select value={priority} onChange={(e) => setPriority(e.target.value as TaskRecord['priority'])}>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </Select>
          </Field>
          <Field label="Due date" className="sm:col-span-3">
            <Input type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Button type="submit" variant="primary" className="w-full" loading={saving}>
              <Plus className="h-3.5 w-3.5" /> Add
            </Button>
          </div>
          <Field label="Notes (optional)" className="sm:col-span-12">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Context, promise made, or link label" />
          </Field>
        </form>
      </Surface>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            items={[
              { value: 'open', label: 'Open' },
              { value: 'done', label: 'Done' },
              { value: 'all', label: 'All' },
            ]}
            value={statusFilter}
            onChange={setStatusFilter}
          />
          <Select
            aria-label="Filter by priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="w-36"
          >
            <option value="all">All priorities</option>
            <option value="high">High priority</option>
            <option value="medium">Medium priority</option>
            <option value="low">Low priority</option>
          </Select>
        </div>

        <form onSubmit={handleSaveView} className="flex items-center gap-2">
          <Input
            aria-label="Saved view name"
            value={viewName}
            onChange={(e) => setViewName(e.target.value)}
            placeholder="Save current view…"
            className="w-44"
          />
          <Button type="submit" size="sm" variant="secondary" loading={savingView}>
            <BookmarkPlus className="h-3.5 w-3.5" /> Save
          </Button>
        </form>
      </div>

      {views.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-ink-muted">Saved views:</span>
          {views.map((v) => (
            <span
              key={v.id}
              className="inline-flex items-center gap-1 rounded-[4px] border border-line bg-surface px-2.5 py-1 text-ink"
            >
              <button
                type="button"
                className="cursor-pointer hover:text-accent"
                onClick={() => {
                  setStatusFilter(v.filters.status || 'open');
                  setPriorityFilter(v.filters.priority || 'all');
                }}
              >
                {v.name}
              </button>
              <button
                type="button"
                aria-label={`Remove view ${v.name}`}
                className="text-ink-muted hover:text-tone-danger cursor-pointer"
                onClick={() => deleteView(v.id)}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {loading ? (
        <Skeleton className="h-60 w-full" />
      ) : visible.length === 0 ? (
        <EmptyState title="No tasks match this filter" description="Add a follow-up above or switch your saved view." />
      ) : (
        <Surface padding="none" className="divide-y divide-line">
          {visible.map((t) => {
            const isOverdue = t.status === 'open' && t.dueAt && new Date(t.dueAt).getTime() < Date.now();
            return (
              <div key={t.id} className="flex items-start justify-between gap-3 px-5 py-3.5">
                <div className="flex items-start gap-3 min-w-0">
                  <button
                    type="button"
                    aria-label={t.status === 'done' ? 'Mark task open' : 'Mark task done'}
                    onClick={() => toggleTask(t)}
                    className={`mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-[3px] border cursor-pointer ${
                      t.status === 'done'
                        ? 'border-accent bg-accent text-accent-ink'
                        : 'border-line-strong bg-surface'
                    }`}
                  >
                    {t.status === 'done' && <Check className="h-3 w-3" />}
                  </button>
                  <div className="min-w-0 space-y-1">
                    <p className={`text-sm font-medium ${t.status === 'done' ? 'line-through text-ink-muted' : 'text-ink'}`}>
                      {t.title}
                    </p>
                    {t.notes && <p className="text-xs text-ink-secondary">{t.notes}</p>}
                    <MetaLine
                      items={[
                        `${t.priority} priority`,
                        t.dueAt ? `Due ${formatDate(t.dueAt)}` : 'No due date',
                        t.linkedLabel,
                      ]}
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isOverdue && <StatusLine tone="danger" label="Overdue" />}
                  <Button size="sm" variant="ghost" onClick={() => deleteTask(t.id)} aria-label={`Delete ${t.title}`}>
                    <Trash2 className="h-3.5 w-3.5 text-ink-muted" />
                  </Button>
                </div>
              </div>
            );
          })}
        </Surface>
      )}
    </div>
  );
}

// ============================================================================
// 4. CURATED SALONS & EVENTS (/app/events)
// ============================================================================

interface SalonEvent {
  id: string;
  title: string;
  description: string;
  format: 'dinner' | 'roundtable' | 'summit' | 'virtual';
  location: string;
  startsAt: string;
  capacity: number;
  attendingCount: number;
  myRsvp: { status: 'attending' | 'interested' | 'declined'; openToBlindMatch: boolean } | null;
}

export function EventsPage() {
  const { pushToast } = useToast();
  const [items, setItems] = useState<SalonEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [format, setFormat] = useState<SalonEvent['format']>('roundtable');
  const [location, setLocation] = useState('');
  const [startsAt, setStartsAt] = useState(() => new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 16));
  const [capacity, setCapacity] = useState(16);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiJson<{ events: SalonEvent[] }>('/api/v1/events');
      setItems(res.events);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load salons.');
      pushToast(err instanceof Error ? err.message : 'Unable to load salons.', 'danger');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiJson('/api/v1/events', {
        method: 'POST',
        body: JSON.stringify({
          title,
          description,
          format,
          location,
          startsAt: new Date(startsAt).toISOString(),
          capacity,
        }),
      });
      pushToast('Salon created.', 'ok');
      setOpen(false);
      setTitle('');
      setDescription('');
      setLocation('');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create salon.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const handleRsvp = async (
    eventId: string,
    status: 'attending' | 'interested' | 'declined',
    openToBlindMatch: boolean,
  ) => {
    try {
      await apiJson(`/api/v1/events/${eventId}/rsvp`, {
        method: 'POST',
        body: JSON.stringify({ status, openToBlindMatch }),
      });
      pushToast(`RSVP updated to ${status}.`, 'ok');
      await load();
    } catch {
      pushToast('Unable to save RSVP.', 'danger');
    }
  };

  const handleCreateIntent = async (evt: SalonEvent) => {
    try {
      await apiJson(`/api/v1/events/${evt.id}/create-intent`, { method: 'POST' });
      pushToast(`Created event-specific matching intent for “${evt.title}”. Open Intentions to refine.`, 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to create event intent.', 'danger');
    }
  };

  return (
    <div className="space-y-6">
      {loadError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {loadError}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}
      <PageHeader
        eyebrow="Workflows"
        title="Curated Salons & Events"
        description="Intimate dinners, roundtables, and summits with optional blind pre-event matching and one-click intent creation."
        actions={
          <div className="flex items-center gap-2">
            <Link to="/app/intentions">
              <Button size="sm" variant="secondary">View intentions</Button>
            </Link>
            <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
              <Wine className="h-3.5 w-3.5" />
              <span>Host salon</span>
            </Button>
          </div>
        }
      />

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[1, 2].map((i) => <Skeleton key={i} className="h-60" />)}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="No upcoming salons"
          description="Host a roundtable or dinner so members can opt into blind pre-event introductions."
          action={<Button size="sm" onClick={() => setOpen(true)}>Host salon</Button>}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {items.map((evt) => {
            const current = evt.myRsvp?.status;
            const blind = evt.myRsvp?.openToBlindMatch ?? true;
            return (
              <Surface key={evt.id} className="flex flex-col justify-between gap-4">
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <MetaLine
                      items={[
                        evt.format,
                        evt.location,
                        formatDateTime(evt.startsAt),
                      ]}
                    />
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-warm">
                      {evt.attendingCount} / {evt.capacity}
                    </span>
                  </div>
                  <h2 className="font-display text-xl font-normal text-ink">{evt.title}</h2>
                  <p className="text-xs leading-relaxed text-ink-secondary">{evt.description}</p>
                </div>

                <div className="space-y-3 border-t border-line pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {(['attending', 'interested', 'declined'] as const).map((st) => (
                      <Button
                        key={st}
                        size="sm"
                        variant={current === st ? 'primary' : 'secondary'}
                        onClick={() => handleRsvp(evt.id, st, blind)}
                      >
                        {current === st && <Check className="h-3 w-3" />}
                        <span className="capitalize">{st}</span>
                      </Button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={blind}
                        onChange={(v) => handleRsvp(evt.id, current || 'interested', v)}
                        label="Open to blind pre-event matching"
                      />
                      <span className="text-xs text-ink-muted">Open to blind matching</span>
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => handleCreateIntent(evt)}>
                      <Calendar className="h-3.5 w-3.5" />
                      <span>Create event intent</span>
                    </Button>
                  </div>
                </div>
              </Surface>
            );
          })}
        </div>
      )}

      <Dialog open={open} onClose={() => setOpen(false)} title="Host a curated salon">
        <form onSubmit={handleCreate} className="space-y-4">
          <Field label="Title" required>
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Lagos Climate & Energy Roundtable" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Format">
              <Select value={format} onChange={(e) => setFormat(e.target.value as SalonEvent['format'])}>
                <option value="dinner">Private dinner</option>
                <option value="roundtable">Roundtable</option>
                <option value="summit">Summit briefing</option>
                <option value="virtual">Virtual salon</option>
              </Select>
            </Field>
            <Field label="Capacity">
              <Input type="number" min={4} max={500} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Location" required>
              <Input required value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Victoria Island, Lagos" />
            </Field>
            <Field label="Starts at" required>
              <Input type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            </Field>
          </div>
          <Field label="Description" required>
            <Textarea required minLength={10} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Chatham House Rule framing, topics, and who this gathering serves…" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={saving}>Publish salon</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

// ============================================================================
// 5. ENDORSEMENTS & REFERRALS (/app/referrals)
// ============================================================================

interface Endorsement {
  id: string;
  authorUserId: string;
  authorName: string;
  targetName: string;
  domain: string;
  note: string;
  createdAt: string;
}

interface ReferralLink {
  id: string;
  code: string;
  label: string;
  clicks: number;
  signups: number;
  createdAt: string;
}

interface ConnectorStats {
  endorsementsGiven: number;
  connectorIntrosFacilitated: number;
  totalReferralClicks: number;
  totalReferralSignups: number;
}

export function ReferralsPage() {
  const { me } = useAuth();
  const { pushToast } = useToast();
  const [endorsements, setEndorsements] = useState<Endorsement[]>([]);
  const [links, setLinks] = useState<ReferralLink[]>([]);
  const [stats, setStats] = useState<ConnectorStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [linkLabel, setLinkLabel] = useState('');
  const [creatingLink, setCreatingLink] = useState(false);

  const [targetName, setTargetName] = useState('');
  const [domain, setDomain] = useState('');
  const [note, setNote] = useState('');
  const [savingEnd, setSavingEnd] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiJson<{
        endorsements: Endorsement[];
        referralLinks: ReferralLink[];
        connectorStats: ConnectorStats;
      }>('/api/v1/referrals');
      setEndorsements(res.endorsements);
      setLinks(res.referralLinks);
      setStats(res.connectorStats);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load referrals.');
      pushToast(err instanceof Error ? err.message : 'Unable to load referrals.', 'danger');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateLink = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingLink(true);
    try {
      await apiJson('/api/v1/referrals', {
        method: 'POST',
        body: JSON.stringify({ label: linkLabel || 'Personal invite link' }),
      });
      setLinkLabel('');
      pushToast('Referral link generated.', 'ok');
      await load();
    } catch {
      pushToast('Unable to generate link.', 'danger');
    } finally {
      setCreatingLink(false);
    }
  };

  const handleCreateEndorsement = async (e: FormEvent) => {
    e.preventDefault();
    setSavingEnd(true);
    try {
      await apiJson('/api/v1/endorsements', {
        method: 'POST',
        body: JSON.stringify({ targetName, domain, note }),
      });
      setTargetName('');
      setDomain('');
      setNote('');
      pushToast('Endorsement recorded.', 'ok');
      await load();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to record endorsement.', 'danger');
    } finally {
      setSavingEnd(false);
    }
  };

  const handleDeleteEndorsement = async (id: string) => {
    try {
      await apiJson(`/api/v1/endorsements/${id}`, { method: 'DELETE' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to delete endorsement.', 'danger');
      return;
    }
    setEndorsements((prev) => prev.filter((e) => e.id !== id));
    pushToast('Endorsement removed.', 'info');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Workflows"
        title="Endorsements & Referrals"
        description="Track connector stewardship, issue personal invitation links, and record grounded peer endorsements."
      />
      {loadError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {loadError}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}

      {loading ? (
        <Skeleton className="h-72 w-full" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Endorsements given', stats?.endorsementsGiven ?? 0],
              ['Intros facilitated', stats?.connectorIntrosFacilitated ?? 0],
              ['Referral clicks', stats?.totalReferralClicks ?? 0],
              ['Referral sign-ups', stats?.totalReferralSignups ?? 0],
            ].map(([label, val]) => (
              <Surface key={label as string} padding="sm" className="space-y-1">
                <p className="text-xs text-ink-muted">{label}</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{val}</p>
              </Surface>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <Surface className="space-y-4 lg:col-span-5">
              <div className="flex items-center gap-2">
                <Gift className="h-4 w-4 text-warm" />
                <h2 className="text-sm font-semibold text-ink">Personal referral links</h2>
              </div>
              <form onSubmit={handleCreateLink} className="flex gap-2">
                <Input
                  aria-label="Referral link label"
                  value={linkLabel}
                  onChange={(e) => setLinkLabel(e.target.value)}
                  placeholder="Label (e.g., Founder cohort)"
                />
                <Button type="submit" size="sm" variant="primary" loading={creatingLink}>
                  Create
                </Button>
              </form>
              {links.length === 0 ? (
                <p className="text-xs text-ink-muted">No referral links yet.</p>
              ) : (
                <div className="divide-y divide-line">
                  {links.map((l) => {
                    const url = `${window.location.origin}/auth/sign-up?ref=${encodeURIComponent(l.code)}`;
                    return (
                      <div key={l.id} className="space-y-1.5 py-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink">{l.label}</span>
                          <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                            {l.clicks} clicks · {l.signups} joined
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 rounded-[4px] border border-line bg-surface-muted/40 px-2.5 py-1.5">
                          <code className="truncate font-mono text-[11px] text-ink-secondary">{url}</code>
                          <button
                            type="button"
                            className="shrink-0 text-accent hover:underline cursor-pointer"
                            onClick={async () => {
                              const ok = await copyText(url);
                              pushToast(ok ? 'Referral URL copied.' : 'Clipboard access is unavailable. Copy the URL manually.', ok ? 'ok' : 'danger');
                            }}
                          >
                            Copy
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Surface>

            <Surface className="space-y-4 lg:col-span-7">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-warm" />
                <h2 className="text-sm font-semibold text-ink">Warm endorsements</h2>
              </div>
              <form onSubmit={handleCreateEndorsement} className="space-y-3 border-b border-line pb-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Person endorsed" required>
                    <Input required value={targetName} onChange={(e) => setTargetName(e.target.value)} placeholder="Name" />
                  </Field>
                  <Field label="Domain / strength" required>
                    <Input required value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="Cross-border payments, B2B GTM" />
                  </Field>
                </div>
                <Field label="First-hand note" required>
                  <Textarea required minLength={10} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Specific, factual observation from direct collaboration…" />
                </Field>
                <Button type="submit" size="sm" variant="primary" loading={savingEnd}>
                  Record endorsement
                </Button>
              </form>

              {endorsements.length === 0 ? (
                <p className="text-xs text-ink-muted">No workspace endorsements recorded yet.</p>
              ) : (
                <div className="divide-y divide-line">
                  {endorsements.map((en) => (
                    <div key={en.id} className="flex items-start justify-between gap-3 py-3 text-xs">
                      <div className="space-y-1">
                        <MetaLine items={[en.targetName, en.domain, `by ${en.authorName}`, formatDate(en.createdAt)]} />
                        <p className="leading-relaxed text-ink-secondary">{en.note}</p>
                      </div>
                      {en.authorUserId === me?.actor.userId && (
                        <Button size="sm" variant="ghost" onClick={() => handleDeleteEndorsement(en.id)} aria-label="Delete endorsement">
                          <Trash2 className="h-3.5 w-3.5 text-ink-muted" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Surface>
          </div>
        </>
      )}
    </div>
  );
}
