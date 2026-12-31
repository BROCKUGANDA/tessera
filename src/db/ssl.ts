import type { ConnectionOptions } from 'node:tls';

/**
 * PostgreSQL TLS options shared by the application pool, system clients and
 * operational scripts.
 *
 * Modes:
 *   - `require`      : TLS 1.2+ in transit, certificate chain/hostname not verified.
 *                      Used for Render's internal Postgres endpoint, whose internal
 *                      certificate is self-signed (external endpoint cert is CA-signed).
 *   - `verify-ca` /
 *     `verify-full`  : TLS 1.2+, verify the server certificate chain and hostname
 *                      (optionally with SQL_SSL_CA for a private CA).
 *   - anything else  : no TLS (local development / explicit non-production opt-out).
 *
 * Production configuration validation requires one of the TLS modes.
 */
export const SECURE_DB_SSL_MODES = ['require', 'verify-ca', 'verify-full'] as const;

export type PgSslConfig = false | (ConnectionOptions & { rejectUnauthorized: boolean });

export function isSecureDbSslMode(raw: string | undefined): boolean {
  const mode = (raw || '').trim().toLowerCase();
  return (SECURE_DB_SSL_MODES as readonly string[]).includes(mode);
}

export function resolvePgSsl(
  raw: string | undefined = process.env['SQL_SSL'],
  ca: string | undefined = process.env['SQL_SSL_CA'],
): PgSslConfig | undefined {
  const mode = (raw || '').trim().toLowerCase();
  if (mode === 'require') return { rejectUnauthorized: false, minVersion: 'TLSv1.2' };
  if (mode === 'verify-ca' || mode === 'verify-full') {
    const dedented = (ca || '').trim();
    return dedented
      ? { rejectUnauthorized: true, minVersion: 'TLSv1.2', ca: dedented }
      : { rejectUnauthorized: true, minVersion: 'TLSv1.2' };
  }
  if (!mode || mode === 'false' || mode === 'disable' || mode === 'prefer') return undefined;
  return undefined;
}
