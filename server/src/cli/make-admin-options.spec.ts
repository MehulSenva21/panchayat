import { bootstrapRefusal, isConfirmed, parseIdentifier, parseMakeAdminArgs } from './make-admin-options';

const local = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/gram_panchayat',
  REDIS_URL: 'redis://127.0.0.1:6379',
};

describe('dev:make-admin arguments', () => {
  it('takes exactly one mobile number or username', () => {
    expect(parseMakeAdminArgs(['9724921022'])).toEqual({ kind: 'run', identifier: '9724921022' });
    expect(parseMakeAdminArgs(['mehul'])).toEqual({ kind: 'run', identifier: 'mehul' });
    expect(parseMakeAdminArgs(['mehul', '9724921022'])).toMatchObject({ kind: 'error' });
    expect(parseMakeAdminArgs([])).toMatchObject({ kind: 'error' });
    expect(parseMakeAdminArgs(['9724921022', '9724921023'])).toMatchObject({ kind: 'error' });
  });

  it('shows help', () => {
    expect(parseMakeAdminArgs(['--help'])).toEqual({ kind: 'help' });
    expect(parseMakeAdminArgs(['-h'])).toEqual({ kind: 'help' });
  });

  it('refuses role and scope options: the command only assigns a national SUPER_ADMIN', () => {
    for (const flag of ['--role', '--panchayat=abc', '--scope', '--state']) {
      const result = parseMakeAdminArgs(['9724921022', flag]);
      expect(result).toMatchObject({ kind: 'error' });
      expect(result.kind === 'error' && result.message).toMatch(/SUPER_ADMIN/);
    }
    expect(parseMakeAdminArgs(['--force', '9724921022'])).toEqual({
      kind: 'error',
      message: 'Unknown option --force',
    });
  });
});

describe('dev:make-admin identifiers', () => {
  it('reads a mobile number as E.164, in any usual form', () => {
    for (const raw of ['9724921022', '+91 97249 21022', '097249-21022', ' 919724921022 ']) {
      expect({ raw, id: parseIdentifier(raw) }).toEqual({
        raw,
        id: { kind: 'phone', phone: '+919724921022' },
      });
    }
  });

  it('reads a username in its stored, normalized form', () => {
    expect(parseIdentifier('mehul')).toEqual({ kind: 'username', username: 'mehul' });
    expect(parseIdentifier('  Mehul.P_1 ')).toEqual({ kind: 'username', username: 'mehul.p_1' });
    expect(parseIdentifier('ＭＥＨＵＬ')).toEqual({ kind: 'username', username: 'mehul' }); // full-width, NFKC
  });

  it('refuses anything that is neither', () => {
    for (const raw of [
      '',
      '12345',
      '12ab',
      'abc',
      'me..hul',
      'me__hul',
      'mehul.',
      'meh ul',
      'મેહુલ',
      '-mehul',
    ]) {
      expect({ raw, id: parseIdentifier(raw) }).toEqual({ raw, id: { kind: 'invalid' } });
    }
  });

  it('confirms only on an explicit "yes"', () => {
    expect(isConfirmed('yes')).toBe(true);
    expect(isConfirmed(' YES ')).toBe(true);
    for (const answer of ['', 'y', 'no', 'yes please', null, undefined])
      expect(isConfirmed(answer)).toBe(false);
  });
});

describe('dev:make-admin local-development guard', () => {
  it('allows development and test with PostgreSQL and Redis on this computer', () => {
    expect(bootstrapRefusal(local)).toBeNull();
    expect(bootstrapRefusal({ ...local, NODE_ENV: undefined })).toBeNull();
    expect(bootstrapRefusal({ ...local, NODE_ENV: 'test' })).toBeNull();
    expect(
      bootstrapRefusal({
        ...local,
        DATABASE_URL: 'postgresql://u:p@localhost/db',
        REDIS_URL: 'redis://[::1]:6379',
      }),
    ).toBeNull();
  });

  it('refuses production whatever the URLs', () => {
    expect(bootstrapRefusal({ ...local, NODE_ENV: 'production' })).toMatch(/production/);
    expect(bootstrapRefusal({ ...local, NODE_ENV: 'staging' })).toMatch(/staging/);
  });

  it('refuses a database or Redis that is not on this computer, or a missing / malformed URL', () => {
    expect(bootstrapRefusal({ ...local, DATABASE_URL: 'postgresql://u:p@db.example.org:5432/x' })).toMatch(
      /DATABASE_URL/,
    );
    expect(bootstrapRefusal({ ...local, DATABASE_URL: 'postgresql://u:p@10.0.0.5:5432/x' })).toMatch(
      /DATABASE_URL/,
    );
    expect(bootstrapRefusal({ ...local, DATABASE_URL: 'postgresql://u:p@127.0.0.1.example.org/x' })).toMatch(
      /DATABASE_URL/,
    );
    expect(bootstrapRefusal({ ...local, DATABASE_URL: undefined })).toMatch(/DATABASE_URL/);
    expect(bootstrapRefusal({ ...local, DATABASE_URL: 'not a url' })).toMatch(/DATABASE_URL/);
    expect(bootstrapRefusal({ ...local, REDIS_URL: 'rediss://cache.example.org:6380' })).toMatch(/REDIS_URL/);
  });
});
