import { sessionBff } from '@/lib/session/bff';

type Context = RouteContext<'/session/geography/[...path]'>;

/**
 * Geographic Management for the signed-in official: lists and details (GET), add (POST) and edit
 * or (de)activate (PATCH) states, districts, talukas, Gram Panchayats and villages. The API checks
 * geography.manage and its scope on every request.
 */
export async function GET(request: Request, { params }: Context): Promise<Response> {
  return sessionBff().adminGeography(request, (await params).path);
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  return sessionBff().adminGeography(request, (await params).path);
}

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  return sessionBff().adminGeography(request, (await params).path);
}
