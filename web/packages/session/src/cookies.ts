/** Cookie names, serialisation and parsing for the session cookies. */

export type SameSite = 'Strict' | 'Lax';

export interface CookiePolicy {
  /** Short app prefix: `gpa` (admin), `gpp` (public). */
  prefix: string;
  /** Strict for the admin site; Lax for the public site (links from SMS keep the person signed in). */
  sameSite: SameSite;
  /**
   * Secure cookies with the `__Host-` prefix (host-only, Path=/, HTTPS). Always true in
   * production (APP_ORIGIN must be https); false only for plain-http local development.
   */
  secure: boolean;
}

export interface CookieNames {
  access: string;
  refresh: string;
  /** Marks a navigation already retried once while another request was refreshing. */
  retry: string;
}

export function cookieNames(policy: CookiePolicy): CookieNames {
  const host = policy.secure ? '__Host-' : '';
  return {
    access: `${host}${policy.prefix}_at`,
    refresh: `${host}${policy.prefix}_rt`,
    retry: `${host}${policy.prefix}_retry`,
  };
}

/** A Set-Cookie value. Always HttpOnly and Path=/; `maxAge` 0 deletes the cookie. */
export function serializeCookie(policy: CookiePolicy, name: string, value: string, maxAge: number): string {
  const parts = [
    `${name}=${value}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
    'HttpOnly',
    `SameSite=${policy.sameSite}`,
  ];
  if (policy.secure) parts.push('Secure');
  return parts.join('; ');
}

/** Cookies of a Cookie request header (first value wins, as browsers send the most specific first). */
export function parseCookieHeader(header: string | null | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (name && !cookies.has(name)) cookies.set(name, part.slice(index + 1).trim());
  }
  return cookies;
}

/**
 * The Cookie request header as it will look after the browser applies `setCookies`: used by the
 * proxy so the page rendered in the same request already sees the refreshed session.
 */
export function applySetCookies(header: string | null | undefined, setCookies: readonly string[]): string {
  const cookies = parseCookieHeader(header);
  for (const set of setCookies) {
    const [pair = '', ...attributes] = set.split(';');
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const deleted = attributes.some((a) => a.trim().toLowerCase() === 'max-age=0');
    if (deleted) cookies.delete(name);
    else cookies.set(name, pair.slice(index + 1).trim());
  }
  return Array.from(cookies, ([name, value]) => `${name}=${value}`).join('; ');
}
