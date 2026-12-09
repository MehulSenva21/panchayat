import { type LanguageCode, SUPPORTED_LANGUAGES } from '@gp/types';

/**
 * The visitor's language choice, kept in a first-party cookie so the server can read it once
 * translated content exists. It holds only "en" or "gu": nothing personal.
 */
export const LANGUAGE_COOKIE = 'gp_lang';

/** The interface is written in English until translations are added. */
export const INTERFACE_LANGUAGE: LanguageCode = 'en';

const CHANGE_EVENT = 'gp:language-change';

function isLanguageCode(value: string | undefined): value is LanguageCode {
  return value !== undefined && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

export function readLanguagePreference(): LanguageCode {
  const value = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${LANGUAGE_COOKIE}=`))
    ?.split('=')[1];
  return isLanguageCode(value) ? value : INTERFACE_LANGUAGE;
}

export function writeLanguagePreference(language: LanguageCode): void {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${LANGUAGE_COOKIE}=${language}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function subscribeToLanguagePreference(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}
