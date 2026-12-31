import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, CheckCheck, ExternalLink, KeyRound, MailCheck, Shield, Trash2 } from 'lucide-react';
import { apiJson } from '../../lib/firebase';
import { useAuth } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import type { NotificationItem, NotificationPrefs } from '../../lib/types';
import { copyText, formatDateTime } from '../../lib/format';
import {
  Alert,
  Button,
  EmptyState,
  Field,
  Input,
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
  const [truncated, setTruncated] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<{ notifications: NotificationItem[]; truncated?: boolean }>('/api/v1/notifications');
      setItems(res.notifications);
      setTruncated(Boolean(res.truncated));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (loadingMore || !truncated) return;
    setLoadingMore(true);
    try {
      const res = await apiJson<{ notifications: NotificationItem[]; truncated?: boolean }>(
        `/api/v1/notifications?limit=50&offset=${items.length}`,
      );
      setItems((prev) => {
        const seen = new Set(prev.map((row) => row.id));
        return [...prev, ...res.notifications.filter((row) => !seen.has(row.id))];
      });
      setTruncated(Boolean(res.truncated));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to load more notifications.', 'danger');
    } finally {
      setLoadingMore(false);
    }
  };


  const markRead = async (id: string) => {
    try {
      await apiJson(`/api/v1/notifications/${id}/read`, { method: 'POST' });
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
      await refreshMe();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to mark notification read.', 'danger');
    }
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
      {truncated && (
        <div className="flex justify-center">
          <Button variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>
            Load more notifications
          </Button>
        </div>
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
  const { me, refreshMe, signOutAll } = useAuth();
  const { theme, setTheme } = useTheme();
  const { pushToast } = useToast();
  const navigate = useNavigate();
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
  const [mfaStatus, setMfaStatus] = useState<{ mfaEnabled: boolean; pendingEnrollment: boolean; issuer: string } | null>(null);
  const [mfaLoading, setMfaLoading] = useState(true);
  const [passkeys, setPasskeys] = useState<Array<{ id: string; deviceLabel: string; deviceType: string }>>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(true);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [registeringPasskey, setRegisteringPasskey] = useState(false);
  const [passkeyProof, setPasskeyProof] = useState('');
  const [passkeyLabel, setPasskeyLabel] = useState('');
  const [mfaEnroll, setMfaEnroll] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);

  const loadMfa = useCallback(async () => {
    setMfaLoading(true);
    try {
      const res = await apiJson<{ mfaEnabled: boolean; pendingEnrollment: boolean; issuer: string }>('/api/v1/me/mfa/status');
      setMfaStatus(res);
      setMfaError(null);
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'Unable to load MFA status.');
    } finally {
      setMfaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMfa();
  }, [loadMfa]);

  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const res = await apiJson<{ passkeys: Array<{ id: string; deviceLabel: string; deviceType: string }> }>('/api/v1/me/passkeys');
        if (!dead) setPasskeys(res.passkeys || []);
      } catch {
        pushToast('Unable to load passkeys.');
      } finally {
        if (!dead) setPasskeysLoading(false);
      }
    })();
    return () => { dead = true; };
  }, []);

  const revokePasskey = async (id: string) => {
    setRevoking(id);
    try {
      await apiJson(`/api/v1/me/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setPasskeys((prev) => prev.filter((p) => p.id !== id));
      pushToast('Passkey revoked.');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to revoke passkey.');
    } finally {
      setRevoking(null);
    }
  };

  const b64urlToBuf = (s: string) => {
    const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + pad;
    const bin = atob(b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return buf.buffer as ArrayBuffer;
  };
  const bufToB64url = (buf: ArrayBuffer) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  const registerPasskey = async () => {
    if (!passkeyProof.trim()) { pushToast('Enter your current password or MFA code first.'); return; }
    setRegisteringPasskey(true);
    try {
      const optsRes = await apiJson<any>('/api/v1/me/passkeys/register/options', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: passkeyProof, code: passkeyProof }),
      });
      const opts = optsRes.options ?? optsRes;
      const challenge = b64urlToBuf(opts.challenge);
      const userIdBuf = b64urlToBuf(opts.user?.id ?? bufToB64url(new TextEncoder().encode('user').buffer as ArrayBuffer));
      const publicKey: any = {
        ...opts,
        challenge,
        user: { ...opts.user, id: userIdBuf },
      };
      const cred: any = await (navigator as any).credentials.create({ publicKey });
      if (!cred) throw new Error('No credential returned.');
      const attestationResponse = {
        id: cred.id,
        rawId: bufToB64url(cred.rawId),
        response: {
          clientDataJSON: bufToB64url(cred.response.clientDataJSON),
          attestationObject: bufToB64url(cred.response.attestationObject),
          transports: cred.response.getTransports ? cred.response.getTransports() : [],
        },
        clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
        type: cred.type,
      };
      await apiJson('/api/v1/me/passkeys/register/verify', {
        method: 'POST',
        body: JSON.stringify({ attestationResponse, deviceLabel: passkeyLabel || 'Passkey' }),
      });
      // refresh list
      const res = await apiJson<{ passkeys: Array<{ id: string; deviceLabel: string; deviceType: string }> }>('/api/v1/me/passkeys');
      setPasskeys(res.passkeys || []);
      setPasskeyProof('');
      setPasskeyLabel('');
      pushToast('Passkey registered.');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Unable to register passkey.');
    } finally {
      setRegisteringPasskey(false);
    }
  };

  const handleEnrollMfa = async () => {
    setMfaBusy(true);
    setMfaError(null);
    try {
      const res = await apiJson<{ secret: string; otpauthUri: string }>('/api/v1/me/mfa/enroll', { method: 'POST' });
      setMfaEnroll(res);
      setMfaCode('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start MFA enrollment.';
      setMfaError(msg);
      pushToast(msg, 'danger');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleVerifyMfa = async (e: FormEvent) => {
    e.preventDefault();
    if (mfaCode.length !== 6) return;
    setMfaBusy(true);
    setMfaError(null);
    try {
      await apiJson('/api/v1/me/mfa/verify', { method: 'POST', body: JSON.stringify({ code: mfaCode }) });
      pushToast('Two-factor authentication enabled.', 'ok');
      setMfaEnroll(null);
      setMfaCode('');
      await loadMfa();
      await refreshMe();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to verify authenticator code.';
      setMfaError(msg);
      pushToast(msg, 'danger');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleDisableMfa = async (e: FormEvent) => {
    e.preventDefault();
    if (mfaCode.length !== 6) return;
    setMfaBusy(true);
    setMfaError(null);
    try {
      await apiJson('/api/v1/me/mfa/disable', { method: 'POST', body: JSON.stringify({ code: mfaCode }) });
      pushToast('Two-factor authentication disabled.', 'info');
      setMfaCode('');
      await loadMfa();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to disable MFA.';
      setMfaError(msg);
      pushToast(msg, 'danger');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleCancelMfa = async () => {
    try {
      await apiJson('/api/v1/me/mfa/enroll/cancel', { method: 'POST' });
    } catch (err) {
      console.error('[Tessera] MFA cancel failed:', err);
    }
    setMfaEnroll(null);
    setMfaCode('');
    setMfaError(null);
  };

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

  const handleSendReset = () => {
    if (!me?.actor.email || me.actor.isSandbox) return;
    window.location.assign('/auth/recover?next=%2Fapp%2Fhome');
  };

  const revokeSession = async (id: string) => {
    try {
      await apiJson(`/api/v1/me/sessions/${id}`, { method: 'DELETE' });
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, revoked: true } : s)));
      pushToast('Session revoked.', 'ok');
      if (id === me?.session?.id) {
        await signOutAll();
        navigate('/auth/sign-in', { replace: true });
      }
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
                  <Button size="sm" variant="secondary" onClick={handleSendReset}>
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>Change password</span>
                  </Button>
                  {me?.user?.emailVerified ? (
                    <StatusLine tone="ok" label="Email verified" />
                  ) : (
                    <Link to="/auth/verify">
                      <Button size="sm" variant="ghost">
                        <MailCheck className="h-3.5 w-3.5" />
                        <span>Email verification</span>
                      </Button>
                    </Link>
                  )}
                </>
              )}
            </div>
          </div>

          {me?.actor.isSandbox && (
            <p className="text-xs text-ink-muted">
              You are signed into the isolated synthetic demonstration sandbox. Password reset and
              email verification apply only to live accounts.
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
                     <StatusLine tone={s.revoked ? 'neutral' : 'ok'} label={s.revoked ? 'Revoked' : s.id === me?.session?.id ? 'Current' : 'Active'} />
                     {s.id === me?.session?.id && <StatusLine tone="blind" label="This device" />}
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

        <Surface className="space-y-4 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-warm" />
              <h2 className="text-sm font-semibold text-ink">Two-factor authentication (TOTP)</h2>
            </div>
            {mfaStatus && (
              <StatusLine tone={mfaStatus.mfaEnabled ? 'ok' : 'neutral'} label={mfaStatus.mfaEnabled ? 'Enabled' : 'Not enabled'} />
            )}
          </div>
          {mfaError && <Alert tone="danger">{mfaError}</Alert>}
          {mfaLoading ? (
            <Skeleton className="h-20 w-full" />
          ) : !mfaStatus ? (
            <p className="text-xs text-ink-muted">MFA status is unavailable right now.</p>
          ) : mfaStatus.mfaEnabled ? (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-ink-muted">
                Your account is protected with an authenticator app. Password and SSO sign-ins require a current 6-digit code.
              </p>
              <form onSubmit={handleDisableMfa} className="flex flex-wrap items-end gap-2">
                <Field label="Authenticator code" className="w-44">
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                  />
                </Field>
                <Button type="submit" size="sm" variant="secondary" loading={mfaBusy} disabled={mfaCode.length !== 6}>
                  Disable MFA
                </Button>
              </form>
            </div>
          ) : mfaEnroll ? (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-ink-secondary">
                1. Add this secret to your authenticator app, or open the otpauth link on a device with one installed.
                2. Enter the 6-digit code below to finish enabling MFA.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-line bg-surface-muted/40 px-3 py-2">
                <code className="break-all font-mono text-xs text-ink">{mfaEnroll.secret}</code>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    const ok = await copyText(mfaEnroll.secret);
                    pushToast(ok ? 'Secret copied.' : 'Clipboard access is unavailable. Select and copy the secret manually.', ok ? 'ok' : 'danger');
                  }}
                >
                  Copy secret
                </Button>
              </div>
              <a href={mfaEnroll.otpauthUri} className="inline-block text-xs font-medium text-accent hover:underline">
                Open in authenticator app
              </a>
              <form onSubmit={handleVerifyMfa} className="flex flex-wrap items-end gap-2">
                <Field label="6-digit code" required className="w-44">
                  <Input
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                  />
                </Field>
                <Button type="submit" size="sm" variant="primary" loading={mfaBusy} disabled={mfaCode.length !== 6}>
                  Confirm &amp; enable
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => void handleCancelMfa()}>
                  Cancel
                </Button>
              </form>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-ink-muted">
                Add a TOTP authenticator app (such as 1Password, Authy, or Google Authenticator) as a second factor for password and SSO sign-ins on this account.
              </p>
              <Button size="sm" variant="primary" loading={mfaBusy} onClick={() => void handleEnrollMfa()}>
                Set up authenticator
              </Button>
            </div>
          )}
        </Surface>

        <Surface className="space-y-3 lg:col-span-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-warm" />
            <h2 className="text-sm font-semibold text-ink">Passkeys</h2>
          </div>
          <p className="text-xs text-ink-muted">Security-key sign-in credentials registered to this account.</p>
          {passkeysLoading ? (
            <p className="text-xs text-ink-muted">Loading passkeys…</p>
          ) : (
            <>
            <ul className="space-y-2">
              {passkeys.map((pk) => (
                <li key={pk.id} className="flex items-center justify-between gap-2 rounded border border-salon-ivory/10 px-2 py-1.5">
                  <span className="text-xs text-ink">{pk.deviceLabel || 'Passkey'} ({pk.deviceType})</span>
                  <Button size="sm" variant="danger" onClick={() => void revokePasskey(pk.id)} loading={revoking === pk.id}>Revoke</Button>
                </li>
              ))}
              {passkeys.length === 0 && <p className="text-xs text-ink-muted">No passkeys registered.</p>}
            </ul>
            <div className="mt-3 space-y-2">
              <input
                type="password"
                value={passkeyProof}
                onChange={(e) => setPasskeyProof(e.target.value)}
                placeholder="Current password or MFA code (step-up)"
                className="w-full rounded border border-salon-ivory/10 bg-transparent px-2 py-1.5 text-xs text-ink"
              />
              <input
                type="text"
                value={passkeyLabel}
                onChange={(e) => setPasskeyLabel(e.target.value)}
                placeholder="Device label (optional)"
                className="w-full rounded border border-salon-ivory/10 bg-transparent px-2 py-1.5 text-xs text-ink"
              />
              <Button size="sm" onClick={() => void registerPasskey()} loading={registeringPasskey}>Register passkey</Button>
            </div>
            </>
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
