/**
 * CSRF defence for the session endpoints (cookie-authenticated): a state-changing request must
 * come from a page of this site. The Origin header must equal APP_ORIGIN exactly; when a browser
 * omits Origin, `Sec-Fetch-Site: same-origin` is accepted instead. Requests with neither are
 * refused, as are bodies that are not JSON (which also forces a CORS preflight cross-site).
 */
export type OriginCheck = { ok: true } | { ok: false; reason: 'origin' | 'content-type' };

export function checkSameOrigin(request: Request, appOrigin: string, opts: { body: boolean }): OriginCheck {
  const origin = request.headers.get('origin');
  if (origin !== null) {
    if (origin !== appOrigin) return { ok: false, reason: 'origin' };
  } else if (request.headers.get('sec-fetch-site') !== 'same-origin') {
    return { ok: false, reason: 'origin' };
  }
  if (opts.body) {
    const type = request.headers.get('content-type') ?? '';
    if (type.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return { ok: false, reason: 'content-type' };
    }
  }
  return { ok: true };
}
