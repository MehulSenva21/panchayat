import { Prisma } from '../../generated/prisma/client';
import { safeError, scrub } from './safe-error';

describe('safeError', () => {
  it('reduces database errors to class and code (their messages quote query values)', () => {
    const error = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed: phone +919812345678, name "Asha Patel"',
      { code: 'P2002', clientVersion: 'test' },
    );
    const safe = safeError(error);
    expect(safe).toEqual({ type: 'PrismaClientKnownRequestError', code: 'P2002' });
    expect(JSON.stringify(safe)).not.toContain('9812345678');
    expect(JSON.stringify(safe)).not.toContain('Asha');
  });

  it('masks phone numbers, codes and tokens in other errors, message and stack', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXBhcnQ';
    const refresh = 'Qk9HVVNfUkVGUkVTSF9UT0tFTl9GT1JfVEVTVFNfT05MWQ';
    const error = new Error(`gateway refused +91 98123 45678 code 482913 bearer ${jwt} ${refresh}`);
    const safe = safeError(error);
    const text = JSON.stringify(safe);
    for (const secret of ['98123', '45678', '482913', jwt, refresh]) expect(text).not.toContain(secret);
    expect(safe.message).toContain('gateway refused');
    expect(safe.stack).toContain('safe-error.spec.ts');
    expect(safe.type).toBe('Error');
  });

  it('keeps short numbers (line numbers, counts, HTTP status)', () => {
    expect(scrub('failed after 3 tries with 503 at file.ts:25:29')).toBe(
      'failed after 3 tries with 503 at file.ts:25:29',
    );
  });

  it('includes one level of cause, sanitised the same way', () => {
    const error = new Error('could not send', { cause: new Error('number 9876543210 unreachable') });
    expect(safeError(error).cause?.message).toBe('number [number] unreachable');
  });

  it('describes non-errors by type only', () => {
    expect(safeError('secret 9876543210')).toEqual({ type: 'string' });
  });
});
