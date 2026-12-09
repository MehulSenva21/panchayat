import { createHash, timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Post,
  Query,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AppException } from '../../common/errors/app.exception';
import { Public } from '../../common/decorators/public.decorator';
import { AppConfigService } from '../../config/app-config.service';
import { maskPhone } from '../../modules/auth/phone';

/** The log fields of one delivery report: never the full number or any message text. */
export interface DeliveryReportLog {
  provider: 'fast2sms';
  requestId: string;
  status: string;
  description?: string;
  failureReason?: string;
  attempt?: number;
  to?: string;
}

const text = (value: unknown, max = 120): string | undefined =>
  typeof value === 'string' && value.trim() !== ''
    ? value
        .trim()
        .replace(/\d{5,}/g, '[digits]')
        .slice(0, max)
    : undefined;

/**
 * Reads Fast2SMS's standard webhook payload (one report, or a list). Returns null when a report
 * lacks a request id or status. Only these fields are kept; everything else is dropped unread.
 */
export function deliveryReports(payload: unknown): DeliveryReportLog[] | null {
  const items = Array.isArray(payload) ? payload : [payload];
  if (items.length === 0 || items.length > 1000) return null;
  const reports: DeliveryReportLog[] = [];
  for (const item of items) {
    if (item === null || typeof item !== 'object') return null;
    const report = item as Record<string, unknown>;
    const requestId = typeof report.request_id === 'string' ? report.request_id.slice(0, 64) : undefined;
    const status = typeof report.status === 'string' ? report.status.slice(0, 32).toLowerCase() : undefined;
    if (!requestId || !status) return null;
    const mobile =
      typeof report.mobile === 'string' || typeof report.mobile === 'number' ? String(report.mobile) : '';
    reports.push({
      provider: 'fast2sms',
      requestId,
      status,
      description: text(report.status_description),
      failureReason: text(report.failure_reason),
      attempt: typeof report.delivery_attempt === 'number' ? report.delivery_attempt : undefined,
      to: mobile ? maskPhone(mobile) : undefined,
    });
  }
  return reports;
}

function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Delivery reports from Fast2SMS (configure at Fast2SMS: POST, application/json, standard payload,
 * URL https://<api>/api/v1/sms/fast2sms/delivery-reports?token=<FAST2SMS_WEBHOOK_TOKEN>). Logged
 * only; the token is the only authentication Fast2SMS's webhook offers. Logged URLs drop query
 * strings, so the token stays out of this server's logs.
 */
@ApiExcludeController()
@Public()
@SkipThrottle() // gated by the token; throttling would drop reports from Fast2SMS's few addresses
@Controller({ path: 'sms/fast2sms/delivery-reports', version: '1' })
export class Fast2SmsDeliveryController {
  private readonly logger = new Logger('SmsDelivery');

  constructor(private readonly config: AppConfigService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  receive(@Query('token') token: unknown, @Body() payload: unknown): void {
    const expected = this.config.get('FAST2SMS_WEBHOOK_TOKEN');
    // Off, or a wrong token: the endpoint does not exist as far as the caller can tell.
    if (!expected || typeof token !== 'string' || !sameSecret(token, expected)) {
      throw new NotFoundException();
    }
    const reports = deliveryReports(payload);
    if (reports === null) {
      this.logger.warn({ provider: 'fast2sms' }, 'Unreadable Fast2SMS delivery report');
      throw AppException.badRequest('Not a Fast2SMS delivery report');
    }
    for (const report of reports) {
      if (report.status === 'delivered') this.logger.log(report, 'SMS delivered');
      else this.logger.warn(report, 'SMS not delivered');
    }
  }
}
