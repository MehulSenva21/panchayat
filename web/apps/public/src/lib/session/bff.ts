import 'server-only';
import { createSessionBff, loadServerEnv, type SessionBff } from '@gp/session';
import { LANGUAGE_COOKIE } from '@/lib/language-preference';

let instance: SessionBff | undefined;

/**
 * The session layer of this site (one per server process: it holds the single-flight refresh map).
 * Public site: Lax cookies, so a link opened from SMS or WhatsApp keeps the person signed in.
 * Configuration is read on first use: API_INTERNAL_URL, APP_ORIGIN, SESSION_COOKIE_SECRET.
 */
export function sessionBff(): SessionBff {
  if (!instance) {
    const env = loadServerEnv(process.env, { appOrigin: 'http://localhost:3002' });
    instance = createSessionBff({
      apiBaseUrl: env.apiInternalUrl,
      appOrigin: env.appOrigin,
      cookieSecret: env.cookieSecret,
      cookie: { prefix: 'gpp', sameSite: 'Lax', secure: env.secureCookies },
      staffOnly: false,
      languageCookie: LANGUAGE_COOKIE,
    });
  }
  return instance;
}
