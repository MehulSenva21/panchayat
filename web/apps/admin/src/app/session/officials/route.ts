import { sessionBff } from '@/lib/session/bff';

/**
 * Appoints an official by mobile number (POST /admin/officials, roles.assign) → 201
 * { data: AppointmentResult }. The API checks the authority, the role's place and the account.
 */
export function POST(request: Request): Promise<Response> {
  return sessionBff().appointOfficial(request);
}
