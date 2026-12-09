// The full metadata set is needed to tell mobile numbers from landlines (OTP goes by SMS).
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/**
 * Normalises a mobile number to E.164. Numbers without a country code are read as Indian
 * (e.g. "98765 43210" -> "+919876543210"). Returns null unless it is a valid number that can
 * receive SMS (mobile, or "fixed line or mobile" where the plan does not tell them apart).
 */
export function normalizePhone(input: string): string | null {
  const parsed = parsePhoneNumberFromString(input.trim(), 'IN');
  if (!parsed || !parsed.isValid()) return null;
  const type = parsed.getType();
  if (type !== undefined && type !== 'MOBILE' && type !== 'FIXED_LINE_OR_MOBILE') return null;
  return parsed.number;
}

/** Shows only the last four digits (for logs and audit records). */
export function maskPhone(phone: string): string {
  return phone.length <= 4 ? '****' : `${'*'.repeat(phone.length - 4)}${phone.slice(-4)}`;
}
