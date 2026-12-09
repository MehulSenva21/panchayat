import { JwtService } from '@nestjs/jwt';
import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { PermissionService } from '../src/modules/access/permission.service';
import { JWT_AUDIENCE, JWT_ISSUER } from '../src/modules/auth/session.service';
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

/**
 * Administration sign-in and appointment of officials, end to end: staff sign-in (SMS code, no
 * passwords exist), refusals, expired and revoked tokens, refresh rotation, sign-out, scope limits,
 * and POST /admin/officials.
 */
describe('Admin authentication and appointments (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let superAdmin: SignedIn;
  let gpAdmin: SignedIn;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    superAdmin = await signIn(app);
    await makeSuperAdmin(app, superAdmin.userId);
    gpAdmin = await signIn(app);
    await prisma.roleAssignment.create({
      data: {
        userId: gpAdmin.userId,
        role: 'PANCHAYAT_ADMIN',
        scopeLevel: 'PANCHAYAT',
        scopeKey: `PANCHAYAT:${geo.gpId}`,
        gramPanchayatId: geo.gpId,
        grantedById: superAdmin.userId,
      },
    });
    await app.get(PermissionService).invalidate();
    // Administration accepts only sessions from the official sign-in.
    for (const official of [superAdmin, gpAdmin]) await useStaffSession(app, official);
  });

  afterAll(async () => {
    await app.close();
  });

  async function requestCode(phone: string): Promise<string> {
    await resetOtpLimits(app);
    await request(server).post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    return sms(app).lastCode(phone)!;
  }
  const staffVerify = (phone: string, code: string) =>
    request(server).post('/api/v1/auth/staff/otp/verify').send({ phone, code });
  async function staffSignIn(phone: string) {
    const res = await staffVerify(phone, await requestCode(phone));
    return res;
  }
  const appoint = (who: { accessToken: string }, body: object) =>
    request(server).post('/api/v1/admin/officials').set(auth(who)).send(body);
  const auditOf = (action: string) =>
    prisma.auditLog.findMany({ where: { action }, orderBy: { id: 'desc' }, take: 5 });

  describe('sign-in', () => {
    it('1. signs an official in with the code and gives a working session', async () => {
      const res = await staffSignIn(gpAdmin.phone);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ tokenType: 'Bearer', user: { id: gpAdmin.userId } });
      const access = await request(server)
        .get('/api/v1/me/access')
        .set(auth(res.body.data as { accessToken: string }))
        .expect(200);
      expect(access.body.data.roles).toEqual([
        { role: 'PANCHAYAT_ADMIN', scope: { level: 'PANCHAYAT', id: geo.gpId } },
      ]);
      expect((await auditOf('auth.staff-sign-in'))[0]).toMatchObject({ actorId: gpAdmin.userId });
    });

    it('2. refuses a wrong code with the attempts left, and locks the code after five', async () => {
      const code = await requestCode(gpAdmin.phone);
      const wrong = code === '000000' ? '111111' : '000000';
      const first = await staffVerify(gpAdmin.phone, wrong).expect(400);
      expect(first.body.error).toMatchObject({ code: 'OTP_INVALID', details: { remainingAttempts: 4 } });
      for (let i = 0; i < 4; i++) await staffVerify(gpAdmin.phone, wrong);
      // Even the right code no longer works: it was cancelled.
      const locked = await staffVerify(gpAdmin.phone, code);
      expect(locked.status).toBeGreaterThanOrEqual(400);
      expect(locked.body.error.code).toMatch(/^OTP_/);
      expect(locked.body.data).toBeUndefined();
    });

    it('3. refuses an unknown number and creates no account', async () => {
      const phone = newPhone();
      const res = await staffSignIn(phone);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('NO_ADMIN_ACCESS');
      expect(await prisma.user.count({ where: { phone } })).toBe(0);
    });

    it('4. refuses a citizen the same way', async () => {
      const citizen = await signIn(app);
      const res = await staffSignIn(citizen.phone);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('NO_ADMIN_ACCESS');
      expect(res.body.data).toBeUndefined();
    });

    it('5. refuses a suspended official, and ends their running sessions at once', async () => {
      const official = await signIn(app);
      await appoint(superAdmin, {
        phone: official.phone,
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      const session = (await staffSignIn(official.phone)).body.data as { accessToken: string };
      await request(server)
        .patch(`/api/v1/admin/users/${official.userId}/status`)
        .set(auth(superAdmin))
        .send({ status: 'SUSPENDED', reason: 'Left the post' })
        .expect(200);
      const refused = await staffSignIn(official.phone);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('NO_ADMIN_ACCESS');
      const old = await request(server).get('/api/v1/me/access').set(auth(session));
      expect(old.status).toBe(401);
    });
  });

  describe('tokens and sessions', () => {
    it('7. refuses an expired access token, a forged one and a token whose session ended', async () => {
      const res = await staffSignIn(gpAdmin.phone);
      const { accessToken } = res.body.data as { accessToken: string };
      const sid = (
        JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString()) as { sid: string }
      ).sid;
      const jwt = app.get(JwtService);
      const secret = app.get(AppConfigService).get('JWT_ACCESS_SECRET');
      const sign = (payload: object, key = secret) =>
        jwt.signAsync(payload, {
          subject: gpAdmin.userId,
          secret: key,
          algorithm: 'HS256',
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        });

      const expired = await sign({ sid, exp: Math.floor(Date.now() / 1000) - 5 });
      const expiredRes = await request(server)
        .get('/api/v1/me/access')
        .set(auth({ accessToken: expired }))
        .expect(401);
      expect(expiredRes.body.error.code).toBe('SESSION_INVALID');
      const forged = await sign({ sid, exp: Math.floor(Date.now() / 1000) + 600 }, 'x'.repeat(48));
      await request(server)
        .get('/api/v1/me/access')
        .set(auth({ accessToken: forged }))
        .expect(401);
      const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${accessToken.split('.')[1]}.`;
      await request(server)
        .get('/api/v1/me/access')
        .set(auth({ accessToken: unsigned }))
        .expect(401);
      // The real token still works until its session ends.
      await request(server).get('/api/v1/me/access').set(auth({ accessToken })).expect(200);
    });

    it('8. rotates the refresh token; the old one then ends the whole sign-in', async () => {
      const first = (await staffSignIn(gpAdmin.phone)).body.data as {
        accessToken: string;
        refreshToken: string;
      };
      const second = await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: first.refreshToken })
        .expect(200);
      const rotated = second.body.data as { accessToken: string; refreshToken: string };
      expect(rotated.refreshToken).not.toBe(first.refreshToken);
      await request(server).get('/api/v1/me/access').set(auth(rotated)).expect(200);

      // The same client repeating at once is told the refresh is under way (409) and gets no tokens.
      const retry = await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: first.refreshToken });
      expect(retry.status).toBe(409);
      expect(JSON.stringify(retry.body)).not.toMatch(/accessToken|refreshToken/);
      // A copy of the old token presented elsewhere ends the whole sign-in.
      const reused = await request(server)
        .post('/api/v1/auth/refresh')
        .set('User-Agent', 'copied-elsewhere')
        .send({ refreshToken: first.refreshToken });
      expect(reused.status).toBe(401);
      expect(reused.body.error.code).toBe('REFRESH_TOKEN_REUSED');
      await request(server).get('/api/v1/me/access').set(auth(rotated)).expect(401);
      await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: rotated.refreshToken })
        .expect(401);
    });

    it('9. sign-out ends the session at once: access and refresh tokens stop working', async () => {
      const tokens = (await staffSignIn(gpAdmin.phone)).body.data as {
        accessToken: string;
        refreshToken: string;
      };
      await request(server).post('/api/v1/auth/sign-out').set(auth(tokens)).expect(204);
      await request(server).get('/api/v1/me/access').set(auth(tokens)).expect(401);
      await request(server)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(401);
    });
  });

  describe('access and scope', () => {
    it('6. officials without the permission, and citizens, are refused administration', async () => {
      const citizen = await signIn(app);
      const body = {
        phone: newPhone(),
        fullName: 'X',
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      };
      expect((await appoint(citizen, body)).status).toBe(403);
      const operator = await signIn(app);
      await appoint(superAdmin, {
        phone: operator.phone,
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      // Now an official, but still holding the session from the citizen sign-in: refused as such.
      const asCitizen = await appoint(operator, body);
      expect(asCitizen.status).toBe(403);
      expect(asCitizen.body.error.code).toBe('STAFF_SESSION_REQUIRED');
      await useStaffSession(app, operator);
      const res = await appoint(operator, body);
      expect(res.status).toBe(403);
      expect(res.body.error.message).toMatch(/roles\.assign/);
      await request(server).get('/api/v1/admin/officials/assignable-roles').set(auth(operator)).expect(403);
      await request(server).get('/api/v1/admin/officials').set(auth(gpAdmin)).expect(404); // no listing route
      await request(server).post('/api/v1/admin/officials').send(body).expect(401);
    });

    it('10. a Panchayat administrator acts only for their own Panchayat', async () => {
      const own = await appoint(gpAdmin, {
        phone: newPhone(),
        fullName: 'Ward Officer',
        role: 'WARD_MEMBER',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      });
      expect(own.status).toBe(201);
      const other = await appoint(gpAdmin, {
        phone: newPhone(),
        fullName: 'Elsewhere',
        role: 'WARD_MEMBER',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.otherGpId,
      });
      expect(other.status).toBe(403);
      expect(other.body.error.code).toBe('OUT_OF_SCOPE');
      const peer = await appoint(gpAdmin, {
        phone: newPhone(),
        fullName: 'Peer',
        role: 'PANCHAYAT_ADMIN',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      });
      expect(peer.status).toBe(403);
      expect(peer.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');

      // Someone who lives in and holds a role only in another Panchayat cannot even be looked up.
      const outsider = await signIn(app);
      await request(server)
        .patch('/api/v1/citizen/me')
        .set(auth(outsider))
        .send({ home: { gramPanchayatId: geo.otherGpId } });
      const lookup = await request(server)
        .get('/api/v1/admin/users')
        .query({ phone: outsider.phone })
        .set(auth(gpAdmin));
      expect(lookup.status).toBe(404);

      const roles = (
        await request(server).get('/api/v1/admin/officials/assignable-roles').set(auth(gpAdmin)).expect(200)
      ).body.data as { role: string; scopeLevels: string[] }[];
      expect(roles.map((r) => r.role)).not.toContain('PANCHAYAT_ADMIN');
      expect(roles.map((r) => r.role)).toContain('OPERATOR');
      expect(roles.every((r) => r.scopeLevels.every((l) => l === 'PANCHAYAT'))).toBe(true);
    });

    it('nobody appoints themselves, by either route', async () => {
      const byNumber = await appoint(superAdmin, {
        phone: superAdmin.phone,
        role: 'STATE_ADMIN',
        scopeLevel: 'STATE',
        scopeId: geo.stateId,
      });
      expect(byNumber.status).toBe(403);
      const byId = await request(server)
        .post('/api/v1/admin/role-assignments')
        .set(auth(gpAdmin))
        .send({ userId: gpAdmin.userId, role: 'OPERATOR', scopeLevel: 'PANCHAYAT', scopeId: geo.gpId });
      expect(byId.status).toBe(403);
      expect(
        await prisma.roleAssignment.count({ where: { userId: superAdmin.userId, role: 'STATE_ADMIN' } }),
      ).toBe(0);
    });
  });

  describe('11. appointing officials (POST /admin/officials)', () => {
    it('creates the account for a new number, once, and the official can then sign in', async () => {
      const phone = newPhone();
      const res = await appoint(superAdmin, {
        phone: phone.replace('+91', ''),
        fullName: '  Meena Desai ',
        role: 'PANCHAYAT_ADMIN',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      expect(res.body.data).toMatchObject({
        accountCreated: true,
        user: { fullName: 'Meena Desai', phone: expect.stringMatching(/^\+91\*+\d{4}$|\*/) },
        assignment: {
          role: 'PANCHAYAT_ADMIN',
          scopeKey: `PANCHAYAT:${geo.gpId}`,
          grantedById: superAdmin.userId,
        },
      });
      expect(JSON.stringify(res.body)).not.toContain(phone.slice(3, 9));
      const user = await prisma.user.findUniqueOrThrow({ where: { phone } });
      expect(user).toMatchObject({ status: 'ACTIVE', phoneVerifiedAt: null, fullName: 'Meena Desai' });
      expect(await prisma.consent.count({ where: { userId: user.id } })).toBe(0);

      // A second role for the same number: same account, no duplicate.
      const again = await appoint(superAdmin, {
        phone,
        role: 'FINANCE_MANAGER',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      expect(again.body.data).toMatchObject({ accountCreated: false, user: { id: user.id } });
      expect(await prisma.user.count({ where: { phone } })).toBe(1);

      // The official signs in to the administration site and is asked to accept the terms.
      const signedIn = await staffSignIn(phone);
      expect(signedIn.status).toBe(200);
      expect(signedIn.body.data.user.id).toBe(user.id);
      expect(signedIn.body.data.consentsRequired.length).toBeGreaterThan(0);

      // The citizen sign-in of that number reaches the same account (no duplicate there either).
      const code = await requestCode(phone);
      const citizen = await request(server)
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code, consents: CONSENTS, device: { platform: 'WEB' } })
        .expect(200);
      expect(citizen.body.data).toMatchObject({ isNewUser: false, user: { id: user.id } });

      const [entry] = await auditOf('access.official-appoint');
      expect(entry).toMatchObject({ actorId: superAdmin.userId, entityId: user.id });
      expect(JSON.stringify(entry.changes)).not.toContain(phone.slice(3));
    });

    it('gives the role to an existing citizen without changing their name', async () => {
      const citizen = await signIn(app);
      await request(server)
        .patch('/api/v1/citizen/me')
        .set(auth(citizen))
        .send({ fullName: 'Own Name' })
        .expect(200);
      const res = await appoint(superAdmin, {
        phone: citizen.phone,
        fullName: 'Different Name',
        role: 'TALATI',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      expect(res.body.data).toMatchObject({
        accountCreated: false,
        user: { id: citizen.userId, fullName: 'Own Name' },
      });
      expect((await staffSignIn(citizen.phone)).status).toBe(200);
    });

    it('refuses bad requests before writing anything', async () => {
      const users = await prisma.user.count();
      const base = { role: 'OPERATOR', scopeLevel: 'PANCHAYAT', scopeId: geo.gpId };
      const cases: [object, number, string?][] = [
        [{ ...base, phone: newPhone() }, 400, 'FULL_NAME_REQUIRED'], // a new number needs a name
        [{ ...base, phone: '12345', fullName: 'X' }, 400, 'INVALID_PHONE'],
        [{ ...base, phone: newPhone(), fullName: 'X', role: 'VILLAGER' }, 400],
        [{ ...base, phone: newPhone(), fullName: 'X', role: 'SUPER_ADMIN' }, 400], // SUPER_ADMIN is NATIONAL only
        [{ ...base, phone: newPhone(), fullName: 'X', role: 'DEPARTMENT_OFFICER' }, 400], // needs a department
        [{ ...base, phone: newPhone(), fullName: 'X', status: 'ACTIVE' }, 400], // unknown field
        [{ ...base, phone: newPhone(), fullName: 'X', userId: superAdmin.userId }, 400],
      ];
      for (const [body, status, code] of cases) {
        const res = await appoint(superAdmin, body);
        expect({ body, status: res.status }).toEqual({ body, status });
        if (code) expect(res.body.error.code).toBe(code);
      }
      expect(await prisma.user.count()).toBe(users);
    });

    it('refuses an inactive account and a role the person already holds there', async () => {
      const official = await signIn(app);
      const body = { phone: official.phone, role: 'OPERATOR', scopeLevel: 'PANCHAYAT', scopeId: geo.gpId };
      await appoint(superAdmin, body).expect(201);
      expect((await appoint(superAdmin, body)).status).toBe(409);
      await request(server)
        .patch(`/api/v1/admin/users/${official.userId}/status`)
        .set(auth(superAdmin))
        .send({ status: 'SUSPENDED', reason: 'On leave' })
        .expect(200);
      const res = await appoint(superAdmin, { ...body, role: 'WARD_MEMBER' });
      expect(res.status).toBe(409);
      expect(await prisma.roleAssignment.count({ where: { userId: official.userId, revokedAt: null } })).toBe(
        1,
      );
    });

    it('two administrators appointing one new number at once create one account', async () => {
      const phone = newPhone();
      const [a, b] = await Promise.all([
        appoint(superAdmin, {
          phone,
          fullName: 'Parallel',
          role: 'OPERATOR',
          scopeLevel: 'PANCHAYAT',
          scopeId: geo.gpId,
        }),
        appoint(gpAdmin, {
          phone,
          fullName: 'Parallel',
          role: 'WARD_MEMBER',
          scopeLevel: 'PANCHAYAT',
          scopeId: geo.gpId,
        }),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(await prisma.user.count({ where: { phone } })).toBe(1);
      expect([a.body.data.accountCreated, b.body.data.accountCreated].sort()).toEqual([false, true]);
    });

    it('lists what a super administrator may appoint', async () => {
      const roles = (
        await request(server)
          .get('/api/v1/admin/officials/assignable-roles')
          .set(auth(superAdmin))
          .expect(200)
      ).body.data as { role: string; scopeLevels: string[] }[];
      expect(roles).toContainEqual({ role: 'SUPER_ADMIN', scopeLevels: ['NATIONAL'] });
      expect(roles).toContainEqual({ role: 'FINANCE_MANAGER', scopeLevels: ['STATE', 'PANCHAYAT'] });
      expect(roles.map((r) => r.role)).not.toContain('VILLAGER');
    });

    it('shows the person and their roles with place names to an administrator', async () => {
      const citizen = await signIn(app);
      await appoint(gpAdmin, {
        phone: citizen.phone,
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      const res = await request(server)
        .get('/api/v1/admin/users')
        .query({ phone: citizen.phone })
        .set(auth(gpAdmin))
        .set('Accept-Language', 'en')
        .expect(200);
      expect(res.body.data.roleAssignments).toEqual([
        expect.objectContaining({
          role: 'OPERATOR',
          scopeKey: `PANCHAYAT:${geo.gpId}`,
          scopeName: expect.any(String),
        }),
      ]);
    });
  });

  it('12. citizen sign-up and sign-in keep working, and never grant a role', async () => {
    const citizen = await signIn(app);
    expect(await prisma.roleAssignment.count({ where: { userId: citizen.userId } })).toBe(0);
    const code = await requestCode(citizen.phone);
    const again = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({ phone: citizen.phone, code, device: { platform: 'WEB' } })
      .expect(200);
    expect(again.body.data.isNewUser).toBe(false);
    const access = await request(server)
      .get('/api/v1/me/access')
      .set(auth(again.body.data as { accessToken: string }));
    expect(access.body.data.roles).toEqual([]);
  });
});
