import { sessionBff } from '@/lib/session/bff';

/** Checks the code and starts the session (HttpOnly cookies): { phone, code, consents?, returnTo? }. Same-origin JSON POST only (CSRF). */
export function POST(request: Request): Promise<Response> {
  return sessionBff().verifyOtp(request);
}
