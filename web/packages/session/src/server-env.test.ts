/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadServerEnv } from './server-env';

const defaults = { appOrigin: 'http://localhost:3001' };
const SECRET = 'a'.repeat(16) + 'b'.repeat(16);

describe('server env', () => {
  it('defaults to the local setup in development, with a random secret shared by the whole process', () => {
    const env = loadServerEnv({ NODE_ENV: 'development' }, defaults);
    assert.equal(env.apiInternalUrl, 'http://localhost:3000/api/v1');
    assert.equal(env.appOrigin, 'http://localhost:3001');
    assert.equal(env.secureCookies, false);
    assert.match(env.cookieSecret, /^[0-9a-f]{64}$/);
    // Next.js loads this module once per bundle (proxy, route handlers): every copy must seal and
    // open cookies with the same secret, or sessions are dropped right after sign-in.
    assert.equal(loadServerEnv({}, defaults).cookieSecret, env.cookieSecret);
    const key = Symbol.for('gp.session.developmentCookieSecret');
    assert.equal((globalThis as Record<symbol, unknown>)[key], env.cookieSecret);
  });

  it('requires every setting in production', () => {
    assert.throws(
      () => loadServerEnv({ NODE_ENV: 'production' }, defaults),
      /API_INTERNAL_URL is required; APP_ORIGIN is required; SESSION_COOKIE_SECRET is required/,
    );
  });

  it('accepts a complete production configuration with secure cookies', () => {
    const env = loadServerEnv(
      {
        NODE_ENV: 'production',
        API_INTERNAL_URL: 'http://api.internal:3000/api/v1',
        APP_ORIGIN: 'https://admin.example.gov.in',
        SESSION_COOKIE_SECRET: SECRET,
      },
      defaults,
    );
    assert.equal(env.secureCookies, true);
  });

  it('refuses unsafe values without echoing them', () => {
    const base = {
      NODE_ENV: 'production',
      API_INTERNAL_URL: 'http://api.internal/api/v1',
      APP_ORIGIN: 'https://admin.example.gov.in',
      SESSION_COOKIE_SECRET: SECRET,
    };
    const cases: [Record<string, string>, RegExp][] = [
      [{ APP_ORIGIN: 'http://admin.example.gov.in' }, /must be https/],
      [{ APP_ORIGIN: 'https://admin.example.gov.in/' }, /exact origin/],
      [{ SESSION_COOKIE_SECRET: 'short-secret' }, /at least 32/],
      [{ SESSION_COOKIE_SECRET: 'change-me-change-me-change-me-change-me' }, /placeholder/],
      [{ API_INTERNAL_URL: 'ftp://api.internal' }, /must be http/],
      [{ API_INTERNAL_URL: 'not a url' }, /not a URL/],
    ];
    for (const [override, message] of cases) {
      assert.throws(
        () => loadServerEnv({ ...base, ...override }, defaults),
        (error: Error) =>
          message.test(error.message) && !error.message.includes(Object.values(override)[0] ?? '~'),
      );
    }
  });
});
