// End-to-end tests of the public site against the REAL API (no stubs):
//
//   npm run e2e            (from web/; needs ../server built: `npm run build` there)
//   npm run e2e -- --build (rebuild both sites first)
//
// Starts throw-away PostgreSQL + Redis (server/scripts/local-services.mjs), applies the server's
// migrations, inserts a small geography and three officials, starts the compiled API
// (server/dist/main.js) and the production builds of apps/public and apps/admin (`next start`),
// then runs apps/public/e2e and apps/admin/e2e (*.e2e.test.ts).
//
// Safety:
// - The API runs with NODE_ENV=test, so it never reads server/.env; every secret is random per run.
// - Sign-in codes come from the API's console SMS driver (no SMS gateway). They are kept in this
//   process's memory and handed to the tests over the IPC channel: never printed or written to disk.
//   API output shown on failure has every 4+ digit number masked.
// - Phone numbers are random test numbers; all data is deleted when the run ends.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SERVER = resolve(WEB, '..', 'server');
const APPS = { public: join(WEB, 'apps', 'public'), admin: join(WEB, 'apps', 'admin') };

const children = [];
const apiOutput = [];
/** Latest sign-in code per last four digits of the number (from the console SMS driver). */
const codes = new Map();

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.unref();
    server.on('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

const mask = (text) => text.replace(/\d{4,}/g, (d) => '#'.repeat(d.length));

function start(name, command, args, options, onLine) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let buffered = '';
  const read = (chunk) => {
    buffered += chunk.toString('utf8');
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) onLine(line);
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  child.on('exit', (code, signal) => {
    if (!stopping && code !== 0) process.stderr.write(`[e2e] ${name} exited (${code ?? signal})\n`);
  });
  return child;
}

