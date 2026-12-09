import { sessionBff } from '@/lib/session/bff';

/** The signed-in person's own profile photo (image/webp); 404 when there is none. Never cached by shared caches. */
export function GET(request: Request): Promise<Response> {
  return sessionBff().profilePhoto(request);
}

/** Adds or replaces the photo: multipart/form-data with one `photo` file (JPEG, PNG or WebP, up to 5 MB). Same-origin only. */
export function PUT(request: Request): Promise<Response> {
  return sessionBff().uploadProfilePhoto(request);
}

/** Removes the photo → 200 { data: Profile }. Same-origin only. */
export function DELETE(request: Request): Promise<Response> {
  return sessionBff().removeProfilePhoto(request);
}
