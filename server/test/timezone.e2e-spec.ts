import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { PrismaPg } from '@prisma/adapter-pg';
import type Redis from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { AppConfigService } from '../src/config/app-config.service';
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService, SESSION_TIME_ZONE } from '../src/infrastructure/prisma/prisma.service';
import { REDIS } from '../src/infrastructure/redis/redis.module';
import { createTestApp } from './support/create-test-app';
import { CONSENTS, auth, newPhone, resetOtpLimits, signIn, sms } from './support/identity';

/**
 * Timestamps on a PostgreSQL server whose default time zone is not UTC. Homebrew's initdb copies the
 * machine's zone (Asia/Kolkata here), and the Prisma pg adapter sends DateTime parameters as UTC
 * wall-clock text without an offset, so a session in Asia/Kolkata would store every instant 5 h 30 min
 * early. Uses its own database with that default; the shared e2e database stays as it is.
 */
const ROOT = join(__dirname, '..');
const SERVER_ZONE = 'Asia/Kolkata';
const IST_OFFSET_SECONDS = 5.5 * 3600;

describe(`database time zone (e2e): ${SESSION_TIME_ZONE} sessions on a ${SERVER_ZONE} database`, () => {
  let databaseUrl: string;
  let app: NestExpressApplication;
  let prisma: PrismaService;
  /** A plain connection that keeps the database default, as psql or a report would see it. */
  let plain: Client;

  /** Seconds between PostgreSQL's now() and a stored instant (positive: the instant is in the past). */
  const ageInDatabase = async (table: 'users' | 'sessions', column: string, id: string) => {
    const { rows } = await plain.query<{ age: string }>(
      `SELECT extract(epoch FROM now() - "${column}")::float8 AS age FROM ${table} WHERE id = $1`,
      [id],
    );
    return Number(rows[0].age);
  };

  beforeAll(async () => {
    const name = `timezone_${process.pid}`;
    const admin = new Client({ connectionString: process.env.DATABASE_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0`);
    await admin.query(`ALTER DATABASE "${name}" SET timezone TO '${SERVER_ZONE}'`);
    await admin.end();
    const url = new URL(process.env.DATABASE_URL as string);
    url.pathname = `/${name}`;
    databaseUrl = url.toString();
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });

    app = await createTestApp({ DATABASE_URL: databaseUrl });
    prisma = app.get(PrismaService);
    plain = new Client({ connectionString: databaseUrl });
    await plain.connect();
  }, 120_000);

  afterAll(async () => {
    await plain?.end();
    await app?.close();
  });

  it(`reproduces the hazard: a plain connection to this database runs in ${SERVER_ZONE}`, async () => {
    const { rows } = await plain.query<{ zone: string }>(`SELECT current_setting('TimeZone') AS zone`);
    expect(rows[0].zone).toBe(SERVER_ZONE);
  });

  it(`runs every pooled application connection, and transactions, in ${SESSION_TIME_ZONE}`, async () => {
    const zones = await Promise.all(
      Array.from(
        { length: 8 },
        () =>
          prisma.$queryRaw<{ zone: string; pid: number }[]>`
          SELECT current_setting('TimeZone') AS zone, pg_backend_pid() AS pid, pg_sleep(0.05)::text`,
      ),
    );
    expect(new Set(zones.map(([row]) => row.pid)).size).toBeGreaterThan(1);
    expect(new Set(zones.map(([row]) => row.zone))).toEqual(new Set([SESSION_TIME_ZONE]));
    const inTransaction = await prisma.$transaction(
      (tx) => tx.$queryRaw<{ zone: string }[]>`SELECT current_setting('TimeZone') AS zone`,
    );
    expect(inTransaction[0].zone).toBe(SESSION_TIME_ZONE);
    await expect(prisma.assertSessionTimeZone()).resolves.toBeUndefined();
  });

  it('round-trips an exact instant through Prisma, and SQL in another zone sees the same instant', async () => {
    const instant = new Date('2026-03-15T18:45:30.123Z');
    const user = await prisma.user.create({ data: { phone: newPhone(), lastLoginAt: instant } });

    const read = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(read.lastLoginAt?.toISOString()).toBe(instant.toISOString());

    const { rows } = await plain.query<{ ms: string; local: string }>(
      `SELECT (extract(epoch FROM "lastLoginAt") * 1000)::bigint AS ms, "lastLoginAt"::text AS local
         FROM users WHERE id = $1`,
      [user.id],
    );
    expect(Number(rows[0].ms)).toBe(instant.getTime());
    expect(rows[0].local).toBe('2026-03-16 00:15:30.123+05:30');

    // Filtering on the instant in SQL finds it on the right side of the boundary.
    const { rows: around } = await plain.query<{ before: boolean; after: boolean }>(
      `SELECT "lastLoginAt" < $2::timestamptz AS before, "lastLoginAt" > $3::timestamptz AS after
         FROM users WHERE id = $1`,
      [user.id, '2026-03-15T18:45:31Z', '2026-03-15T18:45:29Z'],
    );
    expect(around[0]).toEqual({ before: true, after: true });
  });

  it("stores application timestamps at the same instant as PostgreSQL's now()", async () => {
    const before = Date.now();
    const user = await prisma.user.create({ data: { phone: newPhone() } });
    const after = Date.now();

    expect(user.createdAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(user.createdAt.getTime()).toBeLessThanOrEqual(after);
    const age = await ageInDatabase('users', 'createdAt', user.id);
    expect(age).toBeGreaterThanOrEqual(-1);
    expect(age).toBeLessThan(10);
  });

  it(`would shift instants by 5 h 30 min without the ${SESSION_TIME_ZONE} session (control)`, async () => {
    // Proves the test database really exercises the bug that SESSION_OPTIONS fixes: a client built
    // the old way (no session options) on the same database stores the instant early.
    const unpinned = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl, max: 1 }) });
    try {
      const user = await unpinned.user.create({ data: { phone: newPhone() } });
      const age = await ageInDatabase('users', 'createdAt', user.id);
      expect(Math.abs(age - IST_OFFSET_SECONDS)).toBeLessThan(10);
    } finally {
      await unpinned.$disconnect();
    }
  });

  describe('expiry calculations', () => {
    it('stores the session with its full refresh lifetime from now and enforces it in SQL and the API', async () => {
      const ttlDays = app.get(AppConfigService).get('REFRESH_TOKEN_TTL_DAYS');
      const who = await signIn(app);
      const session = await prisma.session.findFirstOrThrow({
        where: { userId: who.userId },
        orderBy: { createdAt: 'desc' },
      });

      const age = await ageInDatabase('sessions', 'createdAt', session.id);
      expect(age).toBeGreaterThanOrEqual(-1);
      expect(age).toBeLessThan(10);
      const { rows } = await plain.query<{ days_left: string; live: boolean }>(
        `SELECT extract(epoch FROM "expiresAt" - now())::float8 / 86400 AS days_left,
                ("expiresAt" > now() AND "revokedAt" IS NULL) AS live
           FROM sessions WHERE id = $1`,
        [session.id],
      );
      expect(Number(rows[0].days_left)).toBeGreaterThan(ttlDays - 0.01);
      expect(Number(rows[0].days_left)).toBeLessThanOrEqual(ttlDays);
      expect(rows[0].live).toBe(true);

      await request(app.getHttpServer()).get('/api/v1/citizen/me').set(auth(who)).expect(200);

      // A rotation reports the expiry it stored; both describe the same instant.
      const refreshed = await request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: who.refreshToken })
        .expect(200);
      const data = refreshed.body.data as { refreshExpiresAt: string };
      const { rows: stored } = await plain.query<{ ms: string }>(
        `SELECT (extract(epoch FROM "expiresAt") * 1000)::bigint AS ms FROM sessions
          WHERE "userId" = $1 AND "revokedAt" IS NULL ORDER BY "createdAt" DESC LIMIT 1`,
        [who.userId],
      );
      expect(stored).toHaveLength(1);
      expect(Number(stored[0].ms)).toBe(new Date(data.refreshExpiresAt).getTime());
    });

    it('treats a session whose expiry has passed as expired, and one just ahead as live', async () => {
      const who = await signIn(app);
      const session = await prisma.session.findFirstOrThrow({ where: { userId: who.userId } });

      await prisma.session.update({
        where: { id: session.id },
        data: { expiresAt: new Date(Date.now() + 60_000) },
      });
      const { rows: ahead } = await plain.query<{ live: boolean }>(
        `SELECT "expiresAt" > now() AS live FROM sessions WHERE id = $1`,
        [session.id],
      );
      expect(ahead[0].live).toBe(true);
      await request(app.getHttpServer()).get('/api/v1/citizen/me').set(auth(who)).expect(200);

      await prisma.session.update({
        where: { id: session.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      const { rows: past } = await plain.query<{ live: boolean }>(
        `SELECT "expiresAt" > now() AS live FROM sessions WHERE id = $1`,
        [session.id],
      );
      expect(past[0].live).toBe(false);
      await request(app.getHttpServer()).get('/api/v1/citizen/me').set(auth(who)).expect(401);
      await request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: who.refreshToken })
        .expect(401);
    });

    it('keeps the sign-in code for OTP_TTL_SECONDS and refuses it once expired', async () => {
      const ttl = app.get(AppConfigService).get('OTP_TTL_SECONDS');
      const redis = app.get<Redis>(REDIS);
      const phone = newPhone();
      await resetOtpLimits(app);
      const known = new Set(await redis.keys('otp:c:*'));
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone })
        .expect(202);
      expect((res.body.data as { expiresIn: number }).expiresIn).toBe(ttl);

      const [challenge] = (await redis.keys('otp:c:*')).filter((key) => !known.has(key));
      expect(challenge).toBeDefined();
      const remaining = await redis.ttl(challenge);
      expect(remaining).toBeGreaterThan(ttl - 5);
      expect(remaining).toBeLessThanOrEqual(ttl);

      await redis.pexpire(challenge, 1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const expired = await request(app.getHttpServer())
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: sms(app).lastCode(phone), consents: CONSENTS });
      expect(expired.status).toBeGreaterThanOrEqual(400);
      expect(expired.status).toBeLessThan(500);
      expect(await prisma.user.count({ where: { phone } })).toBe(0);
    });
  });
});
