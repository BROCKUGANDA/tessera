/**
 * Local-dev origin fallback: when the browser is on a local host (localhost,
 * 127.0.0.1, [::1], *.localhost) the request Host header carries the spare
 * port, so links minted for local journeys (verify, reset, invitation) follow
 * the booted origin instead of the production APP_URL. Returns null for
 * production hostnames so APP_URL keeps winning there.
 */
export function localDevOrigin(req: { headers?: unknown; protocol?: unknown }): string | null {
  const headers = ((req?.headers ?? {}) as Record<string, string | string[] | undefined>);
  const hostHeaderRaw = headers['host'];
  const hostHeader = Array.isArray(hostHeaderRaw) ? hostHeaderRaw[0] : String(hostHeaderRaw ?? '').trim();
  const hostname = hostHeader.split(':')[0].toLowerCase();
  const isLocalDev =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');
  if (!isLocalDev || !hostHeader) return null;
  if (!/^[a-zA-Z0-9.:\[\]-]+$/.test(hostHeader)) return null;
  const forwarded = headers['x-forwarded-proto'];
  const forwardedProto = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const proto = (typeof forwardedProto === 'string' ? forwardedProto : '') || (typeof req?.protocol === 'string' ? req.protocol : '') || 'http';
  return `${proto}://${hostHeader}`;
}
