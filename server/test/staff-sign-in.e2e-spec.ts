import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { PermissionService } from '../src/modules/access/permission.service';
import { createTestApp } from './support/create-test-app';
import {
  auth,
  makeSuperAdmin,
  useStaffSession,
  newPhone,
  resetOtpLimits,
  signIn,
  type SignedIn,
  sms,
} from './support/identity';

/**
 * Administration sign-in (POST /auth/staff/otp/verify): existing officials only, never registers,
 * and administration stays closed until the current legal documents are accepted by the official.
 */
describe('Staff sign-in and the admin consent gate (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let official: SignedIn;
  let citizen: SignedIn;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    [official, citizen] = await Promise.all([signIn(app), signIn(app)]);
    await makeSuperAdmin(app, official.userId);
  });

  afterAll(async () => {
    await app.close();
  });

  async function codeFor(target: NestExpressApplication, phone: string): Promise<string> {
    await resetOtpLimits(target);
    await request(target.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    return sms(target).lastCode(phone) as string;
  }

  const staffVerify = (target: NestExpressApplication, body: object) =>
    request(target.getHttpServer()).post('/api/v1/auth/staff/otp/verify').send(body);

  it('signs an official in, with nothing owed, and administration works', async () => {
    const started = new Date();
    const res = await staffVerify(app, {
      phone: official.phone,
      code: await codeFor(app, official.phone),
    }).expect(200);
    expect(res.body.data).toMatchObject({
      tokenType: 'Bearer',
      user: { id: official.userId, phone: official.phone },
      consentsRequired: [],
    });
    expect(res.body.data).not.toHaveProperty('isNewUser');
    await request(server).get('/api/v1/admin/permissions').set(auth(res.body.data)).expect(200);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'auth.staff-sign-in', entityId: official.userId, createdAt: { gte: started } },
    });
    expect(audit).toMatchObject({ actorId: official.userId });
  });

  it('refuses a citizen with NO_ADMIN_ACCESS and starts no session', async () => {
    const before = await prisma.session.count({ where: { userId: citizen.userId } });
    const res = await staffVerify(app, {
      phone: citizen.phone,
      code: await codeFor(app, citizen.phone),
    }).expect(403);
    expect(res.body.error.code).toBe('NO_ADMIN_ACCESS');
    expect(res.body.data).toBeUndefined();
    expect(await prisma.session.count({ where: { userId: citizen.userId } })).toBe(before);
  });

  it('refuses an unknown number the same way and never creates an account', async () => {
    const phone = newPhone();
    const code = await codeFor(app, phone);
    const res = await staffVerify(app, { phone, code }).expect(403);
    expect(res.body.error).toMatchObject({
      code: 'NO_ADMIN_ACCESS',
      message: 'This number has no administrative access',
    });
    expect(await prisma.user.count({ where: { phone } })).toBe(0);
    const refused = await prisma.auditLog.findFirst({
      where: { action: 'auth.staff-sign-in-refused', entityId: null },
      orderBy: { id: 'desc' },
    });
    expect(JSON.stringify(refused?.changes)).not.toContain(phone.slice(-8));

    // The code is used up: it cannot then register the number through the citizen sign-in.
    const reuse = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code, consents: [] })
      .expect(400);
    expect(reuse.body.error.code).toMatch(/^OTP_/);
    expect(await prisma.user.count({ where: { phone } })).toBe(0);
  });

  it('refuses a suspended official', async () => {
    const suspended = await signIn(app);
    await makeSuperAdmin(app, suspended.userId);
    await prisma.user.update({ where: { id: suspended.userId }, data: { status: 'SUSPENDED' } });
    const res = await staffVerify(app, {
      phone: suspended.phone,
      code: await codeFor(app, suspended.phone),
    }).expect(403);
    expect(res.body.error.code).toBe('NO_ADMIN_ACCESS');
  });

  it('checks the code first, and accepts no consents (it never registers)', async () => {
    await codeFor(app, official.phone);
    const wrong = await staffVerify(app, { phone: official.phone, code: '000000' }).expect(400);
    expect(wrong.body.error.code).toBe('OTP_INVALID');
    const withConsents = await staffVerify(app, {
      phone: official.phone,
      code: '123456',
      consents: [{ purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true }],
    }).expect(400);
    expect(withConsents.body.error.code).toBe('VALIDATION_FAILED');
  });

  describe('after the terms change', () => {
    let bumped: NestExpressApplication;

    beforeAll(async () => {
      bumped = await createTestApp({ TERMS_VERSION: '2.0' });
      await bumped.get(PermissionService).invalidate();
    });

    afterAll(async () => {
      await bumped.close();
    });

    it('the official signs in, is told what is owed, accepts it as themselves, then administers', async () => {
      const signedIn = await staffVerify(bumped, {
        phone: official.phone,
        code: await codeFor(bumped, official.phone),
      }).expect(200);
      const data = signedIn.body.data as { accessToken: string; consentsRequired: unknown };
      expect(data.consentsRequired).toEqual([{ purpose: 'TERMS_OF_SERVICE', version: '2.0' }]);

      const http = bumped.getHttpServer();
      const blocked = await request(http).get('/api/v1/admin/permissions').set(auth(data)).expect(403);
      expect(blocked.body.error).toMatchObject({
        code: 'CONSENT_REQUIRED',
        details: { required: [{ purpose: 'TERMS_OF_SERVICE', version: '2.0' }] },
      });
      // Their own access summary stays readable (the admin website needs it to show the step).
      await request(http).get('/api/v1/me/access').set(auth(data)).expect(200);

      await request(http)
        .post('/api/v1/citizen/me/consents')
        .set(auth(data))
        .send({ purpose: 'TERMS_OF_SERVICE', version: '2.0', granted: true })
        .expect((r) => expect(r.status).toBeLessThan(300));
      const recorded = await prisma.consent.findFirst({
        where: { purpose: 'TERMS_OF_SERVICE', version: '2.0' },
        orderBy: { createdAt: 'desc' },
      });
      expect(recorded?.userId).toBe(official.userId);

      await request(http).get('/api/v1/admin/permissions').set(auth(data)).expect(200);
    });

    it('an official signed in before the change is held at the gate too', async () => {
      const other = await signIn(app);
      await makeSuperAdmin(app, other.userId);
      // Signed in through the official sign-in while the old terms were current.
      await useStaffSession(app, other);
      await bumped.get(PermissionService).invalidate();
      const res = await request(bumped.getHttpServer())
        .get('/api/v1/admin/permissions')
        .set(auth(other))
        .expect(403);
      expect(res.body.error.code).toBe('CONSENT_REQUIRED');
    });
  });
});
