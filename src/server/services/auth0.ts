type Environment = Readonly<Record<string, string | undefined>>;

const AUTH0_ENABLING_SETTINGS = [
  'APP_BASE_URL',
  'AUTH0_DOMAIN',
  'AUTH0_CLIENT_ID',
] as const;

const REQUIRED_AUTH0_SETTINGS = [
  'APP_BASE_URL',
  'AUTH0_DOMAIN',
  'AUTH0_CLIENT_ID',
  'AUTH0_CLIENT_SECRET',
  'AUTH0_SECRET',
] as const;

export interface Auth0Config {
  issuerBaseURL: string;
  baseURL: string;
  clientID: string;
  clientSecret: string;
  secret: string;
  clientAuthMethod: 'client_secret_post';
  authRequired: false;
  auth0Logout: true;
  routes: {
    login: false;
    callback: '/auth/callback';
    logout: '/auth/logout';
    postLogoutRedirect: '/';
  };
  session: {
    cookie: {
      httpOnly: true;
      sameSite: 'Lax';
      secure: boolean;
    };
  };
}

function parseAppBaseUrl(value: string, production: boolean): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('APP_BASE_URL must be an absolute HTTP(S) origin without a path.');
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error('APP_BASE_URL must be an absolute HTTP(S) origin without a path.');
  }
  if (production && (url.protocol !== 'https:' || url.port === '80')) {
    throw new Error('APP_BASE_URL must be a production HTTPS origin without port 80.');
  }

  return url.origin;
}

function parseIssuerBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : `https://${value}`);
  } catch {
    throw new Error('AUTH0_DOMAIN must be an Auth0 HTTPS domain.');
  }

  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('AUTH0_DOMAIN must be an Auth0 HTTPS domain without a path.');
  }
  return url.origin;
}

export function getAuth0Config(env: Environment): Auth0Config | null {
  const configured = AUTH0_ENABLING_SETTINGS.some((key) => (env[key] || '').trim().length > 0);
  if (!configured) return null;

  const missing = REQUIRED_AUTH0_SETTINGS.filter((key) => !(env[key] || '').trim());
  if (missing.length > 0) {
    throw new Error(`Auth0 configuration is incomplete. Missing: ${missing.join(', ')}.`);
  }

  const secret = (env['AUTH0_SECRET'] || '').trim();
  if (secret.length < 32) {
    throw new Error('AUTH0_SECRET must be at least 32 characters long.');
  }

  const baseURL = parseAppBaseUrl((env['APP_BASE_URL'] || '').trim(), env['NODE_ENV'] === 'production');
  const issuerBaseURL = parseIssuerBaseUrl((env['AUTH0_DOMAIN'] || '').trim());

  return {
    issuerBaseURL,
    baseURL,
    clientID: (env['AUTH0_CLIENT_ID'] || '').trim(),
    clientSecret: (env['AUTH0_CLIENT_SECRET'] || '').trim(),
    secret,
    clientAuthMethod: 'client_secret_post',
    authRequired: false,
    auth0Logout: true,
    routes: {
      login: false,
      callback: '/auth/callback',
      logout: '/auth/logout',
      postLogoutRedirect: '/',
    },
    session: {
      cookie: {
        httpOnly: true,
        sameSite: 'Lax',
        secure: baseURL.startsWith('https://'),
      },
    },
  };
}

export function getAuth0IdentityKey(issuer: string, subject: string): string {
  let issuerUrl: URL;
  try {
    issuerUrl = new URL(issuer);
  } catch {
    throw new Error('Auth0 identity requires a valid HTTPS issuer.');
  }

  const normalizedSubject = subject.trim();
  if (issuerUrl.protocol !== 'https:' || issuerUrl.pathname !== '/' || !normalizedSubject) {
    throw new Error('Auth0 identity requires an HTTPS issuer and a non-empty subject.');
  }

  return `auth0:${issuerUrl.hostname.toLowerCase()}:${normalizedSubject}`;
}

export function isTrustedMutationOrigin(method: string, origin: string | undefined, baseURL: string): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return true;
  if (!origin) return false;

  try {
    const requestOrigin = new URL(origin);
    const appOrigin = new URL(baseURL);
    return requestOrigin.origin === origin && requestOrigin.origin === appOrigin.origin;
  } catch {
    return false;
  }
}

export function sanitizeAuth0ReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return '/app/home';
  }

  try {
    const url = new URL(value, 'https://tessera.invalid');
    if (url.origin !== 'https://tessera.invalid' || url.pathname.startsWith('//')) return '/app/home';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/app/home';
  }
}
