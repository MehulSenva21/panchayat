import { pageSecurity } from '@gp/session';
import { NextResponse, type NextRequest } from 'next/server';
import { PATH_HEADER } from '@/lib/access/admin-outcome';
import { sessionBff } from '@/lib/session/bff';

/**
 * Runs before every page renders:
 * - keeps the session usable: when the access token has expired, refreshes it once (shared by
 *   parallel requests of the same browser), stores the new tokens in the response cookies and hands
 *   the new access cookie to this request's render. Authorisation is never decided here: the API
 *   checks every call;
 * - sets the page's security headers: a Content-Security-Policy with a fresh nonce (Next.js adds it
 *   to its scripts) and, on https in production, Strict-Transport-Security.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const bff = sessionBff();
  const security = pageSecurity({
    development: process.env.NODE_ENV === 'development',
    https: bff.appOrigin.startsWith('https://'),
  });
  const decision = await bff.proxyDecision(request);

  if (decision.type === 'retry') {
    // Another server instance is rotating this browser's token: come back once for its cookies.
    const again = new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, bff.appOrigin);
    const response = NextResponse.redirect(again, 307);
    for (const cookie of decision.setCookies) response.headers.append('Set-Cookie', cookie);
    for (const [name, value] of security.response) response.headers.set(name, value);
    return response;
  }

  // Always rebuild the request headers: the refreshed cookie (if any), the security policy with this
  // request's nonce, and the requested path for layouts. Values sent by the browser under these
  // names are replaced, never trusted.
  const headers = new Headers(request.headers);
  for (const [name, value] of security.request) headers.set(name, value);
  if (decision.requestCookie !== null) {
    if (decision.requestCookie) headers.set('cookie', decision.requestCookie);
    else headers.delete('cookie');
  }
  const path = request.nextUrl.clone();
  path.searchParams.delete('_rsc'); // Next.js's internal cache-busting parameter
  headers.set(PATH_HEADER, `${path.pathname}${path.search}`);
  const response = NextResponse.next({ request: { headers } });
  for (const cookie of decision.setCookies) response.headers.append('Set-Cookie', cookie);
  for (const [name, value] of security.response) response.headers.set(name, value);
  return response;
}

export const config = {
  // Pages and Server Functions only: not static files, images, or the session endpoints (which
  // manage the session themselves and get their own policy from next.config.ts).
  matcher: ['/((?!_next/static|_next/image|session/|favicon.ico|.*\\.[A-Za-z0-9]+$).*)'],
};
