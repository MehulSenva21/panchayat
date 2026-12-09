/// <reference types="node" />
import { ErrorCode } from '@gp/types';
import { ApiError } from '@gp/api-client';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRefresher } from './refresher';
import { tokens } from './test-support';

describe('refresher', () => {
  it('keeps an entry only while the call runs', async () => {
    let finish: () => void = () => undefined;
    let started: () => void = () => undefined;
    const callStarted = new Promise<void>((resolve) => (started = resolve));
    const refresh = createRefresher<null>(
      () =>
        new Promise((resolve) => {
          started();
          finish = () => resolve(tokens());
        }),
    );
    const running = refresh('refresh-token-value', null);
    await callStarted;
    assert.equal(refresh.pending(), 1);
    finish();
    assert.equal((await running).kind, 'refreshed');
    await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal(refresh.pending(), 0);
  });

  it('removes the entry when the call fails, and classifies the failure', async () => {
    const refresh = createRefresher<null>(() =>
      Promise.reject(new ApiError(401, { code: ErrorCode.REFRESH_TOKEN_REUSED, message: 'x' })),
    );
    assert.deepEqual(await refresh('t', null), { kind: 'ended', code: ErrorCode.REFRESH_TOKEN_REUSED });
    await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal(refresh.pending(), 0);
  });

  it('passes the first caller context to the single call', async () => {
    const seen: string[] = [];
    const refresh = createRefresher<string>(async (_token, context) => {
      seen.push(context);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return tokens();
    });
    await Promise.all([refresh('same', 'first'), refresh('same', 'second')]);
    assert.deepEqual(seen, ['first']);
  });
});
