// Lightweight same-origin API client and cookie-backed session transport.
// Interactive authentication is handled by first-party email/password auth with
// signed session cookies; sandbox previews use their own isolated memory token.
import { backoffDelayMs } from '../domain/backoff';

let sandboxTokenMemory: string | null = null;

export function setSandboxToken(token: string | null): void {
  sandboxTokenMemory = token;
}

export function getSandboxToken(): string | null {
  return sandboxTokenMemory;
}

function readBrowserCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    if (trimmed.slice(0, index) === name) {
      try {
        return decodeURIComponent(trimmed.slice(index + 1));
      } catch {
        return trimmed.slice(index + 1);
      }
    }
  }
  return null;
}

export async function logOut(): Promise<void> {
  // B-10/G-04: revoke the server session; the server also clears the session cookie.
  await apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
  setSandboxToken(null);
}

function retryableClientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

function retryAfterMs(response: Response): number {
  const raw = response.headers.get('Retry-After');
  if (!raw) return 0;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(5_000, Math.floor(seconds * 1_000));
}

function abortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (sandboxTokenMemory) {
    headers.set('Authorization', `Bearer ${sandboxTokenMemory}`);
  }

  const method = (init.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !headers.has('X-CSRF-Token')) {
    const csrf = readBrowserCookie('tessera_csrf');
    if (csrf) headers.set('X-CSRF-Token', csrf);
  }
  const canRetry = method === 'GET' || method === 'HEAD';
  const attempts = canRetry ? 3 : 1;
  const requestInit: RequestInit = { ...init, headers, credentials: init.credentials ?? 'same-origin' };

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (init.signal?.aborted) throw abortError();
    try {
      const response = await fetch(input, requestInit);
      if (!canRetry || attempt >= attempts || !retryableClientStatus(response.status)) return response;
      const delay = Math.max(backoffDelayMs(attempt, 250, 2000), retryAfterMs(response));
      await wait(delay, init.signal);
    } catch (error) {
      lastError = error;
      if ((error as Error)?.name === 'AbortError' || !canRetry || attempt >= attempts) throw error;
      await wait(backoffDelayMs(attempt, 250, 2000), init.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Request failed.');
}

export async function apiJson<T>(input: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(input, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    // A 401 on a non-auth endpoint means the stored session expired mid-use:
    // notify AuthProvider so the user is returned to sign-in instead of seeing
    // repeated "session expired" toasts on every page.
    if (
      res.status === 401 &&
      typeof window !== 'undefined' &&
      !String(input).startsWith('/api/v1/me') &&
      !String(input).startsWith('/api/v1/auth/')
    ) {
      window.dispatchEvent(new Event('tessera:session-expired'));
    }
    // Surface billing/entitlement problems globally so the shell can show a
    // persistent banner instead of a one-off toast that disappears. Pages still
    // receive the thrown error for inline handling.
    if (
      typeof window !== 'undefined' &&
      (res.status === 402 || res.status === 403) &&
      typeof (data as { code?: unknown }).code === 'string' &&
      /^(SUBSCRIPTION_|UPGRADE_REQUIRED|USAGE_LIMIT|PLAN_USAGE|INSUFFICIENT_CREDITS)/.test(
        (data as { code: string }).code,
      )
    ) {
      window.dispatchEvent(
        new CustomEvent('tessera:billing-error', {
          detail: { code: (data as { code: string }).code, message, status: res.status },
        }),
      );
    }
    const err = new Error(message) as Error & { status?: number; details?: unknown };
    err.status = res.status;
    err.details = data;
    throw err;
  }
  return data as T;
}

export async function apiDownload(url: string, fallbackFilename: string): Promise<void> {
  const res = await apiFetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof (err as { error?: unknown }).error === 'string' ? (err as { error: string }).error : `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="?([^"]+)"?/i);
  a.download = match?.[1] || fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
}
