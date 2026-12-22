import { isIP } from 'node:net';

type Environment = Readonly<Record<string, string | undefined>>;

const REQUIRED_PRODUCTION_SETTINGS = [
  'SQL_HOST',
  'SQL_USER',
  'SQL_PASSWORD',
  'SQL_DB_NAME',
  'SESSION_SECRET',
  'APP_URL',
  'APP_BASE_URL',
  'AUTH0_DOMAIN',
  'AUTH0_CLIENT_ID',
  'AUTH0_CLIENT_SECRET',
  'AUTH0_SECRET',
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

export function validateProductionConfig(env: Environment): string[] {
  if (env['NODE_ENV'] !== 'production') return [];

  const problems: string[] = [];
  const missing = REQUIRED_PRODUCTION_SETTINGS.filter((key) => !(env[key] || '').trim());
  if (missing.length > 0) problems.push(`Missing required production configuration: ${missing.join(', ')}`);

  if ((env['SESSION_SECRET'] || '').trim().length < 32) {
    problems.push('SESSION_SECRET must be at least 32 characters in production.');
  }

  const appUrl = (env['APP_URL'] || '').trim();
  if (appUrl && !parseHttpsOrigin(appUrl)) {
    problems.push('APP_URL must be a production HTTPS origin without a path.');
  }

  const auth0AppBaseUrl = (env['APP_BASE_URL'] || '').trim();
  if (auth0AppBaseUrl && !parseHttpsOrigin(auth0AppBaseUrl)) {
    problems.push('APP_BASE_URL must be a production HTTPS origin without a path or port 80.');
  } else if (appUrl && auth0AppBaseUrl && appUrl !== auth0AppBaseUrl) {
    problems.push('APP_BASE_URL must match APP_URL.');
  }
  if ((env['AUTH0_SECRET'] || '').trim().length < 32) {
    problems.push('AUTH0_SECRET must be at least 32 characters in production.');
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
