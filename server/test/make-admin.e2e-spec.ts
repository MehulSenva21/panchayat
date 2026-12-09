import { execFile, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ConfigService } from '@nestjs/config';
import { type INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type Redis from 'ioredis';
import { Client } from 'pg';
import { MakeAdminModule } from '../src/cli/make-admin.module';
import { AppConfigService } from '../src/config/app-config.service';
import { type Env } from '../src/config/env.schema';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { REDIS } from '../src/infrastructure/redis/redis.module';
import { BootstrapAdminService } from '../src/modules/access/bootstrap-admin.service';
import { PermissionService } from '../src/modules/access/permission.service';

/**
 * `npm run dev:make-admin` (first-administrator bootstrap). Uses its own fresh database, because the
 * rule under test is "only while no SUPER_ADMIN exists" and the shared e2e database has several.
 */
const ROOT = join(__dirname, '..');
const run = promisify(execFile);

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

describe('dev:make-admin: first administrator bootstrap (e2e)', () => {
  let databaseUrl: string;
  let context: INestApplicationContext;
  let prisma: PrismaService;
  let service: BootstrapAdminService;
  let phoneCounter = 0;
  const meta = { channel: 'dev:make-admin', requestId: 'cli-test' };

  const newUser = async (status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') => {
    const phone = `+9197249${String(process.pid % 100).padStart(2, '0')}${String(++phoneCounter).padStart(3, '0')}`;
    const user = await prisma.user.create({ data: { phone, status } });
    return { ...user, local: phone.slice(3) };
  };
  const activeSuperAdmins = () =>
    prisma.roleAssignment.findMany({ where: { role: 'SUPER_ADMIN', revokedAt: null } });

  /** The real command, as `npm run dev:make-admin` runs it, against the fresh database; nothing is typed. */
  const cli = (args: string[], env: Record<string, string> = {}) => {
    const pending = run('npx', ['ts-node', '--transpile-only', 'src/cli/make-admin.ts', ...args], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl, ...env },
    });
    pending.child.stdin?.end();
    return pending.then(
      ({ stdout, stderr }) => ({ code: 0, out: stdout + stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({
        code: error.code,
        out: error.stdout + error.stderr,
      }),
    );
  };

  beforeAll(async () => {
    const name = `make_admin_${process.pid}`;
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
    service = context.get(BootstrapAdminService);
  }, 120_000);

  afterAll(async () => {
    await context?.close();
  });

  it('starts from an empty system', async () => {
    expect(await activeSuperAdmins()).toHaveLength(0);
  });

  it('sets up the first administrator by mobile number only, not by username', async () => {
    const { code, out } = await cli(['someusername']);
    expect(code).toBe(1);
    expect(out).toMatch(
      /Refused: No SUPER_ADMIN exists yet: the first administrator is set up by mobile number/,
    );
    expect(await activeSuperAdmins()).toHaveLength(0);
  }, 60_000);

  it('refuses an invalid number and a number with no account, changing nothing', async () => {
    await expect(service.bootstrapSuperAdmin('12345', meta)).rejects.toMatchObject({
      response: { code: 'INVALID_PHONE' },
    });
    await expect(service.bootstrapSuperAdmin('9724900999', meta)).rejects.toMatchObject({
      response: { code: 'NOT_FOUND', message: expect.stringContaining('Sign in once') as unknown },
    });
    expect(await activeSuperAdmins()).toHaveLength(0);
  });

  it('refuses a suspended account', async () => {
    const suspended = await newUser('SUSPENDED');
    await expect(service.bootstrapSuperAdmin(suspended.local, meta)).rejects.toMatchObject({
      response: { code: 'FORBIDDEN' },
    });
    expect(await activeSuperAdmins()).toHaveLength(0);
  });

  it('serialises runs on the bootstrap lock, then creates exactly one national SUPER_ADMIN', async () => {
    const waiting = await newUser();
    const versionBefore = Number((await context.get<Redis>(REDIS).get('rbac:version')) ?? 0);
    // Another run holds the bootstrap lock: this one must wait for it (no check-then-insert race).
    const other = new Client({ connectionString: databaseUrl });
    await other.connect();
    await other.query('BEGIN');
    await other.query(`SELECT pg_advisory_xact_lock(hashtext('rbac:bootstrap-first-super-admin'))`);
    let settled = false;
    const pending = service.bootstrapSuperAdmin(waiting.local, meta);
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false);
    await other.query('ROLLBACK');
    await other.end();
    await expect(pending).resolves.toMatchObject({ outcome: 'created', userId: waiting.id });

    const [assignment] = await activeSuperAdmins();
    expect(assignment).toMatchObject({
      role: 'SUPER_ADMIN',
      scopeLevel: 'NATIONAL',
      scopeKey: 'NATIONAL:ALL',
      grantedById: null,
      stateId: null,
      gramPanchayatId: null,
    });
    expect(assignment.userId).toBe(waiting.id);

    // The running API sees the role at once: cache version bumped, effective permissions include it.
    expect(Number(await context.get<Redis>(REDIS).get('rbac:version'))).toBeGreaterThan(versionBefore);
    const effective = await context.get(PermissionService).forUser(assignment.userId);
    expect(effective.data.roles.map((r) => r.role)).toContain('SUPER_ADMIN');
    expect(effective.covers('roles.assign', {})).toBe(true);
  });

  it('records the bootstrap in the hash-chained audit log, without the phone number', async () => {
    const [assignment] = await activeSuperAdmins();
    const entries = await prisma.auditLog.findMany({
      where: { entityId: assignment.id },
      orderBy: { id: 'asc' },
    });
    expect(entries.map((e) => e.action)).toEqual(['role_assignments.insert', 'access.bootstrap-super-admin']);
    const app = entries[1];
    expect(app).toMatchObject({ entityType: 'RoleAssignment', actorId: null, requestId: 'cli-test' });
    expect(app.changes).toEqual({
      userId: assignment.userId,
      role: 'SUPER_ADMIN',
      scopeKey: 'NATIONAL:ALL',
      channel: 'dev:make-admin',
    });
    expect(JSON.stringify(app.changes)).not.toMatch(/\+91|9724/);
    const [{ broken }] = await prisma.$queryRaw<
      { broken: bigint | null }[]
    >`SELECT audit_logs_verify_chain() AS broken`;
    expect(broken).toBeNull();
  });

  it('is idempotent for the existing SUPER_ADMIN and refuses everyone else (no second administrator)', async () => {
    const [assignment] = await activeSuperAdmins();
    const admin = await prisma.user.findUniqueOrThrow({ where: { id: assignment.userId } });
    await expect(service.bootstrapSuperAdmin(admin.phone, meta)).resolves.toMatchObject({
      outcome: 'unchanged',
      assignmentId: assignment.id,
    });
    const other = await newUser();
    await expect(service.bootstrapSuperAdmin(other.local, meta)).rejects.toMatchObject({
      response: { code: 'CONFLICT' },
    });
    expect(await activeSuperAdmins()).toHaveLength(1);
    expect(await prisma.roleAssignment.count({ where: { userId: other.id } })).toBe(0);
  });

  it('runs as the npm command: answers for the existing admin, asks before promoting another person, refuses a remote database', async () => {
    const [assignment] = await activeSuperAdmins();
    const admin = await prisma.user.findUniqueOrThrow({ where: { id: assignment.userId } });
    const again = await cli([admin.phone.slice(3)]);
    expect(again).toMatchObject({ code: 0 });
    expect(again.out).toMatch(/already is SUPER_ADMIN; nothing changed/);
    expect(again.out).not.toContain(admin.phone.slice(3)); // masked

    // A SUPER_ADMIN exists: no longer an unconditional refusal. The account is shown and promoted only
    // after an explicit "yes" (test/make-admin-promote.e2e-spec.ts); nothing typed here, so nothing changes.
    const other = await newUser();
    const unconfirmed = await cli([other.local]);
    expect(unconfirmed.code).toBe(1);
    expect(unconfirmed.out).not.toMatch(/Refused: A SUPER_ADMIN already exists/);
    expect(unconfirmed.out).toMatch(/A SUPER_ADMIN already exists, so this adds another one/);
    expect(unconfirmed.out).toMatch(/Cancelled\. Nothing was changed\./);
    expect(unconfirmed.out).not.toContain(other.local);
    expect(await prisma.roleAssignment.count({ where: { userId: other.id } })).toBe(0);

    const remote = await cli([other.local], { DATABASE_URL: 'postgresql://u:p@db.example.org:5432/x' });
    expect(remote.code).toBe(1);
    expect(remote.out).toMatch(/Refused: DATABASE_URL does not point to this computer/);

    const usage = await cli([other.local, '--panchayat', 'daran']);
    expect(usage.code).toBe(2);
    expect(await activeSuperAdmins()).toHaveLength(1);
  }, 60_000);
});
