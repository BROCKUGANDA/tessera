
import { useEffect, useState } from 'react';
import { useAuth } from '../../lib/auth';
import { Button } from '../ui';

const IDLE_FALLBACK_SECONDS = 1800;
const WARNING_SECONDS = 120;

function formatCountdown(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  const rest = Math.max(0, seconds) % 60;
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`;
}

/** Idle session timeout warning: counts down the last two minutes before the
 *  browser expires the session locally and offers one-tap extension, which
 *  slides the server-side activity clock and re-arms every tab's countdown. */
export function SessionTimeoutBanner() {
  const { me, extendSession } = useAuth();
  const [remaining, setRemaining] = useState<number | null>(null);
  const [extending, setExtending] = useState(false);

  useEffect(() => {
    if (!me || me.actor.isSandbox) {
      setRemaining(null);
      return;
    }
    const policy = me.sessionPolicy?.idleTimeoutSeconds;
    const idleSeconds = typeof policy === 'number' && policy > 0 ? policy : IDLE_FALLBACK_SECONDS;
    const lastSeen = me.session?.lastSeenAt;
    if (!lastSeen) {
      setRemaining(null);
      return;
    }
    const deadlineMs = new Date(lastSeen).getTime() + idleSeconds * 1000;
    if (!Number.isFinite(deadlineMs)) {
      setRemaining(null);
      return;
    }
    const tick = () => setRemaining(Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [me?.session?.lastSeenAt, me?.sessionPolicy?.idleTimeoutSeconds, me?.actor.isSandbox]);

  if (remaining === null || remaining <= 0 || remaining > WARNING_SECONDS) return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 border-b border-tone-warn/30 bg-tone-warn/10 px-4 py-2 text-xs text-ink sm:text-sm"
    >
      <span>
        Your session expires soon due to inactivity — signing out in{' '}
        <span className="font-mono font-medium">{formatCountdown(remaining)}</span>.
      </span>
      <Button
        size="sm"
        variant="primary"
        disabled={extending}
        onClick={() => {
          setExtending(true);
          void extendSession()
            .catch(() => undefined)
            .finally(() => setExtending(false));
        }}
      >
        {extending ? 'Extending…' : 'Stay signed in'}
      </Button>
    </div>
  );
}
