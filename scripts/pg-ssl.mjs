/**
 * Shared PostgreSQL TLS options for Node scripts (.mjs and tsx).
 * Mirrors src/db/ssl.ts: require = encrypted (no cert verification);
 * verify-ca/verify-full = TLS 1.2+ with certificate verification and optional SQL_SSL_CA.
 */
export function resolvePgSsl(env = process.env) {
  const mode = String(env['SQL_SSL'] || '').trim().toLowerCase();
  if (mode === 'require') return { rejectUnauthorized: false, minVersion: 'TLSv1.2' };
  if (mode === 'verify-ca' || mode === 'verify-full') {
    const ca = String(env['SQL_SSL_CA'] || '').trim();
    return ca
      ? { rejectUnauthorized: true, minVersion: 'TLSv1.2', ca }
      : { rejectUnauthorized: true, minVersion: 'TLSv1.2' };
  }
  return false;
}
