/** Mirrors server/src/common/i18n/localized-text.ts. */
export const SUPPORTED_LANGUAGES = ['en', 'gu'] as const;
export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: LanguageCode = 'gu';

/** Translatable content as the API stores it: `{ "en": "...", "gu": "..." }`. */
export type LocalizedText = Partial<Record<LanguageCode, string>>;
