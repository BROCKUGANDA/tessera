import { isIP } from 'node:net';
import { isSecureDbSslMode } from '../db/ssl.ts';
import { validateProjectScopedIdentifyUrl } from '../domain/identifyUrl.ts';

type Environment = Readonly<Record<string, string | undefined>>;

const REQUIRED_PRODUCTION_SETTINGS = [
  'SQL_HOST',
  'SQL_USER',
  'SQL_PASSWORD',
  'SQL_DB_NAME',
  'SQL_SSL',
  'SESSION_SECRET',
  'APP_URL',
  'CORS_ORIGIN',
  'WEBAUTHN_RP_ID',
  'WEBAUTHN_ORIGIN',
  'MFA_SECRET_ENCRYPTION_KEY',
  'WEBHOOK_SECRET_ENCRYPTION_KEY',
] as const;

function parseHttpsOrigin(value: string): URL | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.origin !== value ||
      url.username ||
      url.password ||
      isIP(url.hostname) ||
      url.hostname === 'localhost' ||
      url.hostname.endsWith('.localhost')
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function isValidRpId(value: string): boolean {
  const rpId = value.toLowerCase();
  if (
    rpId.length > 253 ||
    rpId === 'localhost' ||
    rpId.endsWith('.localhost') ||
    isIP(rpId)
  ) {
    return false;
  }
  const labels = rpId.split('.');
  return labels.length > 1 && labels.every((label) =>
    label.length > 0 &&
    label.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  );
}

function isWithinRpId(hostname: string, rpId: string): boolean {
  const host = hostname.toLowerCase();
  const domain = rpId.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

/** True when both founder env vars are set to different addresses: ops/founder routing would silently prefer FOUNDER_EMAIL and ignore SUPPORT_OPS_EMAIL. */
export function founderOpsRoutingAmbiguous(env: Environment): boolean {
  const founder = (env['FOUNDER_EMAIL'] || '').trim().toLowerCase();
  const ops = (env['SUPPORT_OPS_EMAIL'] || '').trim().toLowerCase();
  return founder.length > 0 && ops.length > 0 && founder !== ops;
}

function portProblems(env: Environment, keys: string[]): string[] {
  const problems: string[] = [];
  for (const key of keys) {
    const raw = (env[key] || '').trim();
    if (!raw) continue;
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
      problems.push(`${key} must be an integer port between 1 and 65535 (got "${raw.slice(0, 20)}").`);
    }
  }
  return problems;
}

/** Numeric settings read at boot (ports and millisecond windows) must be integers in range when set. */
export function validateNumericEnv(env: Environment): string[] {
  return portProblems(env, ['PORT', 'SQL_PORT', 'PGPORT']);
}

