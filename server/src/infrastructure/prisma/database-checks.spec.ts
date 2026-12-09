import { GUJARATI_PROBE, unicodeSupportProblems } from './database-checks';

describe('unicodeSupportProblems', () => {
  const healthy = { encoding: 'UTF8', echoed: GUJARATI_PROBE, trigramSimilarity: 1 };

  it('accepts a UTF-8 database with working Gujarati search', () => {
    expect(unicodeSupportProblems(healthy)).toEqual([]);
  });

  it('accepts a database where pg_trgm is not installed yet', () => {
    expect(unicodeSupportProblems({ ...healthy, trigramSimilarity: null })).toEqual([]);
  });

  it('rejects a non-UTF-8 encoding', () => {
    expect(unicodeSupportProblems({ ...healthy, encoding: 'SQL_ASCII' })).toEqual([
      'database encoding is SQL_ASCII, expected UTF8',
    ]);
  });

  it('rejects altered Gujarati text', () => {
    expect(unicodeSupportProblems({ ...healthy, echoed: '????? ??????' })).toHaveLength(1);
  });

  it('rejects a locale under which Gujarati trigram search returns nothing', () => {
    const [problem] = unicodeSupportProblems({ ...healthy, trigramSimilarity: 0 });
    expect(problem).toMatch(/C\.UTF-8/);
  });
});
