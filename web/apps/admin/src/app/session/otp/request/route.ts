import { sessionBff } from '@/lib/session/bff';

/** Sends a sign-in code: { phone } → 202 { data: { expiresIn, resendAfter } }. Same-origin JSON POST only (CSRF). */
export function POST(request: Request): Promise<Response> {
  return sessionBff().requestOtp(request);
}
