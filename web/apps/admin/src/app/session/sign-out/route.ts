import { sessionBff } from '@/lib/session/bff';

/** Ends this sign-in and clears the session cookies (204). Same-origin JSON POST only (CSRF). */
export function POST(request: Request): Promise<Response> {
  return sessionBff().signOut(request);
}
