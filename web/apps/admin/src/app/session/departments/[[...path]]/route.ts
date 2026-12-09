import { sessionBff } from '@/lib/session/bff';

type Context = RouteContext<'/session/departments/[[...path]]'>;

/**
 * Department Management for the signed-in official: list, details, add, edit, move, (de)activate,
 * history and logo, plus the department options for staff forms. The API checks departments.manage
 * and its scope on every request.
 */
async function handle(request: Request, { params }: Context): Promise<Response> {
  return sessionBff().adminDepartments(request, (await params).path ?? []);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
