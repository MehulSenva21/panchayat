/**
 * Server-only settings of the session layer, validated on first use (not at build time). None of
 * them may be NEXT_PUBLIC_: they must never reach a browser bundle.
 *
 *   API_INTERNAL_URL       API root reached server-to-server, e.g. http://api.internal:3000/api/v1
 *   APP_ORIGIN             this site's exact public origin, e.g. https://admin.example.gov.in
 *   SESSION_COOKIE_SECRET  ≥ 32 random characters (`openssl rand -hex 32`), different per site
 *
 * In production all three are required, APP_ORIGIN must be https and the secret must not be a
 * placeholder. In development they default to the local setup and a random secret, one per server process
 * (sessions then end when the dev server restarts).
 */
export interface ServerEnv {
  apiInternalUrl: string;
  appOrigin: string;
  cookieSecret: string;
  /** Secure, __Host- cookies: true whenever APP_ORIGIN is https (always in production). */
  secureCookies: boolean;
}

export interface ServerEnvDefaults {
  /** Development value of APP_ORIGIN, e.g. http://localhost:3001 */
  appOrigin: string;
  /** Development value of API_INTERNAL_URL. */
  apiInternalUrl?: string;
}

const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER = /change-me|changeme|example|placeholder/i;

function value(env: Record<string, string | undefined>, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw === '' ? undefined : raw;
}

/**
 * The development secret: random, but one per server process. Next.js bundles the proxy and the
 * route handlers separately, each with its own copy of this module, so the value is kept on
 * globalThis: otherwise a cookie sealed by a route handler could not be opened by the proxy.
 */
const DEV_SECRET = Symbol.for('gp.session.developmentCookieSecret');

function developmentSecret(): string {
  const store = globalThis as typeof globalThis & { [DEV_SECRET]?: string };
  store[DEV_SECRET] ??= Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  return store[DEV_SECRET];
}

export function loadServerEnv(
  env: Record<string, string | undefined>,
  defaults: ServerEnvDefaults,
): ServerEnv {
  const production = env.NODE_ENV === 'production';
  const problems: string[] = [];
  const required = (name: string, fallback: string | undefined): string => {
    const found = value(env, name);
    if (found !== undefined) return found;
    if (production || fallback === undefined) {
      problems.push(`${name} is required`);
      return '';
    }
    return fallback;
  };

  const apiInternalUrl = required(
    'API_INTERNAL_URL',
    defaults.apiInternalUrl ?? 'http://localhost:3000/api/v1',
  );
  const appOrigin = required('APP_ORIGIN', defaults.appOrigin);
  let cookieSecret = value(env, 'SESSION_COOKIE_SECRET');

  try {
    const url = new URL(apiInternalUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      problems.push('API_INTERNAL_URL must be http(s)');
  } catch {
    if (apiInternalUrl) problems.push('API_INTERNAL_URL is not a URL');
  }
  try {
    const url = new URL(appOrigin);
    if (url.origin !== appOrigin)
      problems.push('APP_ORIGIN must be an exact origin (no path or trailing slash)');
    if (production && url.protocol !== 'https:') problems.push('APP_ORIGIN must be https in production');
  } catch {
    if (appOrigin) problems.push('APP_ORIGIN is not a URL');
  }
  if (cookieSecret === undefined) {
    if (production) problems.push('SESSION_COOKIE_SECRET is required');
    cookieSecret = developmentSecret();
  } else if (cookieSecret.length < MIN_SECRET_LENGTH) {
    problems.push(`SESSION_COOKIE_SECRET must have at least ${MIN_SECRET_LENGTH} characters`);
  } else if (production && PLACEHOLDER.test(cookieSecret)) {
    problems.push('SESSION_COOKIE_SECRET is a placeholder');
  }

  if (problems.length > 0) {
    // Names only: never echo a value.
    throw new Error(`Invalid session configuration: ${problems.join('; ')}`);
  }
  return {
    apiInternalUrl,
    appOrigin,
    cookieSecret,
    secureCookies: appOrigin.startsWith('https://'),
  };
}
