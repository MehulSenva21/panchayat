import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { type Env } from '../src/config/env.schema';
import { createTestApp } from './support/create-test-app';
import { CONSENTS, newPhone, resetOtpLimits, sms } from './support/identity';

/**
 * The client IP (sessions, audit, OTP quotas, rate limits) comes from Express `req.ip`, which
 * honours X-Forwarded-For only from trusted proxies. In these tests the peer is always loopback.
 */
describe('Trusted proxies and client IP (e2e)', () => {
  const apps: NestExpressApplication[] = [];

  afterAll(async () => {
    await Promise.all(apps.map((a) => a.close()));
  });

  async function appWith(config: Partial<Env> = {}): Promise<NestExpressApplication> {
    const app = await createTestApp(config);
    apps.push(app);
    return app;
  }

  /** Signs a new number in, sending the given X-Forwarded-For; returns the recorded session IP. */
  async function sessionIp(app: NestExpressApplication, forwardedFor: string): Promise<string | null> {
    await resetOtpLimits(app);
    const server = app.getHttpServer();
    const phone = newPhone();
    await request(server)
      .post('/api/v1/auth/otp/request')
      .set('X-Forwarded-For', forwardedFor)
      .send({ phone })
      .expect(202);
    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .set('X-Forwarded-For', forwardedFor)
      .send({ phone, code: sms(app).lastCode(phone), consents: CONSENTS })
      .expect(200);
    const userId = (res.body.data as { user: { id: string } }).user.id;
    const session = await app
      .get(PrismaService)
      .session.findFirstOrThrow({ where: { userId }, select: { ipAddress: true } });
    return session.ipAddress;
  }

  const LOOPBACK = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;

  it('ignores X-Forwarded-For by default (no trusted proxy)', async () => {
    const app = await appWith();
    expect(await sessionIp(app, '203.0.113.9')).toMatch(LOOPBACK);
  });

  it('with trusted proxy ranges, takes the address the proxy saw, not a spoofed left-most entry', async () => {
    const app = await appWith({ TRUST_PROXY: ['127.0.0.1/32', '::1/128', '::ffff:127.0.0.1/128'] });
    // The client sent "X-Forwarded-For: 198.51.100.66"; the proxy appended the real peer.
    expect(await sessionIp(app, '198.51.100.66, 203.0.113.9')).toBe('203.0.113.9');
  });

  it('does not trust a peer outside the configured ranges', async () => {
    const app = await appWith({ TRUST_PROXY: ['10.0.0.0/8'] });
    expect(await sessionIp(app, '203.0.113.9')).toMatch(LOOPBACK);
  });

  it('with a hop count, trusts exactly that many proxies from the right', async () => {
    const app = await appWith({ TRUST_PROXY: 1 });
    expect(await sessionIp(app, '198.51.100.66, 203.0.113.9')).toBe('203.0.113.9');
  });
});
