import { sessionBff } from '@/lib/session/bff';

/** { data: { signedIn } } for the page header. No token or personal data. */
export function GET(request: Request): Promise<Response> {
  return sessionBff().status(request);
}
