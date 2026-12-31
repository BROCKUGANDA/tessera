export const SESSION_COOKIE_NAME = 'tessera_session';
export const SESSION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    const name = trimmed.slice(0, index).trim();
    const rawValue = trimmed.slice(index + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(rawValue);
    } catch {
      result[name] = rawValue;
    }
  }
  return result;
}

function secureAttribute(secure?: boolean): string {
  const resolved = secure ?? process.env['NODE_ENV'] === 'production';
  return resolved ? '; Secure' : '';
}

export function buildSessionCookie(
  token: string,
  options: { secure?: boolean; maxAgeSeconds?: number } = {},
): string {
  const maxAge = Math.max(1, Math.floor(options.maxAgeSeconds ?? SESSION_COOKIE_MAX_AGE_SECONDS));
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureAttribute(options.secure)}`;
}

export function buildClearSessionCookie(options: { secure?: boolean } = {}): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secureAttribute(options.secure)}`;
}
