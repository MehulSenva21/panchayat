import { sessionBff } from '@/lib/session/bff';

/** Updates the signed-in citizen's profile (UpdateProfileDto) → 200 { data: Profile }. Same-origin JSON only. */
export function PATCH(request: Request): Promise<Response> {
  return sessionBff().updateProfile(request);
}
