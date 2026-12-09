import { randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './support/create-test-app';
import { CONSENTS, newPhone, resetOtpLimits } from './support/identity';

/**
 * The whole OTP flow with SMS_DRIVER=fast2sms against a local mock of Fast2SMS's API (responses
 * modelled on docs.fast2sms.com). Proves the driver's wiring and that expiry, attempts, cooldown,
 * single use and delivery-failure handling are unchanged. It does not prove the real gateway.
 */
type Mode = 'accept' | 'refuse' | 'slow';

interface GatewayCall {
  path: string;
  headers: IncomingHttpHeaders;
  body: { route: string; sender_id: string; message: number; variables_values: string; numbers: string };
}

const API_KEY = `f2s_${randomBytes(16).toString('hex')}`;
const WEBHOOK_TOKEN = randomBytes(32).toString('hex');

describe('Fast2SMS driver (e2e, mock gateway)', () => {
  let gateway: Server;
  let app: NestExpressApplication;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let mode: Mode = 'accept';
  const calls: GatewayCall[] = [];
  const timers = new Set<NodeJS.Timeout>();

  beforeAll(async () => {
    gateway = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      req.on('end', () => {
        calls.push({
          path: req.url ?? '',
          headers: req.headers,
          body: JSON.parse(raw) as GatewayCall['body'],
        });
        const send = (status: number, body: unknown) => {
          // One connection per request, so no idle keep-alive socket outlives the suite.
          res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
          res.end(JSON.stringify(body));
        };
        if (mode === 'refuse')
          send(400, { return: false, status_code: 416, message: "You don't have sufficient wallet balance" });
        else if (mode === 'slow') {
          const timer = setTimeout(() => {
            timers.delete(timer);
            send(200, { return: true, request_id: 'late' });
          }, 2500);
          timers.add(timer);
        } else
          send(200, { return: true, request_id: `req_${calls.length}`, message: ['SMS sent successfully.'] });
      });
    });
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    const { port } = gateway.address() as AddressInfo;

    app = await createTestApp({
      SMS_DRIVER: 'fast2sms',
      FAST2SMS_API_KEY: API_KEY,
      FAST2SMS_SENDER_ID: 'GRMPNC',
      FAST2SMS_TEMPLATE_SIGN_IN_EN: '100001',
      FAST2SMS_TEMPLATE_SIGN_IN_GU: '100002',
      FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN: '100003',
      FAST2SMS_BASE_URL: `http://127.0.0.1:${port}`,
      FAST2SMS_TIMEOUT_MS: 1000,
      FAST2SMS_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
    });
    server = app.getHttpServer();
  });

  afterAll(async () => {
    for (const timer of timers) clearTimeout(timer);
    await app.close();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
  });

  beforeEach(async () => {
    mode = 'accept';
    calls.length = 0;
    await resetOtpLimits(app);
  });

  /** The code the mock gateway received for this number (first DLT variable). */
  function codeSentTo(phone: string): string {
    const call = calls.filter((c) => c.body.numbers === phone.slice(3)).at(-1);
    if (!call) throw new Error('no SMS sent to this number');
    return call.body.variables_values.split('|')[0];
  }

  it('signs a citizen in with a code delivered through the DLT route', async () => {
    const phone = newPhone();
    await request(server)
      .post('/api/v1/auth/otp/request')
      .set('Accept-Language', 'en')
      .send({ phone })
      .expect(202);

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.path).toBe('/dev/bulkV2');
    expect(call.headers.authorization).toBe(API_KEY);
    expect(call.body).toMatchObject({
      route: 'dlt',
      sender_id: 'GRMPNC',
      message: 100001,
      numbers: phone.slice(3),
    });
    expect(call.body.variables_values).toMatch(/^\d{6}\|5$/);

    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: codeSentTo(phone), consents: CONSENTS })
      .expect(200);
    expect(res.body.data).toHaveProperty('accessToken');
    // Single use: the same code cannot sign in again.
    const again = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: codeSentTo(phone), consents: CONSENTS })
      .expect(400);
    expect(again.body.error.code).toBe('OTP_EXPIRED');
  });

  it('uses the Gujarati template for Gujarati requests', async () => {
    const phone = newPhone();
    await request(server)
      .post('/api/v1/auth/otp/request')
      .set('Accept-Language', 'gu')
      .send({ phone })
      .expect(202);
    expect(calls[0].body.message).toBe(100002);
  });

  it('keeps the resend cooldown and attempt limits: no SMS inside the cooldown, wrong codes counted', async () => {
    const phone = newPhone();
    await request(server).post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const resend = await request(server).post('/api/v1/auth/otp/request').send({ phone }).expect(429);
    expect(resend.body.error.code).toBe('RATE_LIMITED');
    expect(calls).toHaveLength(1);

    const code = codeSentTo(phone);
    const wrong = code === '000000' ? '111111' : '000000';
    const failed = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: wrong, consents: CONSENTS })
      .expect(400);
    expect(failed.body.error).toMatchObject({ code: 'OTP_INVALID', details: { remainingAttempts: 4 } });
    await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code, consents: CONSENTS })
      .expect(200);
  });

  it('answers 503 when Fast2SMS refuses, cancels the code and lets the user ask again at once', async () => {
    const phone = newPhone();
    mode = 'refuse';
    const res = await request(server).post('/api/v1/auth/otp/request').send({ phone }).expect(503);
    expect(res.body.error.code).toBe('OTP_DELIVERY_FAILED');
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(API_KEY);
    expect(body).not.toMatch(/wallet|416/);

    const refusedCode = codeSentTo(phone);
    const stale = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: refusedCode, consents: CONSENTS })
      .expect(400);
    expect(stale.body.error.code).toBe('OTP_EXPIRED');

    mode = 'accept';
    await request(server).post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    expect(codeSentTo(phone)).not.toBe(refusedCode);
  });

  it('gives up after FAST2SMS_TIMEOUT_MS when Fast2SMS does not answer', async () => {
    mode = 'slow';
    const started = Date.now();
    const res = await request(server)
      .post('/api/v1/auth/otp/request')
      .send({ phone: newPhone() })
      .expect(503);
    expect(res.body.error.code).toBe('OTP_DELIVERY_FAILED');
    expect(Date.now() - started).toBeLessThan(2400);
  });

  it('sends account-deletion codes with the deletion template', async () => {
    const phone = newPhone();
    await request(server).post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const signedIn = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: codeSentTo(phone), consents: CONSENTS })
      .expect(200);
    const token = (signedIn.body.data as { accessToken: string }).accessToken;
    await resetOtpLimits(app);
    await request(server)
      .post('/api/v1/citizen/me/deletion-code')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept-Language', 'en')
      .expect(202);
    expect(calls.at(-1)?.body.message).toBe(100003);
  });

  describe('delivery-report webhook', () => {
    const path = '/api/v1/sms/fast2sms/delivery-reports';
    const report = {
      request_id: 'req_1',
      status: 'delivered',
      mobile: '9876543210',
      status_description: 'Delivered',
    };

    it('accepts reports only with the configured token, answering 404 otherwise', async () => {
      await request(server).post(path).send(report).expect(404);
      await request(server).post(`${path}?token=wrong`).send(report).expect(404);
      await request(server).post(`${path}?token=${WEBHOOK_TOKEN}`).send(report).expect(204);
      await request(server)
        .post(`${path}?token=${WEBHOOK_TOKEN}`)
        .send([report, { ...report, request_id: 'req_2', status: 'failed', failure_reason: 'DND' }])
        .expect(204);
    });

    it('rejects a payload that is not a delivery report', async () => {
      const res = await request(server)
        .post(`${path}?token=${WEBHOOK_TOKEN}`)
        .send({ hello: 'world' })
        .expect(400);
      expect(res.body.error.code).toBe('BAD_REQUEST');
    });
  });
});
