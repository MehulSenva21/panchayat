/// <reference types="node" />
import { type AuthTokens, type SignInResult } from '@gp/types';
import { createSessionBff, type SessionBffConfig } from './bff';

export const APP_ORIGIN = 'https://admin.example.test';
export const SECRET = 'test-secret-that-is-long-enough-0123456789';
export const T0 = Date.parse('2026-12-08T10:00:00Z');

export interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
  /** The body as sent, e.g. a FormData for uploads. */
  raw?: unknown;
}

type Handler = (call: Recorded) => Response | Promise<Response>;

/** A fake API: answers by "METHOD /path" and records every call. */
export class FakeApi {
  readonly calls: Recorded[] = [];
  private readonly routes = new Map<string, Handler>();

  on(route: string, handler: Handler): this {
    this.routes.set(route, handler);
    return this;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const call = {
      method: init?.method ?? 'GET',
      path,
      query: url.searchParams,
      headers: new Headers(init?.headers),
      body,
      raw: init?.body,
    };
    this.calls.push(call);
    const handler = this.routes.get(`${call.method} ${path}`);
    if (!handler) return json(404, { error: { code: 'NOT_FOUND', message: 'no route' } });
    return handler(call);
  };

  called(route: string): Recorded[] {
    return this.calls.filter((c) => `${c.method} ${c.path}` === route);
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function apiError(status: number, code: string, details?: unknown, headers?: Record<string, string>) {
  return json(status, { error: { code, message: code, details, requestId: 'req-1' } }, headers);
}

let serial = 0;
export function tokens(overrides: Partial<AuthTokens> = {}): AuthTokens {
  serial += 1;
  return {
    accessToken: `access-${serial}`,
    tokenType: 'Bearer',
    expiresIn: 900,
    refreshToken: `refresh-${serial}`,
    refreshExpiresAt: new Date(T0 + 30 * 86_400_000).toISOString(),
    ...overrides,
  };
}

export function signInResult(overrides: Partial<SignInResult> = {}): SignInResult {
  return {
    ...tokens(),
    isNewUser: false,
    user: { id: 'user-1', phone: '+919876543210', fullName: 'Test Person', preferredLanguageCode: 'gu' },
    ...overrides,
  };
}

export function makeBff(api: FakeApi, overrides: Partial<SessionBffConfig> = {}, clock = { now: T0 }) {
  return createSessionBff({
    apiBaseUrl: 'http://api.internal/api/v1',
    appOrigin: APP_ORIGIN,
    cookieSecret: SECRET,
    cookie: { prefix: 'gpa', sameSite: 'Strict', secure: true },
    staffOnly: false,
    fetch: api.fetch,
    now: () => clock.now,
    ...overrides,
  });
}

/** A same-origin browser POST. */
export function post(path: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${APP_ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      Origin: APP_ORIGIN,
      'Content-Type': 'application/json',
      'User-Agent': 'TestBrowser/1.0',
      'X-Forwarded-For': '203.0.113.9',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** The Cookie header a browser would send after receiving these Set-Cookie values. */
export function cookieHeaderFrom(setCookies: readonly string[]): string {
  return setCookies
    .map((c) => c.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
}

export function setCookiesOf(response: Response): string[] {
  return response.headers.getSetCookie();
}
