import { type NestExpressApplication } from '@nestjs/platform-express';
import type Redis from 'ioredis';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { REDIS } from '../src/infrastructure/redis/redis.module';
import { type Env } from '../src/config/env.schema';
import { sha256Hex } from '../src/modules/auth/otp-crypto';
import { createTestApp } from './support/create-test-app';
import { auth, CONSENTS, makeSuperAdmin, newPhone, resetOtpLimits, signIn, sms } from './support/identity';

/** JSON of audit rows (their ids are BigInt). */
const json = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

describe('Authentication (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  /** Live overrides: one test switches OTP_EXPOSE_IN_RESPONSE on and back off. */
  const config: Partial<Env> = { OTP_EXPOSE_IN_RESPONSE: false };

  beforeAll(async () => {
    app = await createTestApp(config);
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  const requestOtp = (phone: string, lang = 'gu') =>
    request(server).post('/api/v1/auth/otp/request').set('Accept-Language', lang).send({ phone });
  const verify = (body: object) => request(server).post('/api/v1/auth/otp/verify').send(body);

  describe('OTP request', () => {
    it('sends a 6-digit code by SMS in Gujarati and answers without revealing whether the number exists', async () => {
      const phone = newPhone();
      const res = await requestOtp(phone).expect(202);
      expect(res.body.data).toEqual({ expiresIn: 300, resendAfter: 60 });
      const sent = sms(app).sent.get(phone);
      expect(sent?.code).toMatch(/^\d{6}$/);
      expect(sent?.message).toContain('ગ્રામ પંચાયત ચકાસણી કોડ');
      expect(sent?.message).toContain(sent?.code);
    });

    it('returns the sent code only when OTP_EXPOSE_IN_RESPONSE is on (testing)', async () => {
      config.OTP_EXPOSE_IN_RESPONSE = true;
      try {
        const phone = newPhone();
        const res = await requestOtp(phone).expect(202);
        expect(res.body.data.testCode).toMatch(/^\d{6}$/);
        expect(res.body.data.testCode).toBe(sms(app).lastCode(phone));
        await verify({ phone, code: res.body.data.testCode, consents: CONSENTS }).expect(200);
      } finally {
        config.OTP_EXPOSE_IN_RESPONSE = false;
      }
      const off = await requestOtp(newPhone()).expect(202);
      expect(off.body.data).not.toHaveProperty('testCode');
    });

    it('sends the English text when the app asks for English', async () => {
      const phone = newPhone();
      await requestOtp(phone, 'en').expect(202);
      expect(sms(app).sent.get(phone)?.message).toMatch(/^Your Gram Panchayat verification code is \d{6}\./);
    });

    it('accepts a local Indian number and normalises it', async () => {
      const phone = newPhone();
      await requestOtp(phone.slice(3)).expect(202);
      expect(sms(app).lastCode(phone)).toBeDefined();
    });

    it('rejects an invalid or landline number', async () => {
      const res = await requestOtp('+91 79 2632 1234').expect(400);
      expect(res.body.error.code).toBe('INVALID_PHONE');
    });

    it('enforces the resend cooldown and the hourly quota per number', async () => {
      const started = new Date();
      const phone = newPhone();
      await requestOtp(phone).expect(202);
      const again = await requestOtp(phone).expect(429);
      expect(again.body.error.code).toBe('RATE_LIMITED');
      expect(again.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
      expect(Number(again.headers['retry-after'])).toBeGreaterThan(0);

      const redis = app.get<Redis>(REDIS);
      for (let i = 0; i < 4; i++) {
        await redis.del(...(await redis.keys('otp:cd:*')));
        await requestOtp(phone).expect(202);
      }
      await redis.del(...(await redis.keys('otp:cd:*')));
      await requestOtp(phone).expect(429); // 6th in the hour
      const quota = await prisma.auditLog.findMany({
        where: { action: 'auth.otp-quota-exceeded', createdAt: { gte: started } },
      });
      expect(quota).toHaveLength(1);
      expect(quota[0]).toMatchObject({
        entityType: 'OtpChallenge',
        changes: { quota: 'request-per-number' },
      });
      expect(json(quota[0])).not.toContain(phone.slice(-8));
    });

    it('keeps neither the number nor the code in Redis', async () => {
      const phone = newPhone();
      await requestOtp(phone).expect(202);
      const code = sms(app).lastCode(phone) as string;
      const redis = app.get<Redis>(REDIS);
      const keys = await redis.keys('otp:*');
      expect(keys.join(' ')).not.toContain(phone.slice(1));
      for (const key of keys.filter((k) => k.startsWith('otp:c:'))) {
        const values = Object.values(await redis.hgetall(key));
        expect(values).not.toContain(code);
      }
    });

    it('reports a gateway failure and lets the person retry at once', async () => {
      const phone = newPhone();
      sms(app).failNext = true;
      const res = await requestOtp(phone).expect(503);
      expect(res.body.error.code).toBe('OTP_DELIVERY_FAILED');
      await requestOtp(phone).expect(202);
    });
  });

  describe('OTP verification and registration', () => {
    it('asks a new person for consent without using up the code, then registers them', async () => {
      const phone = newPhone();
      await requestOtp(phone).expect(202);
      const code = sms(app).lastCode(phone);

      const missing = await verify({ phone, code }).expect(400);
      expect(missing.body.error.code).toBe('CONSENT_REQUIRED');
      expect(missing.body.error.details.required).toEqual([
        { purpose: 'TERMS_OF_SERVICE', version: '1.0' },
        { purpose: 'PRIVACY_POLICY', version: '1.0' },
      ]);

      const res = await request(server)
        .post('/api/v1/auth/otp/verify')
        .set('Accept-Language', 'gu')
        .send({ phone, code, consents: CONSENTS })
        .expect(200);
      expect(res.body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: 900, isNewUser: true });
      expect(res.body.data.user).toMatchObject({ phone, preferredLanguageCode: 'gu', fullName: null });
      expect(res.body.data.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const consents = await prisma.consent.findMany({ where: { userId: res.body.data.user.id } });
      expect(consents.map((c) => c.purpose).sort()).toEqual(['PRIVACY_POLICY', 'TERMS_OF_SERVICE']);

      const audit = await prisma.auditLog.findFirst({
        where: { action: 'auth.register', entityId: res.body.data.user.id },
      });
      expect(audit?.changes).toEqual({ phone: `*********${phone.slice(-4)}` });
    });

    it('a code works once', async () => {
      const { phone } = await signIn(app);
      await resetOtpLimits(app);
      await requestOtp(phone).expect(202);
      const code = sms(app).lastCode(phone);
      await verify({ phone, code }).expect(200);
      const again = await verify({ phone, code }).expect(400);
      expect(again.body.error.code).toBe('OTP_EXPIRED');
    });

    it('counts wrong codes and cancels the code after five', async () => {
      const started = new Date();
      const phone = newPhone();
      await requestOtp(phone).expect(202);
      const code = sms(app).lastCode(phone) as string;
      const wrong = code === '000000' ? '111111' : '000000';

      const first = await verify({ phone, code: wrong, consents: CONSENTS }).expect(400);
      expect(first.body.error).toMatchObject({ code: 'OTP_INVALID', details: { remainingAttempts: 4 } });
      for (let i = 0; i < 4; i++) await verify({ phone, code: wrong, consents: CONSENTS }).expect(400);
      const blocked = await verify({ phone, code, consents: CONSENTS }).expect(400);
      expect(blocked.body.error.code).toBe('OTP_EXPIRED');

      // Audited under an HMAC key: 4 failures, then the cancellation; never the number or the code.
      const rows = await prisma.auditLog.findMany({
        where: { entityType: 'OtpChallenge', createdAt: { gte: started } },
        orderBy: { id: 'asc' },
      });
      expect(rows.map((r) => r.action)).toEqual([...Array(4).fill('auth.otp-failed'), 'auth.otp-locked']);
      expect(new Set(rows.map((r) => r.entityId)).size).toBe(1);
      expect(rows[0].changes).toEqual({ attempts: 1, remainingAttempts: 4 });
      const text = json(rows);
      expect(text).not.toContain(phone.slice(-8));
      expect(text).not.toContain(code);
      expect(text).not.toContain(wrong);
    });

    it('validates the request body', async () => {
      const res = await verify({ phone: newPhone(), code: '12ab', extra: true }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(
        (res.body.error.details as { field: string }[]).map((d: { field: string }) => d.field).sort(),
      ).toEqual(['code', 'extra']);
    });

    it('signs in an existing person without asking for consent again', async () => {
      const first = await signIn(app);
      const second = await signIn(app, first.phone);
      expect(second.userId).toBe(first.userId);
    });

    it('refuses a suspended account', async () => {
      const person = await signIn(app);
      await prisma.user.update({ where: { id: person.userId }, data: { status: 'SUSPENDED' } });

      const existing = await request(server).get('/api/v1/citizen/me').set(auth(person)).expect(403);
      expect(existing.body.error.code).toBe('ACCOUNT_SUSPENDED');

      await resetOtpLimits(app);
      await requestOtp(person.phone).expect(202);
      const res = await verify({ phone: person.phone, code: sms(app).lastCode(person.phone) }).expect(403);
      expect(res.body.error.code).toBe('ACCOUNT_SUSPENDED');
    });
  });

  describe('access tokens', () => {
    it('protects every non-public route', async () => {
      const none = await request(server).get('/api/v1/citizen/me').expect(401);
      expect(none.body.error.code).toBe('UNAUTHENTICATED');
      const forged = await request(server)
        .get('/api/v1/citizen/me')
        .set('Authorization', 'Bearer abc.def.ghi')
        .expect(401);
      expect(forged.body.error.code).toBe('SESSION_INVALID');
      await request(server).get('/api/v1/admin/permissions').expect(401);
      await request(server).get('/api/v1/health/live').expect(200);
    });

    it('accepts a valid token', async () => {
      const person = await signIn(app);
      const res = await request(server).get('/api/v1/citizen/me').set(auth(person)).expect(200);
      expect(res.body.data.id).toBe(person.userId);
    });

    it('keeps citizens out of administration', async () => {
      const person = await signIn(app);
      const res = await request(server)
        .get('/api/v1/admin/users')
        .query({ phone: person.phone })
        .set(auth(person))
        .expect(403);
      // A citizen session is refused for administration before any permission is looked at.
      expect(res.body.error.code).toBe('STAFF_SESSION_REQUIRED');
    });
  });

  describe('refresh token rotation', () => {
    const refresh = (refreshToken: string) =>
      request(server).post('/api/v1/auth/refresh').send({ refreshToken });
    type Tokens = { accessToken: string; refreshToken: string };

    it('rotates the refresh token; a copy used after the new one ends the whole sign-in', async () => {
      const started = new Date();
      const person = await signIn(app);
      const next = (await refresh(person.refreshToken).expect(200)).body.data as Tokens;
      expect(next.refreshToken).not.toBe(person.refreshToken);
      await request(server).get('/api/v1/citizen/me').set(auth(next)).expect(200);

      // The rightful holder moves on; then the old token comes back (it was copied).
      const after = (await refresh(next.refreshToken).expect(200)).body.data as Tokens;
      const reused = await refresh(person.refreshToken).expect(401);
      expect(reused.body.error.code).toBe('REFRESH_TOKEN_REUSED');
      await refresh(after.refreshToken).expect(401);
      await request(server).get('/api/v1/citizen/me').set(auth(after)).expect(401);

      const audit = await prisma.auditLog.findFirst({
        where: { action: 'auth.refresh-token-reuse', entityId: person.userId, createdAt: { gte: started } },
      });
      expect(audit).toMatchObject({ actorId: null, entityType: 'User' });
      expect(json(audit)).not.toContain(person.refreshToken);
    });

    it('has no grace period: the same token from another client after rotation ends the sign-in', async () => {
      const person = await signIn(app);
      const next = (await refresh(person.refreshToken).expect(200)).body.data as Tokens;
      const again = await request(server)
        .post('/api/v1/auth/refresh')
        .set('User-Agent', 'copied-elsewhere')
        .send({ refreshToken: person.refreshToken })
        .expect(401);
      expect(again.body.error.code).toBe('REFRESH_TOKEN_REUSED');
      expect(again.body.data).toBeUndefined();
      await refresh(next.refreshToken).expect(401);
      await request(server).get('/api/v1/citizen/me').set(auth(next)).expect(401);
    });

    it('a repeat from the rotating client gets 409 and no tokens, and the sign-in survives', async () => {
      const person = await signIn(app);
      const next = (await refresh(person.refreshToken).expect(200)).body.data as Tokens;
      const again = await refresh(person.refreshToken).expect(409);
      expect(again.body.error.code).toBe('REFRESH_IN_PROGRESS');
      expect(JSON.stringify(again.body)).not.toMatch(/accessToken|refreshToken/);
      await refresh(next.refreshToken).expect(200);
    });

    it('parallel refreshes from the same client: exactly one gets tokens, the rest 409', async () => {
      const person = await signIn(app);
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map(() =>
          request(server)
            .post('/api/v1/auth/refresh')
            .set('User-Agent', 'same-browser')
            .send({ refreshToken: person.refreshToken }),
        ),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409, 409, 409, 409]);
      for (const r of results.filter((x) => x.status === 409)) {
        expect(r.body.error.code).toBe('REFRESH_IN_PROGRESS');
        expect(r.body.data).toBeUndefined();
      }
      const winner = results.find((r) => r.status === 200)!.body.data as Tokens;
      const live = await prisma.session.findMany({ where: { userId: person.userId, revokedAt: null } });
      expect(live).toHaveLength(2); // the rotated session and exactly one successor
      await request(server)
        .post('/api/v1/auth/refresh')
        .set('User-Agent', 'same-browser')
        .send({ refreshToken: winner.refreshToken })
        .expect(200);
    });

    it('a parallel refresh from a different client is treated as theft and nobody keeps a session', async () => {
      const person = await signIn(app);
      const send = (agent: string) =>
        request(server)
          .post('/api/v1/auth/refresh')
          .set('User-Agent', agent)
          .send({ refreshToken: person.refreshToken });
      const results = await Promise.all([send('browser-a'), send('browser-a'), send('copied-elsewhere')]);
      expect(results.some((r) => r.body.error?.code === 'REFRESH_TOKEN_REUSED')).toBe(true);
      expect(await prisma.session.count({ where: { userId: person.userId, revokedAt: null } })).toBe(0);
      // Even the request that rotated first holds only revoked tokens now.
      for (const r of results.filter((x) => x.status === 200)) {
        await refresh((r.body.data as Tokens).refreshToken).expect(401);
        await request(server)
          .get('/api/v1/citizen/me')
          .set(auth(r.body.data as Tokens))
          .expect(401);
      }
    });

    it('once the new token is used, the old one ends the sign-in even from the same client', async () => {
      const person = await signIn(app);
      const next = (await refresh(person.refreshToken).expect(200)).body.data as Tokens;
      await refresh(next.refreshToken).expect(200);
      const reused = await refresh(person.refreshToken).expect(401);
      expect(reused.body.error.code).toBe('REFRESH_TOKEN_REUSED');
    });

    it('never stores a rotation result; the lock holds only a client fingerprint and expires', async () => {
      const person = await signIn(app);
      const next = (await refresh(person.refreshToken).expect(200)).body.data as Tokens;
      const redis = app.get<Redis>(REDIS);
      expect(await redis.keys('auth:refresh:result:*')).toEqual([]);
      const key = `auth:refresh:lock:${sha256Hex(person.refreshToken)}`;
      const held = await redis.get(key);
      expect(held).toMatch(/^[0-9a-f]{64}$/);
      expect(held).not.toContain(next.refreshToken);
      expect(await redis.pttl(key)).toBeLessThanOrEqual(5_000);
    });

    it('rejects an unknown refresh token', async () => {
      const res = await refresh('x'.repeat(43)).expect(401);
      expect(res.body.error.code).toBe('SESSION_INVALID');
    });

    it('stores only a hash of the refresh token', async () => {
      const person = await signIn(app);
      const leaked = await prisma.session.count({ where: { refreshTokenHash: person.refreshToken } });
      expect(leaked).toBe(0);
    });
  });

  describe('legal document versions', () => {
    let bumped: NestExpressApplication;
    beforeAll(async () => {
      bumped = await createTestApp({ TERMS_VERSION: '2.0' });
    });
    afterAll(async () => {
      await bumped.close();
    });

    it('publishes the versions every account must accept', async () => {
      const res = await request(server).get('/api/v1/public/legal/consents').expect(200);
      expect(res.body.data.required).toEqual([
        { purpose: 'TERMS_OF_SERVICE', version: '1.0' },
        { purpose: 'PRIVACY_POLICY', version: '1.0' },
      ]);
    });

    it('asks an existing person to accept a new version at sign-in, keeping the code valid', async () => {
      const person = await signIn(app); // accepted 1.0
      const s = bumped.getHttpServer();
      await resetOtpLimits(bumped);
      await request(s).post('/api/v1/auth/otp/request').send({ phone: person.phone }).expect(202);
      const code = sms(bumped).lastCode(person.phone);

      const owed = await request(s)
        .post('/api/v1/auth/otp/verify')
        .send({ phone: person.phone, code })
        .expect(400);
      expect(owed.body.error.code).toBe('CONSENT_REQUIRED');
      expect(owed.body.error.details.required).toEqual([{ purpose: 'TERMS_OF_SERVICE', version: '2.0' }]);

      // Accepting the old version again is refused, not recorded.
      const stale = await request(s)
        .post('/api/v1/auth/otp/verify')
        .send({ phone: person.phone, code, consents: CONSENTS })
        .expect(400);
      expect(stale.body.error).toMatchObject({
        code: 'CONSENT_VERSION_OUTDATED',
        details: { current: [{ purpose: 'TERMS_OF_SERVICE', version: '2.0' }] },
      });

      await request(s)
        .post('/api/v1/auth/otp/verify')
        .send({
          phone: person.phone,
          code,
          consents: [{ purpose: 'TERMS_OF_SERVICE', version: '2.0', granted: true }],
        })
        .expect(200);
      const ledger = await prisma.consent.findMany({
        where: { userId: person.userId, purpose: 'TERMS_OF_SERVICE' },
        orderBy: { createdAt: 'asc' },
      });
      expect(ledger.map((c) => c.version)).toEqual(['1.0', '2.0']);
    });

    it('asks again after a withdrawal', async () => {
      const person = await signIn(app);
      await request(server)
        .post('/api/v1/citizen/me/consents')
        .set(auth(person))
        .send({ purpose: 'PRIVACY_POLICY', version: '1.0', granted: false })
        .expect(201);
      await resetOtpLimits(app);
      await requestOtp(person.phone).expect(202);
      const owed = await verify({ phone: person.phone, code: sms(app).lastCode(person.phone) }).expect(400);
      expect(owed.body.error.details.required).toEqual([{ purpose: 'PRIVACY_POLICY', version: '1.0' }]);
    });
  });

  describe('officials’ sessions', () => {
    const refresh = (refreshToken: string) =>
      request(server).post('/api/v1/auth/refresh').send({ refreshToken });
    const minutesUntil = (iso: string) => (new Date(iso).getTime() - Date.now()) / 60_000;

    it('citizens keep the 30-day sliding sign-in', async () => {
      const person = await signIn(app);
      const next = (await refresh(person.refreshToken).expect(200)).body.data as { refreshExpiresAt: string };
      expect(minutesUntil(next.refreshExpiresAt)).toBeGreaterThan(29 * 24 * 60);
    });

    it('an official’s sign-in has an idle timeout, applied at the next refresh after appointment', async () => {
      const person = await signIn(app);
      await makeSuperAdmin(app, person.userId);
      const next = (await refresh(person.refreshToken).expect(200)).body.data as {
        refreshExpiresAt: string;
        expiresIn: number;
      };
      expect(minutesUntil(next.refreshExpiresAt)).toBeLessThanOrEqual(30);
      expect(minutesUntil(next.refreshExpiresAt)).toBeGreaterThan(28);
      expect(next.expiresIn).toBeLessThanOrEqual(900);
    });

    it('an official’s sign-in ends at the absolute limit, however active', async () => {
      const person = await signIn(app);
      await makeSuperAdmin(app, person.userId);
      const first = await prisma.session.findFirstOrThrow({ where: { userId: person.userId } });
      // Signed in 13 hours ago (the limit is 12).
      await prisma.session.updateMany({
        where: { familyId: first.familyId },
        data: { createdAt: new Date(Date.now() - 13 * 3_600_000) },
      });
      const res = await refresh(person.refreshToken).expect(401);
      expect(res.body.error.code).toBe('SESSION_INVALID');
      const family = await prisma.session.findMany({ where: { familyId: first.familyId } });
      expect(family.every((row) => row.revokedAt !== null)).toBe(true);
      expect(family.some((row) => row.revokedReason === 'session_max_age')).toBe(true);
    });
  });

  describe('sign-out', () => {
    it('ends this sign-in at once and removes its push devices', async () => {
      const person = await signIn(app);
      await request(server)
        .put('/api/v1/citizen/me/devices')
        .set(auth(person))
        .send({ token: `fcm-${'a'.repeat(40)}-${person.userId}`, platform: 'ANDROID' })
        .expect(200);
      const other = await signIn(app, person.phone);

      await request(server).post('/api/v1/auth/sign-out').set(auth(person)).expect(204);
      await request(server).get('/api/v1/citizen/me').set(auth(person)).expect(401);
      await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: person.refreshToken })
        .expect(401);
      expect(await prisma.deviceToken.count({ where: { userId: person.userId } })).toBe(0);
      // The other sign-in (another phone) is unaffected.
      await request(server).get('/api/v1/citizen/me').set(auth(other)).expect(200);
    });

    it('signs out with the refresh token alone (e.g. after the access token expired)', async () => {
      const started = new Date();
      const person = await signIn(app);
      await request(server)
        .post('/api/v1/auth/revoke')
        .send({ refreshToken: person.refreshToken })
        .expect(204);
      await request(server).get('/api/v1/citizen/me').set(auth(person)).expect(401);
      await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: person.refreshToken })
        .expect(401);
      const audit = await prisma.auditLog.findFirst({
        where: { action: 'auth.sign-out', actorId: person.userId, createdAt: { gte: started } },
      });
      expect(audit?.changes).toEqual({ method: 'refresh-token' });
    });

    it('answers revoke the same way for unknown or already-ended tokens', async () => {
      await request(server)
        .post('/api/v1/auth/revoke')
        .send({ refreshToken: 'y'.repeat(43) })
        .expect(204);
      const person = await signIn(app);
      await request(server)
        .post('/api/v1/auth/revoke')
        .send({ refreshToken: person.refreshToken })
        .expect(204);
      await request(server)
        .post('/api/v1/auth/revoke')
        .send({ refreshToken: person.refreshToken })
        .expect(204);
      const bad = await request(server).post('/api/v1/auth/revoke').send({}).expect(400);
      expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('signs out everywhere', async () => {
      const a = await signIn(app);
      const b = await signIn(app, a.phone);
      await request(server).post('/api/v1/auth/sign-out-everywhere').set(auth(a)).expect(204);
      await request(server).get('/api/v1/citizen/me').set(auth(b)).expect(401);
    });
  });
});
