import { sessionBff } from '@/lib/session/bff';

/**
 * GET /places?level=states|districts|talukas|panchayats|places&parent=<uuid>
 * Public geography for the profile's place pickers, read server-side (no session, no personal data).
 */
export function GET(request: Request): Promise<Response> {
  return sessionBff().places(request);
}
