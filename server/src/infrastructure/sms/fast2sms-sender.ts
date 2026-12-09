import { Logger } from '@nestjs/common';
import { maskPhone } from '../../modules/auth/phone';
import { type OtpSms, type OtpSmsPurpose, type SmsSender } from './sms-sender';

/**
 * Fast2SMS, DLT route (`POST /dev/bulkV2`, `route: "dlt"`): the code goes into a DLT-registered
 * template as a variable. This server still creates, hashes, expires and limits every code; the
 * gateway only delivers it.
 *
 * Never logged: the code, the message text, the variables, the full number or the API key. Logged:
 * Fast2SMS's request id (to match delivery reports), outcome, gateway status code and message,
 * purpose, language, template id and the number's last four digits.
 *
 * No automatic retry: a retried send can deliver two codes (Fast2SMS also refuses repeated sends to
 * one number as spam). A failure reaches the user as "could not be sent, try again", and the
 * request's code is cancelled.
 */

export interface Fast2SmsTemplates {
  'sign-in': { en: string; gu?: string };
  'account-deletion': { en: string; gu?: string };
}

export interface Fast2SmsConfig {
  apiKey: string;
  senderId: string;
  templates: Fast2SmsTemplates;
  /** https://www.fast2sms.com (a local mock in tests). */
  baseUrl: string;
  timeoutMs: number;
}

export type Fast2SmsFailure = 'invalid-number' | 'timeout' | 'unreachable' | 'rejected';

/** A send that did not reach Fast2SMS or that it refused. Its message never contains the code. */
export class Fast2SmsError extends Error {
  constructor(
    readonly failure: Fast2SmsFailure,
    message: string,
    readonly httpStatus?: number,
    readonly providerCode?: number,
  ) {
    super(message);
    this.name = 'Fast2SmsError';
  }
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** +91XXXXXXXXXX -> XXXXXXXXXX. Fast2SMS delivers only to Indian mobile numbers. */
export function indianMobileNumber(phone: string): string | null {
  const match = /^\+91([6-9]\d{9})$/.exec(phone);
  return match ? match[1] : null;
}

/** Gateway text is fixed wording, but long digit runs are masked anyway before it is logged. */
function gatewayMessage(value: unknown): string | undefined {
  const text = Array.isArray(value) ? value.filter((v) => typeof v === 'string').join('; ') : value;
  if (typeof text !== 'string' || text === '') return undefined;
  return text.replace(/\d{5,}/g, '[digits]').slice(0, 200);
}

export class Fast2SmsSender implements SmsSender {
  private readonly logger = new Logger('Sms');

  constructor(
    private readonly config: Fast2SmsConfig,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {}

  async sendOtp(sms: OtpSms): Promise<void> {
    const to = maskPhone(sms.phone);
    const language = sms.language === 'gu' ? 'gu' : 'en';
    const template = this.template(sms.purpose, language);
    const context = { provider: 'fast2sms', to, purpose: sms.purpose, language, template };

    const number = indianMobileNumber(sms.phone);
    if (number === null) {
      this.logger.error(
        { ...context, failure: 'invalid-number' },
        'OTP SMS not sent: not an Indian mobile number',
      );
      throw new Fast2SmsError('invalid-number', 'Fast2SMS delivers only to Indian mobile numbers');
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}/dev/bulkV2`, {
        method: 'POST',
        headers: {
          authorization: this.config.apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          route: 'dlt',
          sender_id: this.config.senderId,
          // The message ID from Fast2SMS's DLT Manager (an integer in Fast2SMS's API schema).
          message: Number(template),
          // The templates name the code first and the minutes second (see dltTemplateText).
          variables_values: `${sms.code}|${sms.ttlMinutes}`,
          numbers: number,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      // Read the name directly: the abort reason is a DOMException, which is not always an
      // instanceof this realm's Error.
      const name =
        typeof (error as { name?: unknown })?.name === 'string'
          ? (error as { name: string }).name
          : 'unknown';
      const timedOut = name === 'TimeoutError' || name === 'AbortError';
      const failure: Fast2SmsFailure = timedOut ? 'timeout' : 'unreachable';
      this.logger.error(
        { ...context, failure, cause: name },
        timedOut
          ? 'OTP SMS not sent: Fast2SMS did not answer in time'
          : 'OTP SMS not sent: Fast2SMS unreachable',
      );
      throw new Fast2SmsError(failure, timedOut ? 'Fast2SMS timed out' : 'Fast2SMS unreachable');
    }

    const body = await this.readJson(response);
    if (response.ok && body?.return === true) {
      this.logger.log(
        {
          ...context,
          status: 'submitted',
          requestId: typeof body.request_id === 'string' ? body.request_id : undefined,
        },
        'OTP SMS accepted by Fast2SMS',
      );
      return;
    }

    const providerCode = typeof body?.status_code === 'number' ? body.status_code : undefined;
    const providerMessage = gatewayMessage(body?.message);
    this.logger.error(
      { ...context, failure: 'rejected', httpStatus: response.status, providerCode, providerMessage },
      'OTP SMS refused by Fast2SMS',
    );
    throw new Fast2SmsError(
      'rejected',
      `Fast2SMS refused the message (HTTP ${response.status}${providerCode ? `, code ${providerCode}` : ''})`,
      response.status,
      providerCode,
    );
  }

  /** Gujarati falls back to the English template of the same purpose until one is registered. */
  private template(purpose: OtpSmsPurpose, language: 'en' | 'gu'): string {
    const ids = this.config.templates[purpose];
    return (language === 'gu' ? ids.gu : undefined) ?? ids.en;
  }

  private async readJson(response: Response): Promise<Record<string, unknown> | null> {
    try {
      const parsed: unknown = await response.json();
      return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
}
