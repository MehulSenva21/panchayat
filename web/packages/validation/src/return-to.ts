/**
 * Post-sign-in redirect targets (`returnTo`). Only a path on this site is accepted, so a link like
 * `/sign-in?returnTo=https://evil.example` cannot send someone elsewhere after they sign in.
 */

/** Base used only to parse; never part of the result. */
const PARSE_BASE = 'https://return-to.invalid';
const MAX_LENGTH = 2048;

/**
 * Returns `value` as a same-site path (path + query + hash) if it is one, otherwise `fallback`.
 * Rejects absolute and protocol-relative URLs (`//host`, `/\\host`), backslashes, control
 * characters and anything that would resolve to another origin.
 */
export function safeReturnTo(value: unknown, fallback = '/'): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LENGTH) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  // Browsers treat "\" like "/" and drop tabs/newlines, which can turn "/\\evil" into "//evil".
  if (value.includes('\\') || hasControlCharacter(value)) return fallback;
  let url: URL;
  try {
    url = new URL(value, PARSE_BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== PARSE_BASE) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Whether `value` is accepted unchanged by safeReturnTo. */
export function isSafeReturnTo(value: unknown): value is string {
  return typeof value === 'string' && safeReturnTo(value, '') === value;
}
