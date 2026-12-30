// Lightweight same-origin API client and session-token storage.
// Interactive authentication is handled by first-party email/password auth with
// signed bearer session tokens; sandbox previews use their own isolated token.

let sandboxTokenMemory: string | null = null;

export function setSandboxToken(token: string | null): void {
  sandboxTokenMemory = token;
}

export function getSandboxToken(): string | null {
  return sandboxTokenMemory;
}

const SESSION_TOKEN_KEY = 'tessera_session_token';
let sessionTokenMemory: string | null = null;

export function setSsoSessionToken(token: string | null): void {
  sessionTokenMemory = token;
  try {
    if (token) window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    else window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // Storage restricted: memory-only fallback.
  }
}

export function getSsoSessionToken(): string | null {
  if (sessionTokenMemory) return sessionTokenMemory;
  try {
    sessionTokenMemory = window.sessionStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    sessionTokenMemory = null;
  }
  return sessionTokenMemory;
}

export async function logOut(): Promise<void> {
  // B-10/G-04: revoke the server session while the bearer token is still present.
  await apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
  setSandboxToken(null);
  setSsoSessionToken(null);
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (sandboxTokenMemory) {
    headers.set('Authorization', `Bearer ${sandboxTokenMemory}`);
  } else {
    const sessionToken = getSsoSessionToken();
    if (sessionToken) headers.set('Authorization', `Bearer ${sessionToken}`);
  }

  return fetch(input, { ...init, headers, credentials: init.credentials ?? 'same-origin' });
}

export async function apiJson<T>(input: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(input, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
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
    const message =
      typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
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
