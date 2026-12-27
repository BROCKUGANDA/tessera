// Demonstration-sandbox preview feature flag, mirrored from the server
// ALLOW_SANDBOX env (server.ts /api/public/status demoSandboxEnabled).
// Default false: until the status endpoint answers (or on any error) the demo
// is treated as disabled, which is the production default.

let cached: boolean | null = null;
let inflight: Promise<boolean> | null = null;

export function demoSandboxEnabled(): Promise<boolean> {
  if (cached !== null) return Promise.resolve(cached);
  if (inflight) return inflight;
  inflight = fetch('/api/public/status', { signal: AbortSignal.timeout(8000) })
    .then((res) => (res.ok ? res.json().catch(() => ({})) : {}))
    .then((body) => {
      cached = Boolean((body as { demoSandboxEnabled?: boolean }).demoSandboxEnabled);
      return cached;
    })
    .catch(() => {
      cached = false;
      return false;
    });
  return inflight;
}
