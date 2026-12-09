/// <reference types="node" />
import { ErrorCode } from '@gp/types';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiClient } from './client';
import { ApiError, parseRetryAfter } from './errors';

type Call = { url: string; init: RequestInit };

/** A client whose fetch records the request and answers with `response`. */
function clientAnswering(
  response: () => Response,
  extra: Parameters<typeof createApiClient>[0] | object = {},
) {
  const calls: Call[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test/api/v1',
    fetch: (input, init) => {
      calls.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} });
      return Promise.resolve(response());
    },
    ...extra,
  });
  return { client, calls };
}

const errorResponse = (
  status: number,
  code: string,
  details?: unknown,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify({ error: { code, message: 'x', details, requestId: 'r1' } }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error;
  }
  assert.fail('expected the request to fail');
}

describe('session states', () => {
  it('recognises a refresh already in progress (409) as neither terminal nor unauthenticated', async () => {
    const { client } = clientAnswering(() => errorResponse(409, ErrorCode.REFRESH_IN_PROGRESS));
    const error = await failure(client.post('/auth/refresh', { refreshToken: 't' }));
    assert.equal(error.status, 409);
    assert.equal(error.isRefreshInProgress, true);
    assert.equal(error.isSessionTerminal, false);
    assert.equal(error.isUnauthenticated, false);
  });

  it('treats token reuse and suspension as terminal', async () => {
    for (const code of [ErrorCode.REFRESH_TOKEN_REUSED, ErrorCode.ACCOUNT_SUSPENDED]) {
      const { client } = clientAnswering(() =>
        errorResponse(code === ErrorCode.ACCOUNT_SUSPENDED ? 403 : 401, code),
      );
      const error = await failure(client.get('/citizen/me'));
      assert.equal(error.isSessionTerminal, true, code);
    }
  });

  it('treats an expired access token as "refresh first", not terminal', async () => {
    const { client } = clientAnswering(() => errorResponse(401, ErrorCode.UNAUTHENTICATED));
    const error = await failure(client.get('/citizen/me'));
    assert.equal(error.isUnauthenticated, true);
    assert.equal(error.isSessionTerminal, false);
  });
});

describe('retry-after', () => {
  it('reads the Retry-After header of a 429', async () => {
    const { client } = clientAnswering(() =>
      errorResponse(429, ErrorCode.RATE_LIMITED, undefined, { 'Retry-After': '42' }),
    );
    assert.equal((await failure(client.post('/auth/otp/request', {}))).retryAfterSeconds, 42);
  });

  it('falls back to details.retryAfterSeconds', async () => {
    const { client } = clientAnswering(() =>
      errorResponse(429, ErrorCode.RATE_LIMITED, { retryAfterSeconds: 29.2 }),
    );
    assert.equal((await failure(client.post('/auth/otp/request', {}))).retryAfterSeconds, 30);
  });

  it('parses seconds and HTTP dates, ignoring nonsense', () => {
    const now = Date.parse('2026-12-08T10:00:00Z');
    assert.equal(parseRetryAfter('120', now), 120);
    assert.equal(parseRetryAfter('Tue, 08 Dec 2026 10:01:00 GMT', now), 60);
    assert.equal(parseRetryAfter('0', now), undefined);
    assert.equal(parseRetryAfter('soon', now), undefined);
    assert.equal(parseRetryAfter(null, now), undefined);
  });
});

describe('forwarded headers (BFF)', () => {
  const ok = () => new Response(JSON.stringify({ data: {} }), { status: 200 });

  it('forwards only the client IP chain, User-Agent and request id', async () => {
    const { client, calls } = clientAnswering(ok, {
      getAccessToken: () => 'access-token',
      getForwardedHeaders: () => ({
        'X-Forwarded-For': '203.0.113.9',
        'User-Agent': 'Mozilla/5.0',
        'X-Request-Id': 'abc',
        Authorization: 'Bearer stolen',
        Cookie: 'session=1',
        Host: 'evil.example',
      }),
    });
    await client.get('/citizen/me');
    const headers = new Headers(calls[0]!.init.headers);
    assert.equal(headers.get('x-forwarded-for'), '203.0.113.9');
    assert.equal(headers.get('user-agent'), 'Mozilla/5.0');
    assert.equal(headers.get('x-request-id'), 'abc');
    assert.equal(headers.get('authorization'), 'Bearer access-token');
    assert.equal(headers.get('cookie'), null);
    assert.equal(headers.get('host'), null);
  });

  it('drops values with line breaks or empty values', async () => {
    const { client, calls } = clientAnswering(ok, {
      getForwardedHeaders: () => ({ 'User-Agent': 'a\r\nX-Evil: 1', 'X-Forwarded-For': '' }),
    });
    await client.get('/public/legal/consents');
    const headers = new Headers(calls[0]!.init.headers);
    assert.equal(headers.get('user-agent'), null);
    assert.equal(headers.get('x-forwarded-for'), null);
  });

  it('sends nothing extra when not configured', async () => {
    const { client, calls } = clientAnswering(ok);
    await client.get('/public/legal/consents');
    assert.deepEqual(Object.keys(calls[0]!.init.headers as Record<string, string>), ['Accept']);
  });
});

describe('uploads and binary responses', () => {
  it('sends a FormData body as is, without a JSON content type', async () => {
    const { client, calls } = clientAnswering(
      () => new Response(JSON.stringify({ data: { ok: true } }), { status: 200 }),
    );
    const form = new FormData();
    form.append('photo', new Blob([new Uint8Array([1, 2, 3])]), 'photo');
    await client.put('/citizen/me/photo', undefined, { form });
    assert.equal(calls[0]?.init.body, form);
    assert.equal((calls[0]?.init.headers as Record<string, string>)['Content-Type'], undefined);
  });

  it('returns bytes for 200, nothing for 304, and throws the API error otherwise', async () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const ok = clientAnswering(() => new Response(bytes, { status: 200, headers: { ETag: '"e"' } }), {
      getAccessToken: () => 'tok',
    });
    const result = await ok.client.getBinary('/citizen/me/photo', { headers: { 'If-None-Match': '"x"' } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.bytes, bytes);
    assert.equal(result.headers.get('etag'), '"e"');
    const sent = ok.calls[0]?.init.headers as Record<string, string>;
    assert.equal(sent.Authorization, 'Bearer tok');
    assert.equal(sent.Accept, '*/*');
    assert.equal(sent['If-None-Match'], '"x"');

    const notModified = clientAnswering(() => new Response(null, { status: 304 }));
    assert.deepEqual((await notModified.client.getBinary('/p')).bytes, null);

    const missing = clientAnswering(() => errorResponse(404, ErrorCode.NOT_FOUND));
    const error = await failure(missing.client.getBinary('/p'));
    assert.equal(error.status, 404);
    assert.equal(error.code, ErrorCode.NOT_FOUND);
  });
});
