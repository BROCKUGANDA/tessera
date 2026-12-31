/**
 * Validation for the project-scoped Better Auth Sentinel ingestion URL.
 *
 * The browser client posts visitor identify requests to this URL. Falling back
 * to the shared global endpoint (`.../api/v1`) works, but sends project traffic
 * to the wrong ingestion scope and emits an SDK warning. Production
 * configuration therefore requires the project-scoped form.
 */
export const BETTER_AUTH_IDENTIFY_HOST = 'kv.better-auth.com';

const PROJECT_IDENTIFY_PATH = /^\/api\/v1\/projects\/[A-Za-z0-9_-]+\/?$/;

/**
 * Returns a short, secret-free error description, or null when `raw` is a
 * project-scoped Sentinel ingestion URL. The configured value itself is never
 * echoed, so this can be used in startup/build validation messages.
 */
export function validateProjectScopedIdentifyUrl(raw: string | undefined | null): string | null {
  const value = (raw || '').trim();
  if (!value) {
    return 'BETTER_AUTH_IDENTIFY_URL must be set to the project-scoped Sentinel ingestion URL (https://kv.better-auth.com/api/v1/projects/<id>).';
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return 'BETTER_AUTH_IDENTIFY_URL must be a valid HTTPS URL of the form https://kv.better-auth.com/api/v1/projects/<id>.';
  }

  if (parsed.protocol !== 'https:') {
    return 'BETTER_AUTH_IDENTIFY_URL must use HTTPS.';
  }
  if (parsed.hostname !== BETTER_AUTH_IDENTIFY_HOST) {
    return `BETTER_AUTH_IDENTIFY_URL must use host ${BETTER_AUTH_IDENTIFY_HOST}.`;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return 'BETTER_AUTH_IDENTIFY_URL must not contain credentials, a query string, or a fragment.';
  }
  if (!PROJECT_IDENTIFY_PATH.test(parsed.pathname)) {
    return 'BETTER_AUTH_IDENTIFY_URL must be project-scoped: https://kv.better-auth.com/api/v1/projects/<id> (the global /api/v1 endpoint is not allowed in production).';
  }

  return null;
}

export function isProjectScopedIdentifyUrl(raw: string | undefined | null): boolean {
  return validateProjectScopedIdentifyUrl(raw) === null;
}
