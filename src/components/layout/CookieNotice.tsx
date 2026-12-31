import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../ui';

const NOTICE_KEY = 'tessera_cookie_notice_v1';

/**
 * Essential-storage notice. Tessera currently sets no advertising or analytics
 * cookies, so this is an acknowledgement notice rather than a consent manager.
 * If optional cookies are added later, replace this with a real preference
 * control and update the Cookie Policy.
 */
export function CookieNotice() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(NOTICE_KEY) !== '1') setVisible(true);
    } catch {
      setVisible(true);
    }
  }, []);

  if (!visible) return null;

  const acknowledge = () => {
    try {
      window.localStorage.setItem(NOTICE_KEY, '1');
    } catch {
      // Storage restricted: hide for this page view only.
    }
    setVisible(false);
  };

  return (
    <aside
      role="region"
      aria-label="Cookie notice"
      className="fixed inset-x-3 bottom-3 z-[70] mx-auto max-w-3xl rounded-[6px] border border-line bg-surface p-4 text-ink shadow-2xl sm:inset-x-6 sm:bottom-6 sm:p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs leading-relaxed text-ink-secondary">
          Tessera uses an essential HttpOnly session cookie, a CSRF protection cookie, local storage for theme and
          notice preferences, and a short-lived referral click cookie. We do not use advertising or analytics cookies.{' '}
          <Link to="/cookies" className="font-medium text-accent underline underline-offset-2">
            Read the Cookie Policy
          </Link>
          .
        </p>
        <Button type="button" size="sm" variant="primary" onClick={acknowledge} className="shrink-0">
          Understood
        </Button>
      </div>
    </aside>
  );
}
