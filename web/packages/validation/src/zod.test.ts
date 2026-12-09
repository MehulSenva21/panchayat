/// <reference types="node" />
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { z } from 'zod';
import './index';

describe('zod configuration', () => {
  it('runs in jitless mode once the package is loaded (no eval under the strict CSP)', () => {
    assert.equal(z.config().jitless, true);
  });

  it('is the only file importing zod directly, so no schema bypasses the setting', () => {
    const dir = new URL('.', import.meta.url);
    const direct = readdirSync(dir)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && file !== 'zod.ts')
      .filter((file) => /from 'zod(\/[^']*)?'/.test(readFileSync(new URL(file, dir), 'utf8')));
    assert.deepEqual(direct, []);
  });
});
