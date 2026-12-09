import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { createTestApp } from './support/create-test-app';
import { auth, makeSuperAdmin, signIn, type SignedIn, useStaffSession } from './support/identity';

const HASH = `$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$${'Q'.repeat(43)}`;

/**
 * Citizen authentication Phase 2 seen from the running API: the new username column and password
 * table exist, nothing in the existing profile and administration paths can change a username, and
 * no response or default query carries a password hash. (Registration and password sign-in are
 * Phase 3; here the username and password are written directly, as the future service will.)
 */
describe('Username and password schema through the existing API (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let citizen: SignedIn;
  let admin: SignedIn;
  const changedAt = new Date('2026-12-09T08:30:15.123Z');

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    citizen = await signIn(app);
    const username = `c${citizen.userId.replace(/-/g, '').slice(-12)}`;
    await prisma.user.update({ where: { id: citizen.userId }, data: { username } });
    await prisma.userPassword.create({
      data: { userId: citizen.userId, passwordHash: HASH, passwordChangedAt: changedAt },
    });
    admin = await signIn(app);
    await makeSuperAdmin(app, admin.userId);
    await useStaffSession(app, admin);
  });

  afterAll(async () => {
    await app.close();
  });

  const leaks = (body: unknown) => /argon2|passwordHash|"password"/i.test(JSON.stringify(body));

  it('never returns the password hash from the profile', async () => {
    const res = await request(server).get('/api/v1/citizen/me').set(auth(citizen)).expect(200);
    expect(leaks(res.body)).toBe(false);
  });

  it('never returns the password hash from the administration user lookup', async () => {
    const res = await request(server)
      .get('/api/v1/admin/users')
      .query({ phone: citizen.phone })
      .set(auth(admin))
      .expect(200);
    expect(res.body.data).toBeTruthy();
    expect(leaks(res.body)).toBe(false);
  });

  it('does not load the password with a user unless a query asks for it', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: citizen.userId } });
    expect(Object.keys(user)).not.toContain('password');
    expect(leaks(user)).toBe(false);
  });

  it('refuses a username through the profile and the administration endpoints', async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { id: citizen.userId } });
    for (const body of [{ username: 'someoneelse' }, { username: null }]) {
      const res = await request(server).patch('/api/v1/citizen/me').set(auth(citizen)).send(body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
    const res = await request(server)
      .patch(`/api/v1/admin/users/${citizen.userId}/status`)
      .set(auth(admin))
      .send({ status: 'ACTIVE', reason: 'Testing', username: 'someoneelse' });
    expect(res.status).toBe(400);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: citizen.userId } })).toEqual(before);
  });

  it('refuses a username change even through a direct database update', async () => {
    await expect(
      prisma.user.update({ where: { id: citizen.userId }, data: { username: 'changedname' } }),
    ).rejects.toThrow(/username cannot be changed or removed/);
  });

  it('stores password times as UTC instants (no time-zone shift)', async () => {
    const stored = await prisma.userPassword.findUniqueOrThrow({ where: { userId: citizen.userId } });
    expect(stored.passwordChangedAt.toISOString()).toBe(changedAt.toISOString());
    const [row] = await prisma.$queryRaw<{ iso: string }[]>`
      SELECT to_char("passwordChangedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS iso
        FROM user_passwords WHERE "userId" = ${citizen.userId}::uuid`;
    expect(row.iso).toBe(changedAt.toISOString());
  });
});
