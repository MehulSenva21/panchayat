import { Logger } from '@nestjs/common';
import { Fast2SmsError, Fast2SmsSender, indianMobileNumber, type Fast2SmsConfig } from './fast2sms-sender';
import { dltTemplateText, otpMessage, type OtpSms } from './sms-sender';

const API_KEY = 'f2s_test_key_0123456789abcdefghij';
const CONFIG: Fast2SmsConfig = {
  apiKey: API_KEY,
  senderId: 'GRMPNC',
  templates: {
    'sign-in': { en: '100001', gu: '100002' },
    'account-deletion': { en: '100003' },
  },
  baseUrl: 'https://f2s.test',
  timeoutMs: 5000,
};
const CODE = '482913';

function sms(overrides: Partial<OtpSms> = {}): OtpSms {
  return {
    phone: '+919876543210',
    code: CODE,
    message: otpMessage(CODE, 5, 'en'),
    purpose: 'sign-in',
    language: 'en',
    ttlMinutes: 5,
    ...overrides,
  };
}

function reply(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

function gateway(answer: () => Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(init.body as string) as Record<string, unknown> });
    return answer();
  };
  return { calls, sender: new Fast2SmsSender(CONFIG, fetchImpl) };
}

const ACCEPTED = { return: true, request_id: 'req_abc123', message: ['SMS sent successfully.'] };

describe('Fast2SmsSender', () => {
  let logs: unknown[][];

  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logs.push(args);
      });
    }
  });
  afterEach(() => jest.restoreAllMocks());

  /** Nothing secret in any log line: not the code, the key, the full number or the message text. */
  function expectCleanLogs(): string {
    const text = JSON.stringify(logs);
    expect(text).not.toContain(CODE);
    expect(text).not.toContain(API_KEY);
    expect(text).not.toContain('9876543210');
    expect(text).not.toContain('verification code');
    return text;
  }

  it('sends the code through the DLT route with the registered template, sender and 10-digit number', async () => {
    const { calls, sender } = gateway(() => Promise.resolve(reply(200, ACCEPTED)));
    await sender.sendOtp(sms());

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe('https://f2s.test/dev/bulkV2');
    expect(call.init.method).toBe('POST');
    expect(call.init.headers).toMatchObject({ authorization: API_KEY, 'content-type': 'application/json' });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(call.body).toEqual({
      route: 'dlt',
      sender_id: 'GRMPNC',
      message: 100001,
      variables_values: `${CODE}|5`,
      numbers: '9876543210',
    });
  });

  it('logs the accepted send with Fast2SMS request id and status, and nothing secret', async () => {
    const { sender } = gateway(() => Promise.resolve(reply(200, ACCEPTED)));
    await sender.sendOtp(sms());
    const text = expectCleanLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0][0]).toMatchObject({
      provider: 'fast2sms',
      status: 'submitted',
      requestId: 'req_abc123',
      to: '*********3210',
      purpose: 'sign-in',
      template: '100001',
    });
    expect(text).toContain('OTP SMS accepted by Fast2SMS');
  });

  it('picks the template by purpose and language, falling back to English when Gujarati is not registered', async () => {
    const { calls, sender } = gateway(() => Promise.resolve(reply(200, ACCEPTED)));
    await sender.sendOtp(sms({ language: 'gu' }));
    await sender.sendOtp(sms({ purpose: 'account-deletion', language: 'en' }));
    await sender.sendOtp(sms({ purpose: 'account-deletion', language: 'gu' }));
    await sender.sendOtp(sms({ language: 'fr' }));
    expect(calls.map((c) => c.body.message)).toEqual([100002, 100003, 100003, 100001]);
  });

  it.each([
    [
      'insufficient balance',
      400,
      { return: false, status_code: 416, message: "You don't have sufficient wallet balance" },
      416,
    ],
    [
      'invalid key',
      401,
      { return: false, status_code: 412, message: 'Invalid Authentication, Check Authorization Key' },
      412,
    ],
    ['invalid template', 400, { return: false, status_code: 424, message: 'Invalid Message ID' }, 424],
    ['spam protection', 400, { return: false, status_code: 995, message: 'Spamming detected' }, 995],
    [
      'success status but return false',
      200,
      { return: false, status_code: 425, message: 'Invalid Template' },
      425,
    ],
  ])('throws and logs the gateway code when Fast2SMS refuses (%s)', async (_name, status, body, code) => {
    const { sender } = gateway(() => Promise.resolve(reply(status, body)));
    const error = await sender.sendOtp(sms()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Fast2SmsError);
    expect(error).toMatchObject({ failure: 'rejected', httpStatus: status, providerCode: code });
    expect((error as Error).message).not.toContain(CODE);
    expect((error as Error).message).not.toContain(API_KEY);
    expectCleanLogs();
    expect(logs[0][0]).toMatchObject({ failure: 'rejected', httpStatus: status, providerCode: code });
    expect(logs[0][0]).toHaveProperty('providerMessage', body.message);
  });

  it('treats an unreadable or unexpected answer as a refusal', async () => {
    for (const answer of [
      reply(502, '<html>Bad gateway</html>'),
      reply(200, '{"return":"yes"}'),
      reply(200, 'null'),
    ]) {
      const { sender } = gateway(() => Promise.resolve(answer));
      await expect(sender.sendOtp(sms())).rejects.toMatchObject({ failure: 'rejected' });
    }
    expectCleanLogs();
  });

  it('reports a timeout and an unreachable gateway as such', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    });
    const { sender: slow } = gateway(() => Promise.reject(timeout));
    await expect(slow.sendOtp(sms())).rejects.toMatchObject({ failure: 'timeout' });
    const { sender: down } = gateway(() => Promise.reject(new TypeError('fetch failed')));
    await expect(down.sendOtp(sms())).rejects.toMatchObject({ failure: 'unreachable' });
    expectCleanLogs();
    expect(logs.map((l) => (l[0] as { failure: string }).failure)).toEqual(['timeout', 'unreachable']);
  });

  it('aborts a request that takes longer than the configured timeout', async () => {
    const sender = new Fast2SmsSender(
      { ...CONFIG, timeoutMs: 50 },
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    );
    await expect(sender.sendOtp(sms())).rejects.toMatchObject({ failure: 'timeout' });
  });

  it('refuses non-Indian numbers without calling the gateway', async () => {
    const { calls, sender } = gateway(() => Promise.resolve(reply(200, ACCEPTED)));
    await expect(sender.sendOtp(sms({ phone: '+447700900123' }))).rejects.toMatchObject({
      failure: 'invalid-number',
    });
    expect(calls).toHaveLength(0);
    expect(indianMobileNumber('+919876543210')).toBe('9876543210');
    expect(indianMobileNumber('+915876543210')).toBeNull();
    expect(indianMobileNumber('9876543210')).toBeNull();
  });
});

describe('DLT template texts', () => {
  it.each([
    ['sign-in', 'en'],
    ['sign-in', 'gu'],
    ['account-deletion', 'en'],
    ['account-deletion', 'gu'],
  ] as const)('%s (%s) has two variables, the code before the minutes', (purpose, language) => {
    expect(dltTemplateText(purpose, language).match(/\{#var#\}/g)).toHaveLength(2);
    const sent = otpMessage('CODE', 'MINUTES', language, purpose);
    expect(sent.indexOf('CODE')).toBeLessThan(sent.indexOf('MINUTES'));
  });
});
