import { JwtService } from '@nestjs/jwt';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { newRefreshToken } from '../src/modules/auth/otp-crypto';
import { JWT_AUDIENCE, JWT_ISSUER } from '../src/modules/auth/session.service';
import { PermissionService } from '../src/modules/access/permission.service';
import { createTestApp } from './support/create-test-app';
import {
  auth,
  CONSENTS,
  createGeography,
  type Geography,
  makeSuperAdmin,
  newPhone,
  resetOtpLimits,
  signIn,
  type SignedIn,
  sms,
  useStaffSession,
} from './support/identity';

type Tokens = { accessToken: string; refreshToken: string };

/**
 * Sign-in method of a session (citizen authentication Phase 1). Administration endpoints accept only
 * sessions from the official sign-in (authMethod STAFF_OTP); a citizen session is refused even when
 * the same person holds an official role. The method is set by the API alone, copied on refresh and
 * never changed (database triggers).
 */
describe('Session sign-in method and the administration boundary (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  /** Grants the roles below (the database requires an administrator as grantor). */
  let grantor: SignedIn;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    grantor = await signIn(app);
    await makeSuperAdmin(app, grantor.userId);
  });

  afterAll(async () => {
    await app.close();
  });

  const adminGet = (who: { accessToken: string }, path = '/api/v1/admin/permissions') =>
    request(server).get(path).set(auth(who));
  const myAccess = async (who: { accessToken: string }) =>
    (await request(server).get('/api/v1/me/access').set(auth(who)).expect(200)).body.data as {
      roles: { role: string }[];
      session: { authMethod: string | null };
    };
  const methodOf = async (userId: string) =>
    (await prisma.session.findMany({ where: { userId }, select: { authMethod: true } })).map(
      (s) => s.authMethod,
    );
  const refresh = async (refreshToken: string) =>
    (await request(server).post('/api/v1/auth/refresh').send({ refreshToken }).expect(200)).body
      .data as Tokens;
  const appointPanchayatAdmin = async (userId: string) => {
    await prisma.roleAssignment.create({
      data: {
        userId,
        role: 'PANCHAYAT_ADMIN',
        scopeLevel: 'PANCHAYAT',
        scopeKey: `PANCHAYAT:${geo.gpId}`,
        gramPanchayatId: geo.gpId,
        grantedById: grantor.userId,
      },
    });
    await app.get(PermissionService).invalidate();
  };

  describe('citizen-only account', () => {
    it('gets an OTP_SMS session that works for citizen routes and is refused for administration', async () => {
      const citizen = await signIn(app);
      expect(await methodOf(citizen.userId)).toEqual(['OTP_SMS']);
      expect((await myAccess(citizen)).session).toEqual({ authMethod: 'OTP_SMS' });
      await request(server).get('/api/v1/citizen/me').set(auth(citizen)).expect(200);

      for (const path of [
        '/api/v1/admin/permissions', // @RequireStaff
        '/api/v1/admin/scope/panchayats', // @RequireStaff
        `/api/v1/admin/users?phone=${encodeURIComponent(citizen.phone)}`, // users.read
        '/api/v1/admin/geography/states', // geography.manage
      ]) {
        const res = await adminGet(citizen, path);
        expect([path, res.status, res.body.error?.code]).toEqual([path, 403, 'STAFF_SESSION_REQUIRED']);
      }
    });

    it('cannot get an official session at all', async () => {
      const citizen = await signIn(app);
      await resetOtpLimits(app);
      await request(server).post('/api/v1/auth/otp/request').send({ phone: citizen.phone }).expect(202);
      const res = await request(server)
        .post('/api/v1/auth/staff/otp/verify')
        .send({ phone: citizen.phone, code: sms(app).lastCode(citizen.phone) })
        .expect(403);
      expect(res.body.error.code).toBe('NO_ADMIN_ACCESS');
      expect(await methodOf(citizen.userId)).toEqual(['OTP_SMS']);
    });
  });

  describe('official-only account', () => {
    it('signs in through the official sign-in only and administers; refresh keeps STAFF_OTP', async () => {
      // An official whose account was created for the appointment: never used the citizen sign-in.
      const phone = newPhone();
      const user = await prisma.user.create({ data: { phone } });
      await prisma.consent.createMany({
        data: CONSENTS.map((c) => ({
          userId: user.id,
          purpose: c.purpose as never,
          version: c.version,
          granted: true,
        })),
      });
      await appointPanchayatAdmin(user.id);
      const official: SignedIn = { userId: user.id, phone, accessToken: '', refreshToken: '' };
      await useStaffSession(app, official);

      expect(await methodOf(user.id)).toEqual(['STAFF_OTP']);
      expect((await myAccess(official)).session).toEqual({ authMethod: 'STAFF_OTP' });
      await adminGet(official).expect(200);
      await adminGet(official, '/api/v1/admin/scope/panchayats').expect(200);

      const next = await refresh(official.refreshToken);
      await adminGet(next).expect(200);
      expect(await methodOf(user.id)).toEqual(['STAFF_OTP', 'STAFF_OTP']);
      // The same session also works for the official's own citizen pages.
      await request(server).get('/api/v1/citizen/me').set(auth(next)).expect(200);
    });
  });

  describe('dual-role account (citizen who becomes an official)', () => {
    it('the citizen session stays a citizen session, through refresh too; the official sign-in works', async () => {
      const person = await signIn(app);
      const citizenTokens: Tokens = { ...person };
      await appointPanchayatAdmin(person.userId);
      expect((await myAccess(citizenTokens)).roles.map((r) => r.role)).toContain('PANCHAYAT_ADMIN');

      // Holding the role is not enough: this session came from the citizen sign-in.
      expect((await adminGet(citizenTokens)).body.error.code).toBe('STAFF_SESSION_REQUIRED');
      const refreshed = await refresh(citizenTokens.refreshToken);
      expect((await adminGet(refreshed)).body.error.code).toBe('STAFF_SESSION_REQUIRED');
      expect((await myAccess(refreshed)).session).toEqual({ authMethod: 'OTP_SMS' });

      const official = await useStaffSession(app, { ...person });
      await adminGet(official).expect(200);
      // Both sessions coexist; each keeps its own method.
      expect((await adminGet(refreshed)).status).toBe(403);
      expect((await methodOf(person.userId)).sort()).toEqual(['OTP_SMS', 'OTP_SMS', 'STAFF_OTP']);
    });

    it('a Super Admin is refused administration with a citizen session', async () => {
      const person = await signIn(app);
      await makeSuperAdmin(app, person.userId);
      const res = await adminGet(person, '/api/v1/admin/role-permissions').expect(403);
      expect(res.body.error.code).toBe('STAFF_SESSION_REQUIRED');
      await adminGet(await useStaffSession(app, person), '/api/v1/admin/role-permissions').expect(200);
    });
  });

  describe('sessions from before the method was recorded (authMethod NULL)', () => {
    it('are treated as citizen sessions, and a refresh keeps them that way', async () => {
      const person = await signIn(app);
      await makeSuperAdmin(app, person.userId);
      const { token, hash } = newRefreshToken();
      const legacy = await prisma.session.create({
        data: {
          userId: person.userId,
          familyId: randomUUID(),
          refreshTokenHash: hash,
          expiresAt: new Date(Date.now() + 60 * 60_000),
        },
      });
      expect(legacy.authMethod).toBeNull();
      const accessToken = await app.get(JwtService).signAsync(
        { sid: legacy.id },
        {
          subject: person.userId,
          secret: app.get(AppConfigService).get('JWT_ACCESS_SECRET'),
          algorithm: 'HS256',
          expiresIn: 300,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        },
      );
      expect((await myAccess({ accessToken })).session).toEqual({ authMethod: null });
      expect((await adminGet({ accessToken })).body.error.code).toBe('STAFF_SESSION_REQUIRED');

      const next = await refresh(token);
      expect((await adminGet(next)).body.error.code).toBe('STAFF_SESSION_REQUIRED');
      const family = await prisma.session.findMany({ where: { familyId: legacy.familyId } });
      expect(family.map((s) => s.authMethod)).toEqual([null, null]);
    });
  });

  describe('set by the API alone, never changed', () => {
    it('refuses a sign-in method sent by the client', async () => {
      const phone = newPhone();
      await resetOtpLimits(app);
      await request(server).post('/api/v1/auth/otp/request').send({ phone }).expect(202);
      const code = sms(app).lastCode(phone);
      for (const path of ['/api/v1/auth/otp/verify', '/api/v1/auth/staff/otp/verify']) {
        const res = await request(server)
          .post(path)
          .send({ phone, code, consents: CONSENTS, authMethod: 'STAFF_OTP' })
          .expect(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
      expect(await prisma.user.count({ where: { phone } })).toBe(0);
    });

    it('the database refuses changing a session’s method, and a family with mixed methods', async () => {
      const person = await signIn(app);
      const [session] = await prisma.session.findMany({ where: { userId: person.userId } });
      await expect(
        prisma.session.update({ where: { id: session.id }, data: { authMethod: 'STAFF_OTP' } }),
      ).rejects.toThrow(/sign-in method of a session cannot be changed/);
      await expect(
        prisma.$executeRaw`UPDATE sessions SET "authMethod" = NULL WHERE id = ${session.id}::uuid`,
      ).rejects.toThrow(/cannot be changed/);
      await expect(
        prisma.session.create({
          data: {
            userId: person.userId,
            familyId: session.familyId,
            refreshTokenHash: newRefreshToken().hash,
            authMethod: 'STAFF_OTP',
            expiresAt: new Date(Date.now() + 60_000),
          },
        }),
      ).rejects.toThrow(/must keep the sign-in method of its family/);
      // Other columns still change as before (revocation, rotation).
      await prisma.session.update({ where: { id: session.id }, data: { lastUsedAt: new Date() } });
      expect(await methodOf(person.userId)).toEqual(['OTP_SMS']);
    });
  });
});
