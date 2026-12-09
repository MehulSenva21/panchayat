/**
 * A loggable view of an error that cannot carry personal data or credentials.
 *
 * Database errors (Prisma / pg driver) are reduced to their class and code: their messages quote
 * query arguments and rows (phone numbers, names). Other errors keep message and stack with digit
 * runs (phone numbers, OTPs, Aadhaar-like ids), JWTs and long opaque tokens masked. One level of
 * `cause` is included the same way.
 */
export interface SafeError {
  type: string;
  code?: string;
  message?: string;
  stack?: string;
  cause?: SafeError;
}

const DATABASE_ERROR = /^Prisma|DriverAdapterError|DatabaseError/;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const LONG_TOKEN = /[A-Za-z0-9_-]{32,}/g;
const DIGIT_RUN = /(?:\+?\d[\d\s-]{4,}\d)/g;

/** Masks credentials and long numbers in free text. */
export function scrub(text: string): string {
  return text
    .replace(JWT, '[token]')
    .replace(LONG_TOKEN, '[token]')
    .replace(DIGIT_RUN, (run) => (run.replace(/\D/g, '').length >= 6 ? '[number]' : run));
}

export function safeError(error: unknown, depth = 0): SafeError {
  if (!(error instanceof Error)) {
    return { type: typeof error };
  }
  const type = error.constructor?.name || error.name || 'Error';
  const rawCode = (error as { code?: unknown }).code;
  const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : undefined;
  if (DATABASE_ERROR.test(type) || DATABASE_ERROR.test(error.name)) {
    return { type, code };
  }
  const result: SafeError = {
    type,
    code,
    message: scrub(error.message),
    stack: error.stack === undefined ? undefined : scrub(error.stack),
  };
  if (depth === 0 && error.cause !== undefined) result.cause = safeError(error.cause, 1);
  return result;
}
