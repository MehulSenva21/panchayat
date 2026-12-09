import { negotiateLanguage, resolveLocalized } from './localized-text';

describe('negotiateLanguage', () => {
  it('prefers an explicit ?lang= value', () => {
    expect(negotiateLanguage('EN', 'gu')).toBe('en');
  });

  it('ignores an unsupported ?lang= and falls back to Accept-Language', () => {
    expect(negotiateLanguage('fr', 'en-IN,en;q=0.9')).toBe('en');
  });

  it('honours Accept-Language q-values', () => {
    expect(negotiateLanguage(undefined, 'en;q=0.5, gu-IN;q=0.9')).toBe('gu');
    expect(negotiateLanguage(undefined, 'hi, en;q=0.8')).toBe('en');
  });

  it('skips languages with q=0', () => {
    expect(negotiateLanguage(undefined, 'en;q=0')).toBe('gu');
  });

  it('defaults to Gujarati', () => {
    expect(negotiateLanguage(undefined, undefined)).toBe('gu');
    expect(negotiateLanguage(undefined, 'fr, de')).toBe('gu');
  });
});

describe('resolveLocalized', () => {
  const text = { en: 'Water tank repair', gu: 'પાણીની ટાંકીનું સમારકામ' };

  it('returns the requested language', () => {
    expect(resolveLocalized(text, 'gu')).toBe(text.gu);
    expect(resolveLocalized(text, 'en')).toBe(text.en);
  });

  it('falls back to another language when a translation is missing or blank', () => {
    expect(resolveLocalized({ en: 'Only English' }, 'gu')).toBe('Only English');
    expect(resolveLocalized({ en: 'Only English', gu: '  ' }, 'gu')).toBe('Only English');
  });

  it('handles null, plain strings and junk', () => {
    expect(resolveLocalized(null, 'en')).toBeNull();
    expect(resolveLocalized('plain', 'en')).toBe('plain');
    expect(resolveLocalized(42, 'en')).toBeNull();
    expect(resolveLocalized({}, 'en')).toBeNull();
  });
});
