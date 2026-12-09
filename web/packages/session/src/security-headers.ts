/**
 * Response security headers of the web apps' pages, set by each app's proxy on every page request.
 *
 * Content-Security-Policy (strict, nonce-based): a fresh random nonce per request. Next.js reads it from
 * the request's Content-Security-Policy header and adds it to its own scripts and styles, so only
 * those run; 'strict-dynamic' lets them load the app's chunks. Nothing inline without the nonce runs,
 * no plugins, no framing, no <base> rewrites, forms post only to this site, and the browser talks only
 * to this site (the API is reached server-side, never from the browser). Pages therefore have to be
 * rendered per request: a page prerendered at build time has no nonce and its scripts would be blocked.
 *
 * Strict-Transport-Security: only when the site is served over https in production (two years,
 * subdomains included, no preload: preloading is a separate, hard-to-undo decision per domain).
 */

export const NONCE_HEADER = 'x-nonce';
export const CSP_HEADER = 'Content-Security-Policy';
export const HSTS_HEADER = 'Strict-Transport-Security';

/** Two years, the value the HSTS preload list requires should preload ever be chosen. */
export const STRICT_TRANSPORT_SECURITY = 'max-age=63072000; includeSubDomains';

/** For responses that are never rendered as a page (the JSON session endpoints). */
export const NON_DOCUMENT_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export interface PageSecurityOptions {
  /**
   * `next dev`: React needs eval for its debugging aids and the dev server injects unnonced <style>
   * elements, so development allows eval and inline styles (never in production).
   */
  development: boolean;
  /** The site's origin is https: enables upgrade-insecure-requests and, outside development, HSTS. */
  https: boolean;
}

/** 128 random bits, base64: unguessable, and only characters Next.js accepts in a nonce. */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export function contentSecurityPolicy(nonce: string, options: PageSecurityOptions): string {
  if (!/^[A-Za-z0-9+/=]{16,}$/.test(nonce)) throw new Error('Invalid CSP nonce');
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.development ? " 'unsafe-eval'" : ''}`,
    // `next dev` injects its CSS as <style> elements without the nonce; a nonce in the list would
    // make browsers ignore 'unsafe-inline', so development uses 'unsafe-inline' alone. Production
    // styles are files or carry the nonce.
    options.development ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (options.https) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

export interface PageSecurity {
  nonce: string;
  /** Headers for the request Next.js renders (it reads the nonce from them). Replace client values. */
  request: [name: string, value: string][];
  /** Headers for the response to the browser. */
  response: [name: string, value: string][];
}

/** The headers of one page request, with a fresh nonce. */
export function pageSecurity(options: PageSecurityOptions): PageSecurity {
  const nonce = createNonce();
  const csp = contentSecurityPolicy(nonce, options);
  const response: [string, string][] = [[CSP_HEADER, csp]];
  if (options.https && !options.development) response.push([HSTS_HEADER, STRICT_TRANSPORT_SECURITY]);
  return {
    nonce,
    request: [
      [CSP_HEADER, csp],
      [NONCE_HEADER, nonce],
    ],
    response,
  };
}