async function waitFor(url, what, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} did not start in time`);
}

const testPhone = () => `+9197${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;

/**
 * Geography the profile form can pick from, and officials for the admin site (inserted with the
 * server's own Prisma client): a bootstrap SUPER_ADMIN, a FINANCE_MANAGER of the test Panchayat
 * (granted by the super admin) and a suspended FINANCE_MANAGER. None has accepted any terms yet.
 */
async function insertFixtures(databaseUrl) {
  const require = createRequire(join(SERVER, 'package.json'));
  const { PrismaClient } = require(join(SERVER, 'dist', 'generated', 'prisma', 'client.js'));
  const { PrismaPg } = require('@prisma/adapter-pg');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const tag = randomUUID().slice(0, 6).toUpperCase();
    // India, added by the countries migration; every state belongs to a country.
    const country = await prisma.country.findUniqueOrThrow({ where: { code: 'IN' } });
    const state = await prisma.state.create({
      data: {
        countryId: country.id,
        code: `E${tag}`,
        name: { en: 'Gujarat', gu: 'ગુજરાત' },
        defaultLanguageCode: 'gu',
        isActive: true,
      },
    });
    const district = await prisma.district.create({ data: { stateId: state.id, name: { en: 'Anand' } } });
    const taluka = await prisma.taluka.create({
      data: { districtId: district.id, stateId: state.id, name: { en: 'Borsad' } },
    });
    const gp = await prisma.gramPanchayat.create({
      data: {
        talukaId: taluka.id,
        districtId: district.id,
        stateId: state.id,
        name: { en: 'Sample Gram' },
        slug: `sample-${tag.toLowerCase()}`,
        isActive: true,
      },
    });
    const village = await prisma.village.create({
      data: {
        talukaId: taluka.id,
        districtId: district.id,
        stateId: state.id,
        gramPanchayatId: gp.id,
        name: { en: 'Sample' },
      },
    });
    // Places as Geographic Management creates them, not opened yet: a new state and a new Gram
    // Panchayat start inactive, so the public pickers must not offer them (or anything below them).
    const hiddenState = await prisma.state.create({
      data: { countryId: country.id, code: `H${tag}`, name: { en: 'Not Yet Open' }, isActive: false },
    });
    const hiddenDistrict = await prisma.district.create({
      data: { stateId: hiddenState.id, name: { en: 'Hidden District' } },
    });
    const hiddenGp = await prisma.gramPanchayat.create({
      data: {
        talukaId: taluka.id,
        districtId: district.id,
        stateId: state.id,
        name: { en: 'Closed Gram' },
        slug: `closed-${tag.toLowerCase()}`,
        isActive: false,
      },
    });
    const hiddenVillage = await prisma.village.create({
      data: {
        talukaId: taluka.id,
        districtId: district.id,
        stateId: state.id,
        gramPanchayatId: hiddenGp.id,
        name: { en: 'Closed Village' },
      },
    });
    const ward = await prisma.ward.create({
      data: { gramPanchayatId: gp.id, villageId: village.id, number: 1, name: { en: 'East' } },
    });
    const falia = await prisma.localityType.findFirstOrThrow({ where: { code: 'FALIA', stateId: null } });
    const locality = await prisma.locality.create({
      data: {
        gramPanchayatId: gp.id,
        villageId: village.id,
        wardId: ward.id,
        typeId: falia.id,
        name: { en: 'Patel Falia' },
      },
    });
    const official = (phone, fullName, status = 'ACTIVE') =>
      prisma.user.create({ data: { phone, fullName, status, phoneVerifiedAt: new Date() } });
    const superAdmin = await official(testPhone(), 'Test Super Admin');
    await prisma.roleAssignment.create({
      data: { userId: superAdmin.id, role: 'SUPER_ADMIN', scopeLevel: 'NATIONAL', scopeKey: 'NATIONAL:ALL' },
    });
    const financeManager = await official(testPhone(), 'Test Finance Manager');
    const suspended = await official(testPhone(), 'Test Suspended Official', 'SUSPENDED');
    for (const user of [financeManager, suspended]) {
      await prisma.roleAssignment.create({
        data: {
          userId: user.id,
          role: 'FINANCE_MANAGER',
          scopeLevel: 'PANCHAYAT',
          gramPanchayatId: gp.id,
          scopeKey: `PANCHAYAT:${gp.id}`,
          grantedById: superAdmin.id,
        },
      });
    }
    const staff = {
      superAdmin: { id: superAdmin.id, phone: superAdmin.phone },
      financeManager: { id: financeManager.id, phone: financeManager.phone },
      suspended: { id: suspended.id, phone: suspended.phone },
    };
    const geography = {
      stateId: state.id,
      districtId: district.id,
      talukaId: taluka.id,
      gramPanchayatId: gp.id,
      villageId: village.id,
      wardId: ward.id,
      localityId: locality.id,
      hiddenStateId: hiddenState.id,
      hiddenDistrictId: hiddenDistrict.id,
      hiddenGramPanchayatId: hiddenGp.id,
      hiddenVillageId: hiddenVillage.id,
    };
    return { geography, staff };
  } finally {
    await prisma.$disconnect();
  }
}

let stopping = false;
let services;
let apiCwd;

