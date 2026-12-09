import { NotFoundException } from '@nestjs/common';
import { type AppConfigService } from '../../config/app-config.service';
import { deliveryReports, Fast2SmsDeliveryController } from './fast2sms-delivery.controller';

describe('Fast2SMS delivery reports', () => {
  const standard = {
    request_id: 'Sabcdef12345678',
    route: 'dlt',
    sender_id: 'GRMPNC',
    delivery_attempt: 1,
    mobile: '9876543210',
    status: 'Delivered',
    status_description: 'Delivered successfully',
    failure_reason: '',
    message: 'Your Gram Panchayat verification code is 482913.',
    variables_values: '482913|5',
    sms_language: 'english',
  };

  it('keeps only the fields worth logging, with the number masked and no message or code', () => {
    const reports = deliveryReports(standard);
    expect(reports).toEqual([
      {
        provider: 'fast2sms',
        requestId: 'Sabcdef12345678',
        status: 'delivered',
        description: 'Delivered successfully',
        failureReason: undefined,
        attempt: 1,
        to: '******3210',
      },
    ]);
    const text = JSON.stringify(reports);
    expect(text).not.toContain('482913');
    expect(text).not.toContain('9876543210');
  });

  it('reads a list of reports and failure reasons', () => {
    const reports = deliveryReports([
      standard,
      { ...standard, request_id: 'S2', status: 'failed', failure_reason: 'DND number 9876543210' },
    ]);
    expect(reports?.[1]).toMatchObject({ status: 'failed', failureReason: 'DND number [digits]' });
  });

  it('rejects anything that is not a report', () => {
    for (const payload of [null, 'text', 42, [], [null], { status: 'delivered' }, { request_id: 'x' }]) {
      expect(deliveryReports(payload)).toBeNull();
    }
  });
});

describe('Fast2SMS delivery-report endpoint', () => {
  const TOKEN = 'a'.repeat(64);
  const report = { request_id: 'req_1', status: 'delivered' };
  const controller = (token: string | undefined) =>
    new Fast2SmsDeliveryController({ get: () => token } as unknown as AppConfigService);

  it('does not exist while no webhook token is configured, whatever token is sent', () => {
    expect(() => controller(undefined).receive(TOKEN, report)).toThrow(NotFoundException);
    expect(() => controller(undefined).receive(undefined, report)).toThrow(NotFoundException);
  });

  it('accepts only the configured token', () => {
    expect(() => controller(TOKEN).receive(`${TOKEN}x`, report)).toThrow(NotFoundException);
    expect(() => controller(TOKEN).receive(['x'], report)).toThrow(NotFoundException);
    expect(controller(TOKEN).receive(TOKEN, report)).toBeUndefined();
  });
});
