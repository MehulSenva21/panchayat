/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applySetCookies, cookieNames, parseCookieHeader, serializeCookie } from './cookies';
import { checkSameOrigin } from './origin';
import { seal, unseal } from './seal';
import { APP_ORIGIN, SECRET, T0, tokens } from './test-support';
import { TokenCookies } from './token-cookies';

const secure = { prefix: 'gpa', sameSite: 'Strict', secure: true } as const;

describe('sealed cookie values', () => {
  it('round-trips, and hides the content', async () => {
    const value = await seal(SECRET, 'a', { t: 'secret-token', e: 1 });
    assert.ok(value.startsWith('v1.'));
    assert.ok(!value.includes('secret-token'));
    assert.deepEqual(await unseal(SECRET, 'a', value), { t: 'secret-token', e: 1 });
  });

  it('rejects altered values, another purpose and another secret', async () => {
    const value = await seal(SECRET, 'access', { t: 'x', e: 1 });
    // Flip a character inside the ciphertext (the last one may only carry padding bits).
    const index = 10;
    const flipped = value.slice(0, index) + (value[index] === 'A' ? 'B' : 'A') + value.slice(index + 1);
    assert.equal(await unseal(SECRET, 'access', flipped), null);
    assert.equal(await unseal(SECRET, 'refresh', value), null);
    assert.equal(await unseal(`${SECRET}-other`, 'access', value), null);
    assert.equal(await unseal(SECRET, 'access', 'v1.!!!'), null);
    assert.equal(await unseal(SECRET, 'access', 'plain-token'), null);
  });
});

describe('cookies', () => {
  it('uses host-only __Host- names, HttpOnly, Secure and the SameSite policy', () => {
    const names = cookieNames(secure);
    assert.deepEqual(names, { access: '__Host-gpa_at', refresh: '__Host-gpa_rt', retry: '__Host-gpa_retry' });
    assert.equal(
      serializeCookie(secure, names.access, 'v', 900.7),
      '__Host-gpa_at=v; Path=/; Max-Age=900; HttpOnly; SameSite=Strict; Secure',
    );
  });

  it('drops Secure and the prefix only for plain-http development', () => {
    const dev = { prefix: 'gpp', sameSite: 'Lax', secure: false } as const;
    assert.equal(cookieNames(dev).access, 'gpp_at');
    assert.equal(
      serializeCookie(dev, 'gpp_at', 'v', 1),
      'gpp_at=v; Path=/; Max-Age=1; HttpOnly; SameSite=Lax',
    );
  });

  it('parses Cookie headers and applies Set-Cookie values to them', () => {
    assert.deepEqual(
      [...parseCookieHeader('a=1; b=2; a=3; junk; =x')],
      [
        ['a', '1'],
        ['b', '2'],
      ],
    );
    assert.equal(applySetCookies('a=1; b=2', ['a=9; Path=/', 'b=; Max-Age=0', 'c=3; Path=/']), 'a=9; c=3');
  });
});

describe('token cookies', () => {
  it('stores sealed tokens with lifetimes from the API, and reads them back', async () => {
    const store = new TokenCookies(secure, SECRET, () => T0);
    const issued = tokens();
    const set = await store.issue(issued);
    assert.equal(set.length, 2);
    assert.ok(set.every((c) => !c.includes(issued.accessToken) && !c.includes(issued.refreshToken)));
    assert.match(
      set[0] ?? '',
      /^__Host-gpa_at=v1\.[^;]+; Path=\/; Max-Age=900; HttpOnly; SameSite=Strict; Secure$/,
    );
    assert.match(set[1] ?? '', /Max-Age=2592000;/);
    const header = set.map((c) => c.split(';')[0]).join('; ');
    const read = await store.read(header);
    assert.equal(read.access?.token, issued.accessToken);
    assert.equal(read.refresh?.token, issued.refreshToken);
    assert.equal(read.stale, false);
  });

  it('treats an access token in its last 30 seconds as gone, and flags unreadable cookies', async () => {
    let now = T0;
    const store = new TokenCookies(secure, SECRET, () => now);
    const header = (await store.issue(tokens())).map((c) => c.split(';')[0]).join('; ');
    now = T0 + 871_000;
    const late = await store.read(header);
    assert.equal(late.access, undefined);
    assert.ok(late.refresh);
    const forged = await store.read('__Host-gpa_rt=v1.forged');
    assert.equal(forged.refresh, undefined);
    assert.equal(forged.stale, true);
  });

  it('clears every session cookie', () => {
    const cleared = new TokenCookies(secure, SECRET).clear();
    assert.equal(cleared.length, 3);
    assert.ok(cleared.every((c) => c.includes('Max-Age=0')));
  });
});

describe('same-origin check', () => {
  const request = (headers: Record<string, string>) =>
    new Request(`${APP_ORIGIN}/session/sign-out`, { method: 'POST', headers });

  it('accepts this origin, or Sec-Fetch-Site same-origin without Origin', () => {
    assert.deepEqual(checkSameOrigin(request({ Origin: APP_ORIGIN }), APP_ORIGIN, { body: false }), {
      ok: true,
    });
    assert.deepEqual(
      checkSameOrigin(request({ 'Sec-Fetch-Site': 'same-origin' }), APP_ORIGIN, { body: false }),
      { ok: true },
    );
  });

  it('refuses other origins, look-alikes, null and missing provenance', () => {
    for (const origin of [
      'https://evil.test',
      `${APP_ORIGIN}.evil.test`,
      'http://admin.example.test',
      'null',
    ]) {
      assert.equal(
        checkSameOrigin(request({ Origin: origin }), APP_ORIGIN, { body: false }).ok,
        false,
        origin,
      );
    }
    assert.equal(checkSameOrigin(request({}), APP_ORIGIN, { body: false }).ok, false);
    assert.equal(
      checkSameOrigin(request({ 'Sec-Fetch-Site': 'same-site' }), APP_ORIGIN, { body: false }).ok,
      false,
    );
  });

  it('requires a JSON body type when the endpoint takes a body', () => {
    const form = request({ Origin: APP_ORIGIN, 'Content-Type': 'text/plain' });
    assert.deepEqual(checkSameOrigin(form, APP_ORIGIN, { body: true }), {
      ok: false,
      reason: 'content-type',
    });
    const ok = request({ Origin: APP_ORIGIN, 'Content-Type': 'application/json; charset=utf-8' });
    assert.deepEqual(checkSameOrigin(ok, APP_ORIGIN, { body: true }), { ok: true });
  });
});
