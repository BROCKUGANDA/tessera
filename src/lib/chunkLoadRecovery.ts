// Browser-side recovery for lazy route chunks that disappear after a deploy.
//
// Vite emits hashed asset filenames and the server marks them immutable for a
// year. When a new deploy replaces those files, a tab opened against the old
// build can request a chunk that no longer exists. Vite fires
// `vite:preloadError` for the failed dynamic import; without a listener the
// rejection reaches the React error boundary and the user sees "Unable to
// render this view". Reloading once fetches the current index.html, which
// points at the new chunk names.

export const CHUNK_RELOAD_GUARD_KEY = 'tessera:chunk-reload-at';
export const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
  /Loading chunk [\w-]+ failed/i,
  /ChunkLoadError/i,
];

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface ChunkRecoveryOptions {
  storage?: StorageLike | null;
  now?: () => number;
  reload?: () => void;
}

/** True when a failed dynamic import looks like a missing/stale lazy chunk. */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'string') return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(error));
  const candidate = error as { name?: unknown; message?: unknown };
  const name = typeof candidate.name === 'string' ? candidate.name : '';
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  if (name === 'ChunkLoadError') return true;
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message) || pattern.test(name));
}

function getSessionStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Reload the tab when a lazy chunk is gone, at most once per cooldown window.
 * Returns true when a reload was started. If sessionStorage is unavailable we
 * refuse to reload so a genuinely missing chunk cannot trap the tab in a loop.
 */
export function recoverFromChunkLoadError(options: ChunkRecoveryOptions = {}): boolean {
  const storage = options.storage === undefined ? getSessionStorage() : options.storage;
  if (!storage) return false;

  const now = options.now ? options.now() : Date.now();
  try {
    const lastAttempt = Number(storage.getItem(CHUNK_RELOAD_GUARD_KEY) || 0);
    if (Number.isFinite(lastAttempt) && lastAttempt > 0 && now - lastAttempt < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    storage.setItem(CHUNK_RELOAD_GUARD_KEY, String(now));
  } catch {
    return false;
  }

  const reload = options.reload ?? (() => {
    if (typeof window !== 'undefined') window.location.reload();
  });
  reload();
  return true;
}
