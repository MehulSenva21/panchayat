import { sessionBff } from '@/lib/session/bff';

type Context = RouteContext<'/session/officers/[[...path]]'>;

/**
 * Department officers for the signed-in official: profiles, transfers, history, photos and sign-in
 * access. The API checks departments.manage (and roles.assign for access) and the scope every time.
 */
async function handle(request: Request, { params }: Context): Promise<Response> {
  return sessionBff().adminOfficers(request, (await params).path ?? []);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
