/**
 * Translatable content stored as jsonb: { "en": "...", "gu": "..." }.
 * Add a language here (and to the Prisma `Language` enum) to support a new state.
 */
export const SUPPORTED_LANGUAGES = ['en', 'gu'] as const;
export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: LanguageCode = 'gu';

export type LocalizedText = Partial<Record<LanguageCode, string>>;

export function isLanguageCode(value: unknown): value is LanguageCode {
  return typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

/**
 * Picks the language for a request: explicit `?lang=` wins, then the first supported
 * language in `Accept-Language` (honouring q-values), then the platform default.
 */
export function negotiateLanguage(queryLang: unknown, acceptLanguage: string | undefined): LanguageCode {
  if (typeof queryLang === 'string') {
    const normalized = queryLang.toLowerCase();
    if (isLanguageCode(normalized)) return normalized;
  }
  if (acceptLanguage) {
    const ranked = acceptLanguage
      .split(',')
      .map((part, index) => {
        const [tag, ...params] = part.trim().split(';');
        const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
        const quality = q ? Number(q.slice(2)) : 1;
        return {
          primary: tag.toLowerCase().split('-')[0],
          quality: Number.isNaN(quality) ? 0 : quality,
          index,
        };
      })
      .filter((entry) => entry.quality > 0)
      .sort((a, b) => b.quality - a.quality || a.index - b.index);
    const match = ranked.find((entry) => isLanguageCode(entry.primary));
    if (match) return match.primary as LanguageCode;
  }
  return DEFAULT_LANGUAGE;
}

/**
 * Resolves a LocalizedText value for the requested language, falling back to the
 * other supported languages so a missing translation never yields an empty field.
 */
export function resolveLocalized(value: unknown, lang: LanguageCode): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value !== 'object') return null;
  const text = value as Record<string, unknown>;
  const order = [lang, ...SUPPORTED_LANGUAGES.filter((l) => l !== lang)];
  for (const code of order) {
    const candidate = text[code];
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
  }
  return null;
}
