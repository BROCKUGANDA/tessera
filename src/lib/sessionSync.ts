export type AuthSyncEvent = { type: 'logout' | 'expired'; id: string; at: number };

const CHANNEL_NAME = 'tessera-auth';
const STORAGE_KEY = 'tessera_auth_event';
const SEEN_LIMIT = 20;

function createEvent(type: AuthSyncEvent['type']): AuthSyncEvent {
  return {
    type,
    id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    at: Date.now(),
  };
}

export function publishAuthEvent(type: AuthSyncEvent['type']): void {
  if (typeof window === 'undefined') return;
  const event = createEvent(type);
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.postMessage(event);
      channel.close();
      return;
    }
  } catch {
    // Fall through to storage-event delivery.
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(event));
  } catch {
    // Storage restricted: cross-tab delivery is unavailable.
  }
}

export function subscribeAuthEvents(handler: (event: AuthSyncEvent) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const seen = new Set<string>();
  const remember = (id: string) => {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > SEEN_LIMIT) {
      const oldest = seen.values().next().value;
      if (oldest) seen.delete(oldest);
    }
    return true;
  };

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (message: MessageEvent<unknown>) => {
        const event = message.data as Partial<AuthSyncEvent> | null;
        if (!event || (event.type !== 'logout' && event.type !== 'expired') || typeof event.id !== 'string') return;
        if (!remember(event.id)) return;
        handler(event as AuthSyncEvent);
      };
    }
  } catch {
    channel = null;
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue) as Partial<AuthSyncEvent>;
      if ((parsed.type !== 'logout' && parsed.type !== 'expired') || typeof parsed.id !== 'string') return;
      if (!remember(parsed.id)) return;
      handler(parsed as AuthSyncEvent);
    } catch {
      // Ignore malformed cross-tab payloads.
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    try {
      channel?.close();
    } catch {
      // Ignore close errors.
    }
    window.removeEventListener('storage', onStorage);
  };
}