export function validateProductionConfig(env: Environment): string[] {
  if (env['NODE_ENV'] !== 'production') return [];

  const problems: string[] = [];
  const missing = REQUIRED_PRODUCTION_SETTINGS.filter((key) => !(env[key] || '').trim());
  if (missing.length > 0) problems.push(`Missing required production configuration: ${missing.join(', ')}`);
  problems.push(...portProblems(env, ['PORT', 'SQL_PORT', 'PGPORT']));
  if (founderOpsRoutingAmbiguous(env)) {
    problems.push('FOUNDER_EMAIL and SUPPORT_OPS_EMAIL are both set to different addresses: founder/ops routing is ambiguous (SUPPORT_OPS_EMAIL is ignored while FOUNDER_EMAIL is set).');
  }

  if ((env['SESSION_SECRET'] || '').trim().length < 32) {
    problems.push('SESSION_SECRET must be at least 32 characters in production.');
  }
  for (const key of ['MFA_SECRET_ENCRYPTION_KEY', 'WEBHOOK_SECRET_ENCRYPTION_KEY']) {
    const value = (env[key] || '').trim();
    if (value && value.length < 32) {
      problems.push(`${key} must be at least 32 characters in production.`);
    }
  }
  const sqlSsl = (env['SQL_SSL'] || '').trim().toLowerCase();
  if (sqlSsl && !isSecureDbSslMode(sqlSsl)) {
    problems.push('SQL_SSL must be require, verify-ca or verify-full in production so database traffic is encrypted in transit.');
  }
  for (const key of ['MFA_SECRET_ENCRYPTION_KEY_PREVIOUS', 'WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS']) {
    const value = (env[key] || '').trim();
    if (value && value.length < 32) {
      problems.push(`${key} must be at least 32 characters when set in production.`);
    }
  }
  const dataKey = (env['DATA_ENCRYPTION_KEY'] || '').trim();
  if (dataKey && dataKey.length < 32) {
    problems.push('DATA_ENCRYPTION_KEY must be at least 32 characters when set in production.');
  }
  const dataKeyPrevious = (env['DATA_ENCRYPTION_KEY_PREVIOUS'] || '').trim();
  if (dataKeyPrevious && dataKeyPrevious.length < 32) {
    problems.push('DATA_ENCRYPTION_KEY_PREVIOUS must be at least 32 characters when set in production.');
  }
  const mfaKey = (env['MFA_SECRET_ENCRYPTION_KEY'] || '').trim();
  const webhookKey = (env['WEBHOOK_SECRET_ENCRYPTION_KEY'] || '').trim();
  if (mfaKey && webhookKey && mfaKey === webhookKey) {
    problems.push('MFA_SECRET_ENCRYPTION_KEY and WEBHOOK_SECRET_ENCRYPTION_KEY must be different values.');
  }

  const appUrl = (env['APP_URL'] || '').trim();
  if (appUrl && !parseHttpsOrigin(appUrl)) {
    problems.push('APP_URL must be a production HTTPS origin without a path.');
  }
  const betterAuthUrl = (env['BETTER_AUTH_URL'] || '').trim();
  if (betterAuthUrl && !parseHttpsOrigin(betterAuthUrl)) {
    problems.push('BETTER_AUTH_URL must be a production HTTPS origin without a path.');
  }
  const betterAuthSecret = (env['BETTER_AUTH_SECRET'] || '').trim();
  if (betterAuthSecret && betterAuthSecret.length < 32) {
    problems.push('BETTER_AUTH_SECRET must be at least 32 characters when set.');
  }
  const identifyUrlProblem = validateProjectScopedIdentifyUrl(env['BETTER_AUTH_IDENTIFY_URL']);
  if (identifyUrlProblem) {
    // validateProjectScopedIdentifyUrl never echoes the configured value.
    problems.push(identifyUrlProblem);
  }

  const corsOrigins = (env['CORS_ORIGIN'] || '').split(',').map((origin) => origin.trim()).filter(Boolean);
  if (corsOrigins.length === 0 || corsOrigins.some((origin) => !parseHttpsOrigin(origin))) {
    problems.push('CORS_ORIGIN must contain only production HTTPS origins without paths or wildcards.');
  }

  const rpId = (env['WEBAUTHN_RP_ID'] || '').trim();
  if (rpId && !isValidRpId(rpId)) {
    problems.push('WEBAUTHN_RP_ID must be a valid production domain.');
  }

  const webauthnOrigins = (env['WEBAUTHN_ORIGIN'] || '').split(',').map((origin) => origin.trim()).filter(Boolean);
  if (webauthnOrigins.length === 0 || webauthnOrigins.some((origin) => !parseHttpsOrigin(origin))) {
    problems.push('WEBAUTHN_ORIGIN must contain only production HTTPS origins without paths.');
  } else {
    const parsedWebauthnOrigins = webauthnOrigins.map((origin) => parseHttpsOrigin(origin));
    if (isValidRpId(rpId) && parsedWebauthnOrigins.some((origin) => !origin || !isWithinRpId(origin.hostname, rpId))) {
      problems.push('Every WEBAUTHN_ORIGIN hostname must match WEBAUTHN_RP_ID or be its subdomain.');
    }
    if (appUrl && parseHttpsOrigin(appUrl) && !webauthnOrigins.includes(appUrl)) {
      problems.push('APP_URL must be included in WEBAUTHN_ORIGIN for passkey verification.');
    }
  }

  return problems;
}

/**
 * Parse TRUST_PROXY: a positive hop count or an explicit truthy token enables
 * proxy trust; everything else (including "false", "0", "off", "no", junk) is
 * off. Without this, a natural "TRUST_PROXY=false" landed in the truthy branch
 * and enabled trust-all-proxy (spoofable X-Forwarded-For → rate-limit bypass).
 */
export function parseTrustProxy(raw: string | undefined): boolean | number {
  const value = (raw || '').trim().toLowerCase();
  if (!value) return false;
  if (value === 'true' || value === 'on' || value === 'yes') return true;
  if (value === 'false' || value === 'off' || value === 'no') return false;
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    return hops > 0 ? hops : false;
  }
  return false;
}
