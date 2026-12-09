/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertPageSecurity, e2eEnv, pageScripts } from '@gp/session/testing';
import { API_URL, site } from './support';

// The runner serves the production build with an https APP_ORIGIN, as deployed: HSTS is expected.
const HSTS = { hsts: true };

describe('public security headers (production build, real API)', () => {
  it('gives every page a strict CSP whose nonce is on all of its scripts, plus HSTS', async () => {
    for (const path of ['/', '/sign-in', '/schemes', '/legal/terms-of-service', '/legal/privacy-policy']) {
      const res = await site(path);
      assert.equal(res.status, 200, path);
      assertPageSecurity(res, HSTS);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    }
  });

  it('uses a fresh nonce for every request', async () => {
    const nonces = new Set<string>();
    for (let i = 0; i < 5; i++) nonces.add(assertPageSecurity(await site('/sign-in'), HSTS));
    assert.equal(nonces.size, 5);
  });

  it('ignores a nonce or policy sent by the client', async () => {
    const forged = 'Zm9yZ2VkLW5vbmNlLXZhbHVl';
    const res = await site('/sign-in', {
      headers: { 'x-nonce': forged, 'Content-Security-Policy': `script-src * 'nonce-${forged}'` },
    });
    const nonce = assertPageSecurity(res, HSTS);
    assert.notEqual(nonce, forged);
    assert.ok(!String(res.body).includes(forged));
  });

  it('protects redirects and error pages too', async () => {
    const redirect = await site('/account/complete-profile');
    assert.equal(redirect.status, 307);
    assert.match(redirect.headers.get('content-security-policy') ?? '', /'nonce-/);
    assert.ok(redirect.headers.get('strict-transport-security'));

    const missing = await site('/legal/no-such-document');
    assert.equal(missing.status, 404);
    assertPageSecurity(missing, HSTS);
  });

  it('serves the session endpoints with a policy that allows nothing', async () => {
    const res = await site('/session/otp/request', {
      body: { phone: '9876543210' },
      origin: 'https://evil.example',
    });
    assert.equal(res.status, 403);
    assert.equal(
      res.headers.get('content-security-policy'),
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
  });

  it('ships no API address to the browser, and the API allows no browser origin (final CORS)', async () => {
    const page = await site('/sign-in');
    const scripts = pageScripts(String(page.body));
    assert.ok(scripts.length > 0);
    const api = new URL(API_URL);
    for (const path of scripts) {
      const js = (await site(path)).body;
      assert.ok(!String(js).includes(api.host), `${path} contains the API address`);
      assert.ok(!String(js).includes('NEXT_PUBLIC_'), `${path} mentions NEXT_PUBLIC_`);
    }

    const origin = e2eEnv('E2E_PUBLIC_ORIGIN');
    const preflight = await fetch(`${API_URL}/auth/otp/request`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
    const simple = await fetch(`${API_URL}/health/live`, { headers: { Origin: origin } });
    assert.equal(simple.headers.get('access-control-allow-origin'), null);
    assert.match(simple.headers.get('strict-transport-security') ?? '', /max-age=\d+/);
  });
});
