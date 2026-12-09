import { sessionBff } from '@/lib/session/bff';

/**
 * Updates the signed-in official's own profile (the API's UpdateProfileDto: name, email, ...)
 * → 200 { data: Profile }. Same-origin JSON only. Roles, permissions and scope are not part of it:
 * the API refuses unknown fields.
 */
export function PATCH(request: Request): Promise<Response> {
  return sessionBff().updateProfile(request);
}
