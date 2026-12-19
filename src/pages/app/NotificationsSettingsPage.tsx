import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, CheckCheck, ExternalLink, KeyRound, MailCheck, Shield, Trash2 } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import type { NotificationItem, NotificationPrefs } from '../../lib/types';
import { formatDateTime } from '../../lib/format';
import {
  Alert,
  Button,
  EmptyState,
  MetaLine,
  PageHeader,
  SegmentedControl,
  Skeleton,
  StatusLine,
  Surface,
  Switch,
  useToast,
} from '../../components/ui';

export function NotificationsPage() {
  const { refreshMe } = useAuth();
  const { pushToast } = useToast();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [markingAll, setMarkingAll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<{ notifications: NotificationItem[] }>('/api/v1/notifications');
      setItems(res.notifications);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const markRead = async (id: string) => {
    await apiJson(`/api/v1/notifications/${id}/read`, { method: 'POST' });
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    await refreshMe();
  };

  const markAllRead = async () => {
    setMarkingAll(true);
    try {
      await apiJson('/api/v1/notifications/read-all', { method: 'POST' });
      setItems((prev) => prev.map((n) => ({ ...n, read: true })));
      await refreshMe();
      pushToast('All notifications marked read.', 'ok');
    } catch {
      pushToast('Unable to update notifications.', 'danger');
    } finally {
      setMarkingAll(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await apiJson(`/api/v1/notifications/${id}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((n) => n.id !== id));
      await refreshMe();
    } catch {
      pushToast('Unable to delete notification.', 'danger');
    }
  };

  const unreadCount = items.filter((n) => !n.read).length;
  const visible = filter === 'unread' ? items.filter((n) => !n.read) : items;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Inbox"
        title="Notifications"
        description="Actionable alerts for blind proposals, connector approvals, mutual reveals, billing updates, and security notices."
        actions={
          unreadCount > 0 ? (
            <Button size="sm" variant="secondary" loading={markingAll} onClick={markAllRead}>
              <CheckCheck className="h-3.5 w-3.5" />
              <span>Mark all read ({unreadCount})</span>
            </Button>
          ) : undefined
        }
      />

      <SegmentedControl
        items={[
          { value: 'all', label: `All (${items.length})` },
          { value: 'unread', label: `Unread (${unreadCount})` },
        ]}
        value={filter}
        onChange={(v) => setFilter(v as 'all' | 'unread')}
      />

      {error && <Alert tone="danger">{error}</Alert>}
      {loading ? (
        <Skeleton className="h-60 w-full" />
      ) : visible.length === 0 ? (
        <EmptyState
          title="You are all caught up"
          description={filter === 'unread' ? 'No unread notifications remain.' : 'No new notifications require attention.'}
        />
      ) : (
        <Surface padding="none" className="divide-y divide-line">
          {visible.map((n) => {
            const target = n.actionUrl || n.linkTo;
            return (
              <div key={n.id} className={`flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between ${n.read ? 'opacity-75' : 'bg-warm-soft/35'}`}>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-ink">{n.title}</p>
                  <p className="text-xs leading-relaxed text-ink-secondary">{n.body}</p>
                  <p className="font-mono text-[11px] text-ink-muted">{formatDateTime(n.createdAt)}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {target && (
                    <Link to={target}>
                      <Button size="sm" variant="secondary">Open</Button>
                    </Link>
                  )}
                  {!n.read && (
                    <Button size="sm" variant="ghost" onClick={() => markRead(n.id)}>
                      <Check className="h-3.5 w-3.5" />
                      <span>Mark read</span>
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => remove(n.id)} aria-label="Delete notification">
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

interface SessionRow {
  id: string;
  deviceLabel: string;
  revoked: boolean;
  lastSeenAt: string;
  expiresAt: string;
}

export function SettingsPage() {
  const { me, refreshMe, sendResetEmail } = useAuth();
  const { theme, setTheme } = useTheme();
  const { pushToast } = useToast();
  const [prefs, setPrefs] = useState<NotificationPrefs>(
    me?.notificationPreferences ?? {
      introProposals: true,
      mutualReveals: true,
      connectorRequests: true,
      weeklyDigest: true,
      agentSecurityAlerts: true,
      soundEnabled: false,
    },
  );
  const [saving, setSaving] = useState(false);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sendingReset, setSendingReset] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await apiJson<{ sessions: SessionRow[] }>('/api/v1/me/sessions');
      setSessions(res.sessions);
    } catch {
      setSessions([]);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const togglePref = async (key: keyof NotificationPrefs, next: boolean) => {
    const updated = { ...prefs, [key]: next };
    setPrefs(updated);
    setSaving(true);
    try {
      await apiJson('/api/v1/settings/notifications', {
        method: 'PATCH',
        body: JSON.stringify({ [key]: next }),
      });
      await refreshMe();
      pushToast('Notification preference updated.');
    } catch {
      setPrefs(prefs);
      pushToast('Unable to save preference.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const handleSendReset = async () => {
    if (!me?.actor.email || me.actor.isSandbox) return;
    setSendingReset(true);
    try {
      const ok = await sendResetEmail(me.actor.email);
      pushToast(ok ? `Password reset link sent to ${me.actor.email}.` : 'Unable to send reset email.', ok ? 'ok' : 'danger');
    } finally {
      setSendingReset(false);
    }
  };

  const revokeSession = async (id: string) => {
    try {
      await apiJson(`/api/v1/me/sessions/${id}`, { method: 'DELETE' });
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, revoked: true } : s)));
      pushToast('Session revoked.', 'ok');
    } catch {
      pushToast('Unable to revoke session.', 'danger');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Preferences"
        title="Workspace Settings"
        description="Configure workbench appearance, alert channels, account security, active sessions, and developer references."
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Appearance</h2>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-ink">Workbench theme</p>
              <p className="text-xs text-ink-muted">Warm ivory default or calibrated dark aubergine.</p>
            </div>
            <SegmentedControl
              items={[
                { value: 'light', label: 'Warm ivory' },
                { value: 'dark', label: 'Dark salon' },
              ]}
              value={theme}
              onChange={(v) => setTheme(v as 'light' | 'dark')}
            />
          </div>
          <p className="border-t border-line pt-3 text-xs text-ink-muted">
            Reduced motion respects your operating system setting automatically.
          </p>
        </Surface>

        <Surface className="space-y-4">
          <h2 className="text-sm font-semibold text-ink">Notification channels</h2>
          <div className="divide-y divide-line">
            {(
              [
                ['introProposals', 'New blind introduction proposals'],
                ['mutualReveals', 'Mutual approvals & room openings'],
                ['connectorRequests', 'Intermediary connector requests'],
                ['weeklyDigest', 'Weekly quiet digest'],
                ['agentSecurityAlerts', 'Agent policy denials & security alerts'],
                ['soundEnabled', 'Subtle UI confirmation tones'],
              ] as Array<[keyof NotificationPrefs, string]>
            ).map(([key, label]) => (
              <div key={key} className="flex items-center justify-between gap-4 py-3">
                <span className="text-xs text-ink-secondary">{label}</span>
                <Switch
                  checked={prefs[key]}
                  disabled={saving}
                  onChange={(v) => togglePref(key, v)}
                  label={label}
                />
              </div>
            ))}
          </div>
        </Surface>

        <Surface className="space-y-4 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-warm" />
              <h2 className="text-sm font-semibold text-ink">Account security & active sessions</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!me?.actor.isSandbox && (
                <>
                  <Button size="sm" variant="secondary" loading={sendingReset} onClick={handleSendReset}>
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>Send password reset</span>
                  </Button>
                  <Link to="/auth/verify">
                    <Button size="sm" variant="ghost">
                      <MailCheck className="h-3.5 w-3.5" />
                      <span>Email verification</span>
                    </Button>
                  </Link>
                </>
              )}
            </div>
          </div>

          {me?.actor.isSandbox && (
            <p className="text-xs text-ink-muted">
              You are signed into the isolated synthetic demonstration sandbox. Password reset and
              email verification apply only to live Firebase accounts.
            </p>
          )}

          {loadingSessions ? (
            <Skeleton className="h-24 w-full" />
          ) : sessions.length === 0 ? (
            <p className="text-xs text-ink-muted">No recorded server sessions for this account.</p>
          ) : (
            <div className="divide-y divide-line border-t border-line">
              {sessions.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div className="space-y-0.5">
                    <p className="font-medium text-ink">{s.deviceLabel || 'Web browser'}</p>
                    <MetaLine items={[`Last seen ${formatDateTime(s.lastSeenAt)}`, `Expires ${formatDateTime(s.expiresAt)}`]} />
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusLine tone={s.revoked ? 'neutral' : 'ok'} label={s.revoked ? 'Revoked' : 'Active'} />
                    {!s.revoked && (
                      <Button size="sm" variant="ghost" onClick={() => revokeSession(s.id)}>
                        Revoke
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Surface>

        <Surface className="space-y-3 lg:col-span-2">
          <h2 className="text-sm font-semibold text-ink">API & platform metadata</h2>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
            <span>
              Live OpenAPI 3.1 contract available at <code className="font-mono text-ink">/api/v1/openapi.json</code>
            </span>
            <a
              href="/api/v1/openapi.json"
              className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline"
            >
              <span>Inspect OpenAPI spec</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
          <p className="text-xs text-ink-muted">
            Account: {me?.actor.email} · Role: {me?.actor.role.replace(/_/g, ' ')} · AI engine:{' '}
            {me?.aiConfigured ? 'Server-side Gemini configured' : 'Not configured in environment'}
          </p>
        </Surface>
      </div>
    </div>
  );
}
