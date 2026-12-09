import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { type INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { MakeAdminModule } from '../src/cli/make-admin.module';
import { AppConfigService } from '../src/config/app-config.service';
import { type Env } from '../src/config/env.schema';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { PromoteSuperAdminService } from '../src/modules/access/promote-super-admin.service';

/**
 * `npm run dev:make-admin` once a SUPER_ADMIN exists (promotion of an existing account), against its own fresh database (so "unchanged" can be checked
 * across every table), driven like a person would: the real command, with the confirmation typed on
 * standard input.
 */
const ROOT = join(__dirname, '..');

class DatabaseOverride extends AppConfigService {
  constructor(
    config: ConfigService<Env, true>,
    private readonly url: string,
  ) {
    super(config);
  }

  override get<K extends keyof Env>(key: K): Env[K] {
    return key === 'DATABASE_URL' ? (this.url as Env[K]) : super.get(key);
  }
}

describe('dev:make-admin: promotion once a SUPER_ADMIN exists (e2e)', () => {
  let databaseUrl: string;
  let context: INestApplicationContext;
  let prisma: PrismaService;
  let phoneCounter = 0;
  const people: Record<
    'first' | 'byPhone' | 'byName' | 'suspended' | 'bystander',
    { id: string; phone: string }
  > = {} as never;

  const newPhone = () =>
    `+9197248${String(process.pid % 100).padStart(2, '0')}${String(++phoneCounter).padStart(3, '0')}`;
  const local = (phone: string) => phone.slice(3);

  /** The real command, as `npm run dev:make-admin` runs it; `input` is what the operator types. */
  const cli = (args: string[], input: string | null, env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string }>((resolve, reject) => {
      const child = spawn('npx', ['ts-node', '--transpile-only', 'src/cli/make-admin.ts', ...args], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: databaseUrl, ...env },
      });
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code: code ?? -1, out }));
      if (input !== null) child.stdin.write(input);
      child.stdin.end();
    });

  const superAdmins = () =>
    prisma.roleAssignment.findMany({
      where: { role: 'SUPER_ADMIN', revokedAt: null },
      orderBy: { createdAt: 'asc' },
    });

  /** Row digests of every table the command must not touch (role rows of other people included). */
  const snapshot = async (exceptUsers: string[] = []) => {
    const [row] = await prisma.$queryRawUnsafe<Record<string, string>[]>(
      `SELECT
         (SELECT md5(string_agg(md5(u::text), '' ORDER BY id)) FROM users u) AS users,
         (SELECT md5(string_agg(md5(s::text), '' ORDER BY id)) FROM sessions s) AS sessions,
         (SELECT md5(string_agg(md5(c::text), '' ORDER BY id)) FROM consents c) AS consents,
         (SELECT md5(coalesce(string_agg(md5(r::text), '' ORDER BY id), '')) FROM role_assignments r
           WHERE NOT ("userId" = ANY($1::uuid[]) AND role = 'SUPER_ADMIN')) AS roles,
         (SELECT count(*)::text FROM audit_logs) AS audit_count,
         (SELECT coalesce(audit_logs_verify_chain()::text, 'intact')) AS chain`,
      exceptUsers,
    );
    return row;
  };

  beforeAll(async () => {
    const name = `promote_admin_${process.pid}`;
    const admin = new Client({ connectionString: process.env.DATABASE_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0`);
    await admin.end();
    const url = new URL(process.env.DATABASE_URL as string);
    url.pathname = `/${name}`;
    databaseUrl = url.toString();
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });

    const moduleRef = await Test.createTestingModule({ imports: [MakeAdminModule] })
      .overrideProvider(AppConfigService)
      .useFactory({
        factory: (base: ConfigService<Env, true>) => new DatabaseOverride(base, databaseUrl),
        inject: [ConfigService],
      })
      .compile();
    context = await moduleRef.init();
    prisma = context.get(PrismaService);

    const add = async (key: keyof typeof people, data: { username?: string; status?: 'SUSPENDED' } = {}) => {
      const phone = newPhone();
      const user = await prisma.user.create({ data: { phone, phoneVerifiedAt: new Date(), ...data } });
      people[key] = { id: user.id, phone };
      await prisma.consent.create({
        data: { userId: user.id, purpose: 'TERMS_OF_SERVICE', version: '2026-01', granted: true },
      });
      await prisma.session.create({
        data: {
          userId: user.id,
          familyId: user.id,
          refreshTokenHash: `${user.id.replace(/-/g, '')}`.padEnd(64, '0'),
          expiresAt: new Date(Date.now() + 86_400_000),
          authMethod: 'OTP_SMS',
        },
      });
    };
    await add('first');
    await add('byPhone');
    await add('byName', { username: 'mehul' });
    await add('suspended', { status: 'SUSPENDED' });
    await add('bystander', { username: 'bystander' });
    // The existing first administrator (dev:make-admin bootstrap).
    await prisma.roleAssignment.create({
      data: {
        userId: people.first.id,
        role: 'SUPER_ADMIN',
        scopeLevel: 'NATIONAL',
        scopeKey: 'NATIONAL:ALL',
      },
    });
  }, 120_000);

  afterAll(async () => {
    await context?.close();
  });

  it('refuses unknown, invalid and inactive identifiers, changing nothing and never creating an account', async () => {
    const before = await snapshot();
    const users = await prisma.user.count();
    for (const [args, message] of [
      [['9724899999'], /No account uses \*+9999\. Nothing was changed/],
      [['nobodyhere'], /No account uses username "nobodyhere"/],
      [['12ab'], /Enter a valid Indian mobile number or a username/],
      [[local(people.suspended.phone)], /is suspended\. Nothing was changed/],
    ] as const) {
      const { code, out } = await cli([...args], 'yes\n');
      expect({ args, code, out }).toEqual({ args, code: 1, out: expect.stringMatching(message) as unknown });
      expect(out).not.toMatch(/Type "yes"/);
    }
    expect(await snapshot()).toEqual(before);
    expect(await prisma.user.count()).toBe(users);
  }, 120_000);

  it('refuses role or scope options and more than one identifier', async () => {
    for (const args of [
      ['mehul', '--role=STATE_ADMIN'],
      ['mehul', '--scope=STATE'],
      ['mehul', 'bystander'],
      [],
    ]) {
      const { code } = await cli(args, 'yes\n');
      expect({ args, code }).toEqual({ args, code: 2 });
    }
  }, 60_000);

  it('refuses outside local development', async () => {
    const { code, out } = await cli(['mehul'], 'yes\n', { NODE_ENV: 'production' });
    expect(code).toBe(1);
    expect(out).toMatch(/Refused: NODE_ENV is production/);
  }, 60_000);

  it('changes nothing when the confirmation is not "yes" (or never comes)', async () => {
    const before = await snapshot();
    for (const input of ['no\n', 'y\n', '\n', null]) {
      const { code, out } = await cli([local(people.byPhone.phone)], input);
      expect({ input, code }).toEqual({ input, code: 1 });
      expect(out).toMatch(/Cancelled\. Nothing was changed\./);
    }
    expect(await snapshot()).toEqual(before);
  }, 120_000);

  it('promotes by mobile number: national SUPER_ADMIN, audited, nothing else changed', async () => {
    const before = await snapshot();
    const auditBefore = await prisma.auditLog.count();
    const { code, out } = await cli([local(people.byPhone.phone)], 'yes\n');
    expect(code).toBe(0);
    expect(out).toContain(`mobile number  *********${people.byPhone.phone.slice(-4)}`);
    expect(out).toMatch(/active roles {3}\(none: citizen\)/);
    expect(out).toMatch(/is now SUPER_ADMIN \(national scope\)/);
    expect(out).not.toContain(people.byPhone.phone.slice(3));

    const roles = await prisma.roleAssignment.findMany({ where: { userId: people.byPhone.id } });
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({
      role: 'SUPER_ADMIN',
      scopeLevel: 'NATIONAL',
      scopeKey: 'NATIONAL:ALL',
      stateId: null,
      districtId: null,
      talukaId: null,
      gramPanchayatId: null,
      departmentId: null,
      grantedById: null,
      revokedAt: null,
    });

    // The application entry (operator, target, role, scope) and the database trigger's entry.
    const entries = await prisma.auditLog.findMany({ orderBy: { id: 'asc' }, skip: auditBefore });
    expect(entries.map((e) => e.action).sort()).toEqual([
      'access.promote-super-admin',
      'role_assignments.insert',
    ]);
    const entry = entries.find((e) => e.action === 'access.promote-super-admin');
    expect(entry).toMatchObject({ entityType: 'RoleAssignment', entityId: roles[0].id, actorId: null });
    expect(entry?.changes).toEqual({
      userId: people.byPhone.id,
      role: 'SUPER_ADMIN',
      scopeLevel: 'NATIONAL',
      scopeKey: 'NATIONAL:ALL',
      channel: 'dev:make-admin',
      operator: expect.stringMatching(/^os-user:/) as unknown,
      keptRoles: [],
    });
    expect(entry?.requestId).toMatch(/^cli-/);
    expect(entry?.createdAt).toBeInstanceOf(Date);
    expect(
      JSON.stringify(entries, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain(people.byPhone.phone.slice(3));

    const after = await snapshot([people.byPhone.id]);
    expect({ ...after, audit_count: before.audit_count }).toEqual(before);
    expect(after.chain).toBe('intact');
  }, 120_000);

  it('promotes by username, keeping the first administrator and every other row', async () => {
    const before = await snapshot([people.byPhone.id]);
    const { code, out } = await cli(['  MEHUL '], 'YES\n');
    expect(code).toBe(0);
    expect(out).toContain('username       mehul');
    expect((await superAdmins()).map((r) => r.userId)).toEqual([
      people.first.id,
      people.byPhone.id,
      people.byName.id,
    ]);
    const after = await snapshot([people.byPhone.id, people.byName.id]);
    expect({ ...after, audit_count: before.audit_count }).toEqual(before);
    expect(Number(after.audit_count) - Number(before.audit_count)).toBe(2);
    expect(after.chain).toBe('intact');
  }, 120_000);

  it('is idempotent: an existing SUPER_ADMIN is left as it is, without asking', async () => {
    const roles = await superAdmins();
    const audit = await prisma.auditLog.count();
    for (const id of ['mehul', local(people.byPhone.phone), local(people.first.phone)]) {
      const { code, out } = await cli([id], null);
      expect({ id, code }).toEqual({ id, code: 0 });
      expect(out).toMatch(/already is SUPER_ADMIN; nothing changed/);
      expect(out).not.toMatch(/Type "yes"/);
    }
    // Also when two confirmed runs race past the preview: the second one changes nothing.
    const service = context.get(PromoteSuperAdminService);
    const target = await service.find({ kind: 'username', username: 'mehul' });
    expect(await service.promote({ ...target, alreadySuperAdmin: false }, { channel: 'test' })).toMatchObject(
      {
        outcome: 'unchanged',
      },
    );
    expect(await superAdmins()).toEqual(roles);
    expect(await prisma.auditLog.count()).toBe(audit);
  }, 120_000);

  it('never touches the bystander', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: people.bystander.id } });
    expect(user).toMatchObject({ username: 'bystander', status: 'ACTIVE' });
    expect(await prisma.roleAssignment.count({ where: { userId: people.bystander.id } })).toBe(0);
    expect(await prisma.session.count({ where: { userId: people.bystander.id, revokedAt: null } })).toBe(1);
  });
});
