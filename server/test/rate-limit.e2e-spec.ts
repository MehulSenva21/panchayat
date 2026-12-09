import { type NestExpressApplication } from '@nestjs/platform-express';
import type Redis from 'ioredis';
import request from 'supertest';
import { THROTTLE_KEY_PREFIX } from '../src/infrastructure/rate-limit/redis-throttler.storage';
import { REDIS } from '../src/infrastructure/redis/redis.module';
import { createTestApp } from './support/create-test-app';
import { auth, newPhone, signIn } from './support/identity';

/**
 * Rate limiting is off in the other suites (all their requests come from one IP); this app turns
 * it on, with a low default so the general limit can be reached quickly.
 */
describe('Rate limiting (e2e)', () => {
  let app: NestExpressApplication;
  let redis: Redis;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;

  beforeAll(async () => {
    app = await createTestApp({ RATE_LIMIT_ENABLED: true, RATE_LIMIT_DEFAULT_PER_MINUTE: 5 });
    redis = app.get<Redis>(REDIS);
    server = app.getHttpServer();
  });

  beforeEach(async () => {
    const keys = await redis.keys(`${THROTTLE_KEY_PREFIX}*`);
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await app.close();
  });

  it('limits refresh attempts per client and says when to retry', async () => {
    for (let i = 0; i < 30; i++) {
      const res = await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: 'z'.repeat(43) });
      expect(res.status).toBe(401);
      expect(res.headers['x-ratelimit-limit']).toBe('30');
    }
    const limited = await request(server)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: 'z'.repeat(43) })
      .expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('limits OTP requests per client IP across different numbers', async () => {
    for (let i = 0; i < 10; i++) {
      await request(server).post('/api/v1/auth/otp/request').send({ phone: newPhone() }).expect(202);
    }
    const limited = await request(server)
      .post('/api/v1/auth/otp/request')
      .send({ phone: newPhone() })
      .expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });

  it('counts signed-in callers per account, not per IP', async () => {
    const [a, b] = [await signIn(app), await signIn(app)];
    for (let i = 0; i < 5; i++) await request(server).get('/api/v1/me/access').set(auth(a)).expect(200);
    await request(server).get('/api/v1/me/access').set(auth(a)).expect(429);
    // Same IP, another account: its own budget.
    await request(server).get('/api/v1/me/access').set(auth(b)).expect(200);
  });

  it('allows only a few account-deletion attempts per hour', async () => {
    const person = await signIn(app);
    const attempt = () =>
      request(server)
        .delete('/api/v1/citizen/me')
        .set(auth(person))
        .send({ confirmPhone: '+919000000000', code: '123456' });
    for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(400);
    const limited = await attempt().expect(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(3000);
  });

  it('does not limit health probes', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await request(server).get('/api/v1/health/live').expect(200);
      expect(res.headers['x-ratelimit-limit']).toBeUndefined();
    }
  });

  it('keeps no IP addresses or account ids in Redis', async () => {
    const person = await signIn(app);
    await request(server).get('/api/v1/me/access').set(auth(person)).expect(200);
    const keys = await redis.keys(`${THROTTLE_KEY_PREFIX}*`);
    expect(keys.length).toBeGreaterThan(0);
    const text = keys.join(' ');
    expect(text).not.toContain(person.userId);
    expect(text).not.toContain('127.0.0.1');
  });
});
