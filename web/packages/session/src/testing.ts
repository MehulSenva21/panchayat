/// <reference types="node" />
/**
 * Helpers for the real-API end-to-end tests of the web apps (`@gp/session/testing`). Test code only:
 * never import it from an app. The tests run under web/scripts/e2e-local.mjs, which starts the
 * API, the databases and the production builds of the sites.
 *
 * Requests go to a site exactly as a browser's would (Origin header, cookies, no redirect following).
 * Tokens are read from the sealed cookies with the run's secret only to check outcomes at the API.
 */
import { randomInt } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { cookieNames } from './cookies';
import { unseal } from './seal';

/** A run setting passed by e2e-local.mjs. */
export function e2eEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run the e2e tests with web/scripts/e2e-local.mjs`);
  return value;
}

/** A random, valid Indian test mobile number. */
export function newPhone(): string {
  return `+9198${randomInt(10_000_000, 99_999_999)}`;
}

let nextId = 0;

/**
 * The latest sign-in code sent to this number. The runner reads it from the API's console SMS
 * driver and hands it over the IPC channel: it is never printed or written to disk.
 */
export async function otpFor(phone: string): Promise<string> {
  const send = process.send?.bind(process);
  if (!send) throw new Error('No IPC channel: run the e2e tests with web/scripts/e2e-local.mjs');
  for (let attempt = 0; attempt < 20; attempt++) {
    const id = ++nextId;
    const code = await new Promise<string | null>((resolve) => {
      const listener = (message: unknown) => {
        const m = message as { type?: string; id?: number; code?: string | null };
        if (m.type === 'otp' && m.id === id) {
          process.off('message', listener);
          resolve(m.code ?? null);
        }
      };
      process.on('message', listener);
      send({ type: 'otp', id, last4: phone.slice(-4) });
    });
    if (code) return code;
    // The API may log the message a moment after answering.
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('No sign-in code was sent');
}

/** Cookies a browser would hold for a site. */
export type Jar = Map<string, string>;

export interface SiteResponse {
  status: number;
  /** Parsed JSON, a Buffer for images, otherwise the text. */
  body: unknown;
  setCookies: string[];
  location: string | null;
  headers: Headers;
}

export interface SiteRequest {
  method?: string;
  body?: unknown;
  /** A multipart body (the browser sets the boundary); not combined with `body`. */
  form?: FormData;
  jar?: Jar;
  /** Origin header: the site's own by default; null sends none. */
  origin?: string | null;
  headers?: Record<string, string>;
}

export interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export function errorOf(response: { body: unknown }): ErrorBody {
  return (response.body as { error: ErrorBody }).error;
}

/** Applies Set-Cookie values to a jar (Max-Age=0 deletes), as a browser would. */
export function store(jar: Jar, setCookies: readonly string[]): Jar {
  for (const cookie of setCookies) {
    const pair = cookie.split(';')[0] ?? '';
    const index = pair.indexOf('=');
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (/;\s*max-age=0(\s*;|$)/i.test(cookie) || value === '') jar.delete(name);
    else jar.set(name, value);
  }
  return jar;
}

/** A direct call to the real API (to check outcomes; not something a site does for a browser). */
export async function callApi(
  apiUrl: string,
  path: string,
  options: { token?: string; method?: string; body?: unknown } = {},
): Promise<{ status: number; body: { data?: unknown; error?: ErrorBody } }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${apiUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as { data?: unknown }) : {} };
}

export interface E2eSiteConfig {
  /** Where the site is served in the test, e.g. http://127.0.0.1:4100 */
  url: string;
  /** Its configured APP_ORIGIN (https), sent as the Origin header. */
  origin: string;
  cookieSecret: string;
  /** Cookie prefix: gpa (admin) or gpp (public). */
  prefix: string;
}

export function e2eSite(config: E2eSiteConfig) {
  const names = cookieNames({ prefix: config.prefix, sameSite: 'Lax', secure: true });

  /** One request to the site, with no redirect following. */
  async function site(path: string, request: SiteRequest = {}): Promise<SiteResponse> {
    const headers: Record<string, string> = { ...request.headers };
    if (request.origin !== null) headers.Origin = request.origin ?? config.origin;
    if (request.body !== undefined) headers['Content-Type'] = 'application/json';
    if (request.jar && request.jar.size > 0) {
      headers.Cookie = [...request.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    const res = await fetch(`${config.url}${path}`, {
      method: request.method ?? (request.body === undefined && request.form === undefined ? 'GET' : 'POST'),
      headers,
      body: request.form ?? (request.body === undefined ? undefined : JSON.stringify(request.body)),
      redirect: 'manual',
    });
    if ((res.headers.get('content-type') ?? '').startsWith('image/')) {
      return {
        status: res.status,
        body: Buffer.from(await res.arrayBuffer()),
        setCookies: res.headers.getSetCookie(),
        location: res.headers.get('location'),
        headers: res.headers,
      };
    }
    const text = await res.text();
    let body: unknown = text;
    if ((res.headers.get('content-type') ?? '').includes('application/json') && text) body = JSON.parse(text);
    return {
      status: res.status,
      body,
      setCookies: res.headers.getSetCookie(),
      location: res.headers.get('location'),
      headers: res.headers,
    };
  }

  /** The tokens inside the sealed session cookies of a jar. */
  async function tokensOf(jar: Jar): Promise<{ access?: string; refresh?: string }> {
    const read = async (name: string) => {
      const value = jar.get(name);
      if (value === undefined) return undefined;
      const payload = (await unseal(config.cookieSecret, name, value)) as { t?: string } | null;
      return payload?.t;
    };
    return { access: await read(names.access), refresh: await read(names.refresh) };
  }

  /** Requests a code through the site (waiting out a short resend wait) and returns it. */
  async function requestCode(phone: string): Promise<string> {
    let res = await site('/session/otp/request', { body: { phone } });
    const wait = (errorOf(res) as { details?: { retryAfterSeconds?: number } } | undefined)?.details
      ?.retryAfterSeconds;
    if (res.status === 429 && wait !== undefined && wait <= 5) {
      // The API's resend wait (at least one second even when configured as 0).
      await new Promise((r) => setTimeout(r, wait * 1000 + 100));
      res = await site('/session/otp/request', { body: { phone } });
    }
    if (res.status !== 202) throw new Error(`OTP request failed: ${res.status} ${JSON.stringify(res.body)}`);
    return otpFor(phone);
  }

  return {
    origin: config.origin,
    accessCookie: names.access,
    refreshCookie: names.refresh,
    site,
    tokensOf,
    requestCode,
  };
}

/**
 * Checks a page response's security headers against its HTML and returns its nonce: a strict
 * nonce-based Content-Security-Policy, every <script> carrying that nonce, no inline style
 * attributes (the policy would block them), and HSTS when the site runs on https in production.
 */
export function assertPageSecurity(response: SiteResponse, options: { hsts: boolean }): string {
  const csp = response.headers.get('content-security-policy') ?? '';
  const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1];
  if (!nonce) throw new Error(`No nonce in the page's CSP: ${csp}`);
  const expected = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  const directives = csp.split('; ');
  for (const directive of expected) {
    if (!directives.includes(directive)) throw new Error(`CSP lacks "${directive}": ${csp}`);
  }
  if (/unsafe-inline|unsafe-eval/.test(csp)) throw new Error(`CSP allows unsafe sources: ${csp}`);

  const html = String(response.body);
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]);
  if (scripts.length === 0) throw new Error('The page has no scripts to check');
  for (const tag of scripts) {
    if (!tag.includes(`nonce="${nonce}"`)) throw new Error(`Script without this request's nonce: ${tag}`);
  }
  for (const tag of html.matchAll(/<style\b[^>]*>/g)) {
    if (!tag[0].includes(`nonce="${nonce}"`))
      throw new Error(`Style without this request's nonce: ${tag[0]}`);
  }
  if (/<[a-z][^>]*\sstyle="/i.test(html)) throw new Error('The page has inline style attributes');

  const hsts = response.headers.get('strict-transport-security');
  if (options.hsts && hsts !== 'max-age=63072000; includeSubDomains') {
    throw new Error(`Expected HSTS, got: ${hsts}`);
  }
  if (!options.hsts && hsts !== null) throw new Error(`Unexpected HSTS: ${hsts}`);
  return nonce;
}

/** The client JavaScript files a page loads (paths under /_next/static). */
export function pageScripts(html: string): string[] {
  return [...new Set([...html.matchAll(/(\/_next\/static\/[^"'\s]+?\.js)/g)].map((match) => match[1] ?? ''))];
}

/**
 * A valid RGB PNG of one colour (for upload tests; no image library needed). The API needs at
 * least 64 × 64 pixels.
 */
export function testPng(width = 96, height = 96, rgb: [number, number, number] = [200, 80, 20]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit, truecolour, deflate, no filter, no interlace
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
