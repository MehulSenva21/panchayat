import { sessionBff } from '@/lib/session/bff';

/**
 * Finds a person by mobile number `{ phone }` → 200 { data: PersonLookup } (GET /admin/users,
 * users.read). 404 for no account and for anyone outside the official's scope alike.
 */
export function POST(request: Request): Promise<Response> {
  return sessionBff().findPerson(request);
}
