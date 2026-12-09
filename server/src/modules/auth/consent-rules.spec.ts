import { outstandingConsents, type RequiredConsent } from './consent-rules';

describe('outstandingConsents', () => {
  const required: RequiredConsent[] = [
    { purpose: 'TERMS_OF_SERVICE', version: '2.0' },
    { purpose: 'PRIVACY_POLICY', version: '1.0' },
  ];
  const terms = (version: string, granted = true) => ({
    purpose: 'TERMS_OF_SERVICE' as const,
    version,
    granted,
  });
  const privacy = (version: string, granted = true) => ({
    purpose: 'PRIVACY_POLICY' as const,
    version,
    granted,
  });

  it('asks a new person for everything', () => {
    expect(outstandingConsents(required, [])).toEqual(required);
  });

  it('asks again when a document has a new version', () => {
    expect(outstandingConsents(required, [terms('1.0'), privacy('1.0')])).toEqual([required[0]]);
  });

  it('asks again after a withdrawal', () => {
    expect(outstandingConsents(required, [terms('2.0'), privacy('1.0', false)])).toEqual([required[1]]);
  });

  it('counts acceptances offered with the request, at the current version only', () => {
    expect(outstandingConsents(required, [terms('1.0'), privacy('1.0')], [terms('2.0')])).toEqual([]);
    expect(outstandingConsents(required, [], [terms('1.0'), privacy('1.0')])).toEqual([required[0]]);
    expect(outstandingConsents(required, [], [terms('2.0', false), privacy('1.0')])).toEqual([required[0]]);
  });
});
