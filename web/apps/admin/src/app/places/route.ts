import { sessionBff } from '@/lib/session/bff';

/**
 * GET /places?level=states|districts|talukas|panchayats&parent=<uuid>
 * Public geography for the appointment form's place pickers, read server-side (no personal data).
 * Choosing a place grants nothing: the API checks that it is inside the administrator's scope.
 */
export function GET(request: Request): Promise<Response> {
  return sessionBff().places(request);
}
