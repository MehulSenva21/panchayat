import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { Fast2SmsDeliveryController } from './fast2sms-delivery.controller';
import { Fast2SmsSender } from './fast2sms-sender';
import { type OtpSms, SMS_SENDER, type SmsSender } from './sms-sender';

/** Development driver: writes the message (including the code) to the log. Refused in production. */
@Injectable()
export class ConsoleSmsSender implements SmsSender {
  private readonly logger = new Logger('Sms');

  sendOtp({ phone, message }: OtpSms): Promise<void> {
    this.logger.warn(`[console SMS driver] to ...${phone.slice(-4)}: ${message}`);
    return Promise.resolve();
  }
}

/** Test driver: keeps the last message per number so automated tests can read the code. */
@Injectable()
export class MemorySmsSender implements SmsSender {
  readonly sent = new Map<string, { message: string; code: string }>();
  failNext = false;

  sendOtp({ phone, message, code }: OtpSms): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('Simulated gateway failure'));
    }
    this.sent.set(phone, { message, code });
    return Promise.resolve();
  }

  lastCode(phone: string): string | undefined {
    return this.sent.get(phone)?.code;
  }
}

/** The configured driver. Settings were validated at boot (src/config/env.schema.ts). */
export function createSmsSender(config: AppConfigService): SmsSender {
  switch (config.get('SMS_DRIVER')) {
    case 'memory':
      return new MemorySmsSender();
    case 'fast2sms':
      return new Fast2SmsSender({
        apiKey: config.get('FAST2SMS_API_KEY') as string,
        senderId: config.get('FAST2SMS_SENDER_ID') as string,
        templates: {
          'sign-in': {
            en: config.get('FAST2SMS_TEMPLATE_SIGN_IN_EN') as string,
            gu: config.get('FAST2SMS_TEMPLATE_SIGN_IN_GU'),
          },
          'account-deletion': {
            en: config.get('FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN') as string,
            gu: config.get('FAST2SMS_TEMPLATE_ACCOUNT_DELETION_GU'),
          },
        },
        baseUrl: config.get('FAST2SMS_BASE_URL').replace(/\/+$/, ''),
        timeoutMs: config.get('FAST2SMS_TIMEOUT_MS'),
      });
    default:
      return new ConsoleSmsSender();
  }
}

@Global()
@Module({
  controllers: [Fast2SmsDeliveryController],
  providers: [
    {
      provide: SMS_SENDER,
      inject: [AppConfigService],
      useFactory: createSmsSender,
    },
  ],
  exports: [SMS_SENDER],
})
export class SmsModule {}
