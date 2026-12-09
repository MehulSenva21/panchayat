import { sessionBff } from '@/lib/session/bff';

type Context = RouteContext<'/session/officer-types/[[...path]]'>;

/** Officer types: list for forms; add and edit at national scope (checked by the API). */
async function handle(request: Request, { params }: Context): Promise<Response> {
  return sessionBff().adminOfficerTypes(request, (await params).path ?? []);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
