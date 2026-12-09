/** Injection token for the configured SMS driver. */
export const SMS_SENDER = Symbol('SMS_SENDER');

export type OtpSmsPurpose = 'sign-in' | 'account-deletion';

/** One OTP SMS. `message` is the full text; gateways with registered templates use the other fields. */
export interface OtpSms {
  /** E.164, e.g. +919876543210. */
  phone: string;
  code: string;
  message: string;
  purpose: OtpSmsPurpose;
  /** Content language of the request ("gu" or "en"); anything else is sent in English. */
  language: string;
  ttlMinutes: number;
}

export interface SmsSender {
  /** Sends an OTP message. Throws when the gateway refuses or is unreachable. */
  sendOtp(sms: OtpSms): Promise<void>;
}

/**
 * OTP SMS text per language and purpose (TRAI DLT gateways need these exact texts registered as
 * templates: `dltTemplateText` gives them with {#var#} placeholders). Every text names the code
 * first and the minutes second, the order gateways fill the variables in. The account-deletion text says what the code does, so a person tricked into sharing
 * it can see that it deletes their account.
 */
export function otpMessage(
  code: string,
  ttlMinutes: number | string,
  language: string,
  purpose: OtpSmsPurpose = 'sign-in',
): string {
  if (purpose === 'account-deletion') {
    if (language === 'gu') {
      return `તમારું ગ્રામ પંચાયત ખાતું કાયમ માટે કાઢી નાખવાનો કોડ ${code} છે. તે ${ttlMinutes} મિનિટમાં સમાપ્ત થશે. જો તમે આ વિનંતી ન કરી હોય તો આ કોડ કોઈને જણાવશો નહીં.`;
    }
    return `Your code to permanently delete your Gram Panchayat account is ${code}. It expires in ${ttlMinutes} minutes. If you did not ask for this, do not share it with anyone.`;
  }
  if (language === 'gu') {
    return `તમારો ગ્રામ પંચાયત ચકાસણી કોડ ${code} છે. તે ${ttlMinutes} મિનિટમાં સમાપ્ત થશે. આ કોડ કોઈને જણાવશો નહીં.`;
  }
  return `Your Gram Panchayat verification code is ${code}. It expires in ${ttlMinutes} minutes. Do not share it with anyone.`;
}

/** The text to register with the DLT operator for one purpose and language: code, then minutes. */
export function dltTemplateText(purpose: OtpSmsPurpose, language: 'en' | 'gu'): string {
  return otpMessage('{#var#}', '{#var#}', language, purpose);
}
