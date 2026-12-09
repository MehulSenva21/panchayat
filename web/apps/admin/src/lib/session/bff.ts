import 'server-only';
import { createSessionBff, loadServerEnv, type SessionBff } from '@gp/session';

let instance: SessionBff | undefined;

/**
 * The session layer of this site (one per server process: it holds the single-flight refresh map).
 * Admin site: Strict cookies, and only accounts with a permission above their own records may sign in.
 * Configuration is read on first use: API_INTERNAL_URL, APP_ORIGIN, SESSION_COOKIE_SECRET.
 */
export function sessionBff(): SessionBff {
  if (!instance) {
    const env = loadServerEnv(process.env, { appOrigin: 'http://localhost:3001' });
    instance = createSessionBff({
      apiBaseUrl: env.apiInternalUrl,
      appOrigin: env.appOrigin,
      cookieSecret: env.cookieSecret,
      cookie: { prefix: 'gpa', sameSite: 'Strict', secure: env.secureCookies },
      staffOnly: true,
    });
  }
  return instance;
}
