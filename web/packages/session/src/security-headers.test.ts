/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  contentSecurityPolicy,
  createNonce,
  NON_DOCUMENT_CSP,
  pageSecurity,
  STRICT_TRANSPORT_SECURITY,
} from './security-headers';

const directives = (csp: string) =>
  new Map(
    csp.split('; ').map((d) => {
      const [name, ...values] = d.split(' ');
      return [name, values.join(' ')] as const;
    }),
  );

describe('security headers', () => {
  it('creates unpredictable nonces of 128 bits', () => {
    const nonces = new Set(Array.from({ length: 200 }, createNonce));
    assert.equal(nonces.size, 200);
    for (const nonce of nonces) {
      assert.match(nonce, /^[A-Za-z0-9+/]{22}==$/);
      assert.equal(Buffer.from(nonce, 'base64').length, 16);
    }
  });

  it('builds a strict production policy: nonce scripts and styles only, no eval or inline', () => {
    const csp = directives(
      contentSecurityPolicy('AAAAAAAAAAAAAAAAAAAAAA==', { development: false, https: true }),
    );
    assert.equal(csp.get('default-src'), "'self'");
    assert.equal(csp.get('script-src'), "'self' 'nonce-AAAAAAAAAAAAAAAAAAAAAA==' 'strict-dynamic'");
    assert.equal(csp.get('style-src'), "'self' 'nonce-AAAAAAAAAAAAAAAAAAAAAA=='");
    assert.equal(csp.get('connect-src'), "'self'");
    assert.equal(csp.get('object-src'), "'none'");
    assert.equal(csp.get('base-uri'), "'none'");
    assert.equal(csp.get('form-action'), "'self'");
    assert.equal(csp.get('frame-ancestors'), "'none'");
    assert.ok(csp.has('upgrade-insecure-requests'));
    const all = [...csp.values()].join(' ');
    assert.doesNotMatch(all, /unsafe-inline|unsafe-eval|\*|https?:/);
  });

  it('allows eval and inline styles only in development, and upgrades requests only on https', () => {
    const dev = directives(
      contentSecurityPolicy('AAAAAAAAAAAAAAAAAAAAAA==', { development: true, https: false }),
    );
    assert.match(dev.get('script-src') ?? '', /'unsafe-eval'$/);
    assert.equal(dev.get('style-src'), "'self' 'unsafe-inline'");
    assert.ok(!dev.has('upgrade-insecure-requests'));
  });

  it('refuses a nonce that could break out of the header', () => {
    for (const bad of ["abc'; script-src *", 'short', 'AAAAAAAAAAAAAAAAAAAA AA==']) {
      assert.throws(() => contentSecurityPolicy(bad, { development: false, https: true }));
    }
  });

  it('gives each page a fresh nonce, the same in the request and response policy', () => {
    const a = pageSecurity({ development: false, https: true });
    const b = pageSecurity({ development: false, https: true });
    assert.notEqual(a.nonce, b.nonce);
    const request = new Map(a.request);
    const response = new Map(a.response);
    assert.equal(request.get('x-nonce'), a.nonce);
    assert.equal(request.get('Content-Security-Policy'), response.get('Content-Security-Policy'));
    assert.ok(response.get('Content-Security-Policy')?.includes(`'nonce-${a.nonce}'`));
  });

  it('sends HSTS only for https outside development', () => {
    const hsts = (development: boolean, https: boolean) =>
      new Map(pageSecurity({ development, https }).response).get('Strict-Transport-Security');
    assert.equal(hsts(false, true), STRICT_TRANSPORT_SECURITY);
    assert.equal(hsts(false, false), undefined);
    assert.equal(hsts(true, true), undefined);
    assert.match(STRICT_TRANSPORT_SECURITY, /^max-age=63072000; includeSubDomains$/);
  });

  it('locks down non-document responses completely', () => {
    assert.equal(directives(NON_DOCUMENT_CSP).get('default-src'), "'none'");
    assert.equal(directives(NON_DOCUMENT_CSP).get('frame-ancestors'), "'none'");
  });
});
