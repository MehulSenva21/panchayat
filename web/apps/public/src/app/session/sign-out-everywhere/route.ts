import { sessionBff } from '@/lib/session/bff';

/** Ends every sign-in of this account (204). Same-origin JSON POST only (CSRF). */
export function POST(request: Request): Promise<Response> {
  return sessionBff().signOutEverywhere(request);
}
