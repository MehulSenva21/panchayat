import 'server-only';
import { type ApiClient } from '@gp/api-client';
import { cookies, headers } from 'next/headers';
import { sessionBff } from './bff';

/**
 * The signed-in person's access token for Server Components, or null. Never refreshes (Server
 * Components cannot set cookies): proxy.ts has already refreshed an expiring session before the
 * page renders. Never pass the token to a Client Component.
 */
export async function getAccessToken(): Promise<string | null> {
  const jar = await cookies();
  const header = jar
    .getAll()
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join('; ');
  return (await sessionBff().readSession(header)).accessToken;
}

/**
 * API client for Server Components and Server Functions, acting for the current browser (its IP
 * chain and User-Agent are forwarded) with its session, if any. The API decides what is allowed.
 */
export async function serverApi(): Promise<ApiClient> {
  return sessionBff().apiFor(await headers(), await getAccessToken());
}
