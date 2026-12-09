import { sessionBff } from '@/lib/session/bff';

/** Revokes a role `{ reason }` (POST /admin/role-assignments/:id/revoke, roles.assign). */
export async function POST(
  request: Request,
  { params }: RouteContext<'/session/role-assignments/[id]/revoke'>,
): Promise<Response> {
  const { id } = await params;
  return sessionBff().revokeRole(request, id);
}
