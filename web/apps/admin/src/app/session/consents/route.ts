import { sessionBff } from '@/lib/session/bff';

/**
 * Accepts the legal documents an official still owes, as the signed-in official:
 * { consents: [{ purpose, version, granted: true }] } → 204. Same-origin JSON POST only (CSRF).
 */
export function POST(request: Request): Promise<Response> {
  return sessionBff().acceptConsents(request);
}