async function main() {
  if (!existsSync(join(SERVER, 'dist', 'main.js')))
    throw new Error('server/dist is missing: run `npm run build` in server/ first');
  for (const [name, dir] of Object.entries(APPS)) {
    if (!existsSync(join(dir, '.next', 'BUILD_ID')) || process.argv.includes('--build')) {
      process.stdout.write(`[e2e] building apps/${name}\n`);
      execFileSync('npm', ['run', 'build', '--workspace', `apps/${name}`], { cwd: WEB, stdio: 'inherit' });
    }
  }

  const { startLocalServices } = await import(
    pathToFileURL(join(SERVER, 'scripts', 'local-services.mjs')).href
  );
  services = await startLocalServices({ database: 'gram_panchayat_web_e2e' });
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: SERVER,
    env: { ...process.env, DATABASE_URL: services.databaseUrl },
    stdio: 'pipe',
  });
  const { geography, staff } = await insertFixtures(services.databaseUrl);

  const apiPort = await freePort();
  // A scratch working directory: no .env, and uploads land somewhere disposable.
  apiCwd = mkdtempSync(join(tmpdir(), 'gp-web-e2e-'));
  start(
    'API',
    process.execPath,
    [join(SERVER, 'dist', 'main.js')],
    {
      cwd: apiCwd,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        PORT: String(apiPort),
        LOG_LEVEL: 'warn',
        DATABASE_URL: services.databaseUrl,
        REDIS_URL: services.redisUrl,
        JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
        OTP_HASH_SECRET: randomBytes(32).toString('hex'),
        SMS_DRIVER: 'console',
        // The Next.js server is the API's only client and runs on this machine.
        TRUST_PROXY_CIDRS: '127.0.0.1/32,::1/128,::ffff:127.0.0.1/128',
        // Every request comes from 127.0.0.1: relax only the per-IP limits and the resend wait.
        RATE_LIMIT_ENABLED: 'false',
        OTP_MAX_PER_IP_PER_HOUR: '100000',
        // The suites sign the shared fixture officials in once each (more than the default 5 an hour).
        OTP_MAX_PER_PHONE_PER_HOUR: '20',
        OTP_RESEND_COOLDOWN_SECONDS: '0',
        SWAGGER_ENABLED: 'false',
        STORAGE_LOCAL_DIR: join(apiCwd, 'storage'),
      },
    },
    (line) => {
      const sms = /\[console SMS driver\] to \.\.\.(\d{4}): .*?\b(\d{6})\b/.exec(line);
      if (sms) codes.set(sms[1], sms[2]);
      else apiOutput.push(mask(line));
    },
  );
  const apiUrl = `http://127.0.0.1:${apiPort}/api/v1`;
  await waitFor(`${apiUrl}/health/live`, 'API');

  const siteEnv = {};
  for (const [name, dir] of Object.entries(APPS)) {
    const port = await freePort();
    const origin = `https://localhost:${port}`;
    const secret = randomBytes(32).toString('hex');
    start(
      `${name} site`,
      process.execPath,
      [
        join(WEB, 'node_modules', 'next', 'dist', 'bin', 'next'),
        'start',
        '-p',
        String(port),
        '-H',
        '127.0.0.1',
      ],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'production',
          API_INTERNAL_URL: apiUrl,
          // Served over plain http on 127.0.0.1; production settings (https origin, Secure __Host-
          // cookies) stay on, and the tests send the matching Origin header.
          APP_ORIGIN: origin,
          SESSION_COOKIE_SECRET: secret,
          NEXT_TELEMETRY_DISABLED: '1',
        },
      },
      (line) => apiOutput.push(`[${name}] ${mask(line)}`),
    );
    const url = `http://127.0.0.1:${port}`;
    await waitFor(`${url}/sign-in`, `${name} site`);
    const key = name.toUpperCase();
    Object.assign(siteEnv, {
      [`E2E_${key}_URL`]: url,
      [`E2E_${key}_ORIGIN`]: origin,
      [`E2E_${key}_SECRET`]: secret,
    });
  }

  let exitCode = 0;
  for (const dir of Object.values(APPS)) {
    const code = await runTests(dir, {
      ...siteEnv,
      E2E_API_URL: apiUrl,
      E2E_GEOGRAPHY: JSON.stringify(geography),
      E2E_STAFF: JSON.stringify(staff),
    });
    if (code !== 0) exitCode = code;
  }
  if (exitCode !== 0) {
    process.stderr.write('\n[e2e] API and site output (numbers masked):\n');
    process.stderr.write(apiOutput.slice(-80).join('\n') + '\n');
  }
  return exitCode;
}

/** Runs one app's e2e tests in a child process that asks this one for sign-in codes over IPC. */
async function runTests(cwd, env) {
  const tests = spawn(
    process.execPath,
    [
      '--import',
      '@gp/config/test/register',
      '--test',
      '--test-isolation=none',
      '--test-concurrency=1',
      'e2e/*.e2e.test.ts',
    ],
    { cwd, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ...env } },
  );
  children.push(tests);
  tests.on('message', (message) => {
    if (message && message.type === 'otp') {
      const code = codes.get(message.last4) ?? null;
      codes.delete(message.last4);
      tests.send({ type: 'otp', id: message.id, code });
    }
  });
  return new Promise((done) => tests.on('exit', (code) => done(code ?? 1)));
}

async function cleanup() {
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 500));
  if (services) await services.stop().catch(() => {});
  if (apiCwd) rmSync(apiCwd, { recursive: true, force: true });
}

let code = 1;
try {
  code = await main();
} catch (error) {
  process.stderr.write(`[e2e] ${error instanceof Error ? error.message : String(error)}\n`);
  if (apiOutput.length) process.stderr.write(apiOutput.slice(-80).join('\n') + '\n');
} finally {
  await cleanup();
}
process.exit(code);
