/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { callSession } from './session-client';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('session client', () => {
  it('sends JSON with same-origin credentials and returns data', async () => {
    let seen: RequestInit | undefined;
    const result = await callSession<{ a: number }>('/session/x', { body: { b: 1 } }, (_url, init) => {
      seen = init;
      return Promise.resolve(json(200, { data: { a: 1 } }));
    });
    assert.deepEqual(result, { ok: true, status: 200, data: { a: 1 } });
    assert.equal(seen?.credentials, 'same-origin');
    assert.equal((seen?.headers as Record<string, string>)['Content-Type'], 'application/json');
  });

  it('returns API errors with Retry-After, and never throws on network failure', async () => {
    const limited = await callSession('/session/x', {}, () =>
      Promise.resolve(
        json(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'Retry-After': '30' }),
      ),
    );
    assert.equal(limited.ok, false);
    if (!limited.ok) assert.equal(limited.error.retryAfterSeconds, 30);
    const offline = await callSession('/session/x', {}, () => Promise.reject(new TypeError('offline')));
    assert.equal(offline.ok, false);
    if (!offline.ok) assert.equal(offline.error.code, 'NETWORK_ERROR');
  });

  it('retries once when the session is being refreshed by a parallel request', async () => {
    let calls = 0;
    const result = await callSession('/session/x', {}, () => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? json(409, { error: { code: 'REFRESH_IN_PROGRESS', message: 'wait' } }, { 'Retry-After': '0' })
          : new Response(null, { status: 204 }),
      );
    });
    assert.equal(calls, 2);
    assert.equal(result.ok, true);
  });

  it('gives up after one retry', async () => {
    let calls = 0;
    const result = await callSession('/session/x', {}, () => {
      calls += 1;
      return Promise.resolve(json(409, { error: { code: 'REFRESH_IN_PROGRESS', message: 'wait' } }));
    });
    assert.equal(calls, 2);
    assert.equal(result.ok, false);
  });
});
