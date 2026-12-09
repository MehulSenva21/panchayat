/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isSafeReturnTo, safeReturnTo } from './return-to';

describe('safeReturnTo', () => {
  it('keeps same-site paths with query and hash', () => {
    assert.equal(safeReturnTo('/account'), '/account');
    assert.equal(safeReturnTo('/finance?year=2026-27#totals'), '/finance?year=2026-27#totals');
    assert.equal(safeReturnTo('/gu/યોજના'), '/gu/%E0%AA%AF%E0%AB%8B%E0%AA%9C%E0%AA%A8%E0%AA%BE');
  });

  it('rejects other origins, however they are written', () => {
    const attacks = [
      'https://evil.example',
      'http://evil.example/account',
      '//evil.example',
      '///evil.example',
      '/\\evil.example',
      '\\\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      ' /account',
      'javascript:alert(1)',
      'data:text/html,hi',
      'account',
      '',
    ];
    for (const value of attacks) assert.equal(safeReturnTo(value), '/', JSON.stringify(value));
  });

  it('rejects non-strings and overlong values', () => {
    for (const value of [undefined, null, 42, ['/a'], { path: '/a' }]) assert.equal(safeReturnTo(value), '/');
    assert.equal(safeReturnTo(`/${'a'.repeat(2048)}`), '/');
  });

  it('uses the given fallback', () => {
    assert.equal(safeReturnTo('//evil.example', '/dashboard'), '/dashboard');
  });

  it('normalises dot segments, which can never leave the site', () => {
    assert.equal(safeReturnTo('/a/../../b'), '/b');
    assert.equal(isSafeReturnTo('/a/../b'), false);
    assert.equal(isSafeReturnTo('/b'), true);
    assert.equal(isSafeReturnTo('//evil.example'), false);
  });
});
