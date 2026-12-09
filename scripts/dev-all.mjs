// Starts the whole local development stack with one command, in order:
//
//   0. PostgreSQL              brew services start postgresql@15 (the persistent PostgreSQL 15 at
//                              127.0.0.1:5433; skipped when it is already running), then waits until the
//                              database named by DATABASE_URL in server/.env accepts that login and is
//                              UTF8. There is no fallback to a temporary database: startup stops instead.
//   1. Redis                   server: npm run services:redis        (in memory; discarded on exit)
//   2. database migrations     server: npm run prisma:migrate:deploy (prisma migrate deploy: applies
//                                                                     pending migrations, never resets)
//   3. NestJS API              server: npm run start:dev             (waits for /api/v1/health/ready)
//   4. Admin + Public websites web:    npm run dev:admin / dev:public
//
// Ctrl+C here, or `npm run dev:stop` in another terminal, stops everything in reverse order (websites,
// API, Redis, then brew services stop postgresql@15). PostgreSQL is a MACHINE-LEVEL service: stopping it
// affects every other program using it; its data is never touched. If any step fails or any process
// exits on its own, the rest (PostgreSQL included) is stopped and the exit code is 1. What is running is
// recorded in pc/.dev/dev-all.json (see dev-state.mjs) for dev:stop; the record is removed once
// everything has stopped. The API, migrations and npm run dev:make-admin all read the same
// DATABASE_URL from server/.env; only its host, port and database name are ever printed.
//
// Usage (from pc/): npm run dev:all        macOS / Linux only (uses process groups).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import {
  POSTGRES,
  POSTGRES_LOG,
  readState,
  removeState,
  SERVICES,
  startPostgres,
  startTimeOf,
  stopPostgres,
  writeState,
} from './dev-state.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SERVER = join(ROOT, 'server');
const WEB = join(ROOT, 'web');

const PORTS = { api: 3000, admin: 3001, public: 3002, redis: 6379 };
const URLS = {
  api: `http://localhost:${PORTS.api}/api/v1`,
  admin: `http://localhost:${PORTS.admin}`,
  public: `http://localhost:${PORTS.public}`,
};
const TIMEOUTS = { postgres: 60_000, services: 120_000, api: 180_000, web: 120_000 };
const POSTGRES_NOT_RUNNING = `PostgreSQL did not accept connections within ${TIMEOUTS.postgres / 1000} s of brew services start ${POSTGRES.service} (log: ${POSTGRES_LOG})`;
/** How long each stop step may take before the process group is killed. */
const GRACE_MS = { web: 10_000, api: 10_000, services: 20_000 };

const COLORS = { dev: 'bold', postgres: 'white', redis: 'blue', migrate: 'magenta', api: 'green', admin: 'cyan', public: 'yellow' };
const tty = process.stdout.isTTY === true;
const paint = (format, text) => (tty ? styleText(format, text, { validateStream: false }) : text);
const label = (name) => paint(COLORS[name] ?? 'bold', `[${name}]`.padEnd(10));

/** Hides credentials in connection strings (scheme://user:password@host -> scheme://***@host). */
const mask = (line) => line.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@');

function say(message) {
  process.stdout.write(`${label('dev')}${message}\n`);
}
function fail(message) {
  process.stderr.write(`${label('dev')}${paint('red', `✖ ${message}`)}\n`);
}
/** Log callbacks for the PostgreSQL helpers in dev-state.mjs; brew's own output is labelled [postgres]. */
const postgresLog = {
  say,
  ok: (message) => say(paint('green', `✔ ${message}`)),
  warn: (message) => say(paint('yellow', `! ${message}`)),
  fail,
  output: (line) => process.stdout.write(`${label('postgres')}${mask(line)}\n`),
};

// ---------------------------------------------------------------------------------------------------
// Child processes

/** The record read by dev-stop.mjs (written once the preflight checks pass). */
let state = null;
function record(name, pid) {
  if (!state || pid === undefined) return;
  state.services[name] = { pid, startedAt: startTimeOf(pid) };
  writeState(state);
}

/** @type {Map<string, { child: import('node:child_process').ChildProcess, recent: string[], exited: boolean, code: number | null, signal: string | null, expectedExit: boolean, exitPromise: Promise<void> }>} */
const running = new Map();
let shuttingDown = false;
/** Set once startup reaches PostgreSQL; from then on every shutdown also stops it. */
let postgresTouched = false;
/** The `brew services start` in progress, if any: shutdown waits for it before stopping PostgreSQL. */
let postgresStarting = null;

/** Environment for the children: settings that would override server/.env or the fixed ports are removed. */
function childEnv() {
  const env = { ...process.env, FORCE_COLOR: tty ? '1' : '0' };
  for (const key of ['NODE_ENV', 'PORT', 'DATABASE_URL', 'REDIS_URL']) delete env[key];
  return env;
}

function start(name, cwd, args, { onLine } = {}) {
  const child = spawn('npm', args, {
    cwd,
    env: childEnv(),
    // Own process group: the terminal's Ctrl+C reaches only this script, which then stops the
    // children in order, and a whole tree (npm -> sh -> node -> postgres) can be stopped at once.
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const entry = {
    child,
    recent: [],
    exited: false,
    code: null,
    signal: null,
    expectedExit: false,
    exitPromise: null,
  };
  entry.exitPromise = new Promise((done) => {
    child.on('exit', (code, signal) => {
      entry.exited = true;
      entry.code = code;
      entry.signal = signal;
      done();
    });
    child.on('error', (error) => {
      entry.exited = true;
      fail(`${name} could not start: ${error.message}`);
      done();
    });
  });
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        emit(name, entry, buffer.slice(0, newline), onLine);
        buffer = buffer.slice(newline + 1);
      }
    });
    stream.on('end', () => {
      if (buffer) emit(name, entry, buffer, onLine);
      buffer = '';
    });
  }
  running.set(name, entry);
  record(name, child.pid);
  return entry;
}

function emit(name, entry, raw, onLine) {
  const line = mask(raw.replace(/\r$/, ''));
  entry.recent.push(line);
  if (entry.recent.length > 20) entry.recent.shift();
  process.stdout.write(`${label(name)}${line}\n`);
  onLine?.(line);
}

/** Sends a signal to a child (or, with group, its whole process group); ignores ones already gone. */
function signal(entry, sig, group = false) {
  if (entry.exited || entry.child.pid === undefined) return;
  try {
    process.kill(group ? -entry.child.pid : entry.child.pid, sig);
  } catch {
    // Already exited.
  }
}

/**
 * A referenced timer on purpose: while startup waits for a service whose process has already exited, it
 * is the only thing keeping Node.js running. (Unref'd, Node.js exited with code 0 right there, skipping
 * the error report and the cleanup.) The script always ends through process.exit().
 */
function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * Stops one child: `first` goes to npm, which passes it on to the script. Whatever is still running
 * after the grace period gets SIGTERM, then SIGKILL, for the whole process group.
 */
async function stop(name, first, graceMs) {
  const entry = running.get(name);
  if (!entry) return;
  const wasRunning = !entry.exited;
  entry.expectedExit = true;
  if (!entry.exited) {
    signal(entry, first);
    await Promise.race([entry.exitPromise, delay(graceMs)]);
  }
  signal(entry, 'SIGTERM', true);
  await Promise.race([entry.exitPromise, delay(3_000)]);
  // Anything left in the group (for example a watcher's child) is killed.
  signal(entry, 'SIGKILL', true);
  try {
    process.kill(-entry.child.pid, 'SIGKILL');
  } catch {
    // The group is empty.
  }
  if (wasRunning) say(`✔ ${SERVICES.find((s) => s.name === name)?.title ?? name} stopped.`);
}

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  say(
    postgresTouched
      ? 'Stopping: websites, then API, then Redis, then PostgreSQL …'
      : 'Stopping: websites, then API, then Redis …',
  );
  try {
    await Promise.all([stop('admin', 'SIGTERM', GRACE_MS.web), stop('public', 'SIGTERM', GRACE_MS.web)]);
    await stop('migrate', 'SIGTERM', GRACE_MS.api);
    await stop('api', 'SIGTERM', GRACE_MS.api);
    // SIGINT to the npm process only: local-services.mjs then stops Redis itself.
    await stop('redis', 'SIGINT', GRACE_MS.services);
  } catch (error) {
    exitCode = 1;
    fail(`Stopping the services failed: ${error?.message ?? error}`);
  }
  // Attempted even when a step above failed. PostgreSQL is a Homebrew service, never signalled here.
  let postgresOk = true;
  if (postgresTouched) {
    try {
      await postgresStarting;
      postgresOk = (await stopPostgres(postgresLog)).ok;
    } catch (error) {
      postgresOk = false;
      fail(`Stopping PostgreSQL failed: ${error?.message ?? error}`);
    }
    if (!postgresOk) {
      exitCode = 1;
      fail(`PostgreSQL may still be running: run npm run dev:stop, or brew services stop ${POSTGRES.service}.`);
    }
  }
  removeState(process.pid);
  const what = postgresTouched && postgresOk ? 'All services and PostgreSQL' : 'All services';
  say(exitCode === 0 ? `${what} stopped.` : `${what} stopped after the error above.`);
  process.exit(exitCode);
}

// One Ctrl+C arrives twice: from the terminal and again forwarded by `npm run`. Signals within a
// second of the first count as the same interrupt; a later one forces an immediate stop.
let firstInterruptAt = 0;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    const now = Date.now();
    if (firstInterruptAt !== 0 && now - firstInterruptAt < 1_000) return;
    if (firstInterruptAt !== 0) {
      fail('Second interrupt: killing everything now.');
      for (const entry of running.values()) signal(entry, 'SIGKILL', true);
      if (postgresTouched) {
        fail(`PostgreSQL was not stopped and may still be running: run npm run dev:stop (or brew services stop ${POSTGRES.service}).`);
      }
      process.exit(130);
    }
    firstInterruptAt = now;
    process.stdout.write('\n');
    void shutdown(0);
  });
}
// Last resort if this script dies unexpectedly: leave no children behind.
process.on('exit', () => {
  for (const entry of running.values()) signal(entry, 'SIGKILL', true);
  if (state) removeState(process.pid);
});

/** Reports a failed or unexpectedly exited service with its last log lines, then stops everything. */
async function abort(name, reason) {
  if (shuttingDown) return;
  fail(`${name}: ${reason}`);
  const entry = running.get(name);
  if (entry?.recent.length) {
    process.stderr.write(`${label('dev')}Last lines from ${name}:\n`);
    for (const line of entry.recent.slice(-15)) process.stderr.write(`${label('dev')}  ${line}\n`);
  }
  await shutdown(1);
}

/** After startup, any service that exits on its own takes the rest down with it. */
function watchForExit(name) {
  const entry = running.get(name);
  void entry.exitPromise.then(() => {
    if (!entry.expectedExit && !shuttingDown) {
      void abort(
        name,
        `exited unexpectedly (${entry.signal ? `signal ${entry.signal}` : `code ${entry.code}`})`,
      );
    }
  });
}

// ---------------------------------------------------------------------------------------------------
// Readiness checks

function portOpen(port, host = 'localhost') {
  return new Promise((done) => {
    const socket = connect({ port, host, autoSelectFamily: true });
    socket.setTimeout(1_000);
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      done(false);
    });
    socket.once('error', () => done(false));
  });
}

async function httpOk(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000), redirect: 'manual' });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/** Waits until check() is true; rejects if the service exits first or the timeout passes. */
async function waitUntil(name, check, timeoutMs, what) {
  const entry = running.get(name);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) throw new Error('shutting down');
    if (entry.exited) {
      throw new Error(
        `exited before ${what} (${entry.signal ? `signal ${entry.signal}` : `code ${entry.code}`})`,
      );
    }
    if (await check()) return;
    await delay(500);
  }
  throw new Error(`not ready after ${timeoutMs / 1000} s (${what})`);
}

// ---------------------------------------------------------------------------------------------------
// Checks before anything starts

function preflight() {
  const problems = [];
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 24) problems.push(`Node.js 24 or newer is required (found ${process.versions.node}).`);
  if (!existsSync(join(SERVER, 'node_modules'))) problems.push('Run `npm install` in server/ first.');
  if (!existsSync(join(WEB, 'node_modules'))) problems.push('Run `npm install` in web/ first.');

  const envFile = join(SERVER, '.env');
  if (!existsSync(envFile)) {
    problems.push('server/.env is missing: copy server/.env.example to server/.env and fill it in.');
  } else if (existsSync(join(SERVER, 'node_modules', 'dotenv'))) {
    // Only conclusions are printed, never the values.
    const dotenv = createRequire(join(SERVER, 'package.json'))('dotenv');
    const env = dotenv.parse(readFileSync(envFile));
    const local = (raw, port, scheme) => {
      try {
        const url = new URL(raw);
        return (
          url.protocol === `${scheme}:` &&
          ['localhost', '127.0.0.1'].includes(url.hostname) &&
          Number(url.port || port) === port
        );
      } catch {
        return false;
      }
    };
    const database = databaseTarget(env.DATABASE_URL);
    if (!database.ok) problems.push(database.problem);
    else target = database;
    if (!local(env.REDIS_URL, PORTS.redis, 'redis')) {
      problems.push(`server/.env REDIS_URL must point to the local Redis (127.0.0.1:${PORTS.redis}).`);
    }
    if (env.PORT !== undefined && Number(env.PORT) !== PORTS.api) {
      problems.push(`server/.env PORT must be ${PORTS.api}: the websites expect the API there.`);
    }
    if (env.NODE_ENV === 'production') problems.push('server/.env NODE_ENV must not be production.');
  }
  return problems;
}

/** Where DATABASE_URL points, without its user or password; only what dev:all accepts. */
let target = null;
function databaseTarget(raw) {
  const expected = `postgresql://<user>:<password>@${POSTGRES.host}:${POSTGRES.port}/<database>`;
  let url;
  try {
    url = new URL(raw ?? '');
  } catch {
    return { ok: false, problem: `server/.env DATABASE_URL is missing or not a URL; expected ${expected}.` };
  }
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) {
    return { ok: false, problem: `server/.env DATABASE_URL must be a PostgreSQL URL (${expected}).` };
  }
  if (url.hostname !== POSTGRES.host || Number(url.port) !== POSTGRES.port) {
    return {
      ok: false,
      problem:
        `server/.env DATABASE_URL must point to the persistent PostgreSQL at ${POSTGRES.host}:${POSTGRES.port} ` +
        `(found ${url.hostname || '?'}:${url.port || 'default port'}); refusing to use or migrate any other database.`,
    };
  }
  if (!name || name.includes('/')) {
    return { ok: false, problem: `server/.env DATABASE_URL must name the database (${expected}).` };
  }
  if (!url.username) {
    return { ok: false, problem: `server/.env DATABASE_URL must name the database role (${expected}).` };
  }
  return { ok: true, url: raw, host: url.hostname, port: Number(url.port), name };
}

/**
 * Connects to the persistent PostgreSQL with DATABASE_URL and checks it is the right database. Errors
 * are reported by kind (not running, unknown database, wrong password …), never with the URL.
 */
async function checkDatabase() {
  const pg = createRequire(join(SERVER, 'package.json'))('pg');
  const client = new pg.Client({ connectionString: target.url, connectionTimeoutMillis: 5_000 });
  client.on('error', () => {}); // reported through connect() / query() below
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT current_database() AS name, inet_server_port() AS port,
              current_setting('server_version') AS version,
              pg_encoding_to_char(d.encoding) AS encoding
         FROM pg_database d WHERE d.datname = current_database()`,
    );
    const row = rows[0];
    if (row.encoding !== 'UTF8') {
      return { ok: false, problem: `Database "${row.name}" is ${row.encoding}; the API needs a UTF8 database.` };
    }
    return { ok: true, version: row.version };
  } catch (error) {
    const code = error?.code;
    const where = `${target.host}:${target.port}`;
    if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH'].includes(code) || /timeout/i.test(String(error?.message))) {
      return { ok: false, retry: true, problem: `${POSTGRES_NOT_RUNNING}  (nothing accepts connections at ${where})` };
    }
    if (code === '3D000') {
      return {
        ok: false,
        problem: `Database "${target.name}" does not exist at ${where}. Create it (see server/README.md, Local PostgreSQL).`,
      };
    }
    if (code === '28P01' || code === '28000') {
      return {
        ok: false,
        problem: `PostgreSQL at ${where} refused the role and password in server/.env DATABASE_URL (authentication failed). Check DATABASE_URL.`,
      };
    }
    if (code === '57P03') {
      return { ok: false, retry: true, problem: `PostgreSQL at ${where} was still starting after ${TIMEOUTS.postgres / 1000} s.` };
    }
    return {
      ok: false,
      problem: `Could not use the database at ${where} (${code ?? 'error'}). Check that PostgreSQL 15 is running and server/.env DATABASE_URL.`,
    };
  } finally {
    await client.end().catch(() => {});
  }
}

function holder(port) {
  const result = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { encoding: 'utf8' });
  const pid = /^p(\d+)/m.exec(result.stdout ?? '')?.[1];
  const command = /^c(.+)$/m.exec(result.stdout ?? '')?.[1];
  return pid ? ` (held by ${command ?? 'a process'}, pid ${pid})` : '';
}

async function busyPorts() {
  const busy = [];
  for (const [name, port] of Object.entries(PORTS)) {
    if ((await portOpen(port, '127.0.0.1')) || (await portOpen(port, '::1'))) {
      busy.push(`port ${port} (${name}) is already in use${holder(port)}`);
    }
  }
  return busy;
}

// ---------------------------------------------------------------------------------------------------
// Startup

async function main() {
  const problems = preflight();
  const busy = await busyPorts();
  if (problems.length || busy.length) {
    for (const problem of [...problems, ...busy]) fail(problem);
    fail('Nothing was started.');
    process.exit(1);
  }
  // Ports are free, so a record left by an earlier run that was killed is stale: replace it.
  if (readState()) say('Replacing the record of an earlier run that did not stop cleanly.');
  state = {
    version: 1,
    root: ROOT,
    supervisor: { pid: process.pid, startedAt: startTimeOf(process.pid) },
    services: {},
  };
  writeState(state);

  // 0. The persistent PostgreSQL: started through Homebrew, then checked (no fallback). From here on any
  //    shutdown, including a failed startup, also stops it.
  postgresTouched = true;
  postgresStarting = startPostgres(postgresLog);
  let started;
  try {
    started = await postgresStarting;
  } catch (error) {
    started = { ok: false, problem: `Starting PostgreSQL failed: ${error?.message ?? error}` };
  }
  if (shuttingDown) return;
  if (!started.ok) return abort('postgres', started.problem);
  say(`Waiting for PostgreSQL at ${target.host}:${target.port}, database "${target.name}" …`);
  let database;
  const deadline = Date.now() + TIMEOUTS.postgres;
  for (;;) {
    database = await checkDatabase();
    if (shuttingDown) return;
    if (database.ok || !database.retry || Date.now() >= deadline) break;
    await delay(500);
  }
  if (!database.ok) return abort('postgres', database.problem);
  say(
    paint(
      'green',
      `✔ PostgreSQL ${database.version.split(' ')[0]} at ${target.host}:${target.port}, database "${target.name}" is ready (persistent).`,
    ),
  );

  // 1. Redis.
  say('Starting Redis (in memory) …');
  let redisReady = false;
  start('redis', SERVER, ['run', 'services:redis'], {
    onLine: (line) => {
      if (line.includes('Redis running')) redisReady = true;
    },
  });
  try {
    await waitUntil(
      'redis',
      async () => redisReady && (await portOpen(PORTS.redis, '127.0.0.1')),
      TIMEOUTS.services,
      'Redis was ready',
    );
  } catch (error) {
    return abort('redis', error.message);
  }
  watchForExit('redis');
  say(paint('green', `✔ Redis 127.0.0.1:${PORTS.redis} is ready.`));

  // 2. Migrations (must finish successfully before the API starts).
  say('Applying database migrations …');
  const migrate = start('migrate', SERVER, ['run', 'prisma:migrate:deploy']);
  await migrate.exitPromise;
  if (shuttingDown) return;
  if (migrate.code !== 0) {
    return abort(
      'migrate',
      `migrations failed (${migrate.signal ? `signal ${migrate.signal}` : `code ${migrate.code}`})`,
    );
  }
  migrate.expectedExit = true;
  say(paint('green', '✔ Migrations applied.'));

  // 3. API.
  say('Starting the API …');
  // `nest start --watch` keeps running when the application itself crashes ("The application exited
  // with code N. Waiting for file changes…"), so the crash is read from its output. During startup it
  // stops everything; afterwards it is only reported, because saving a fix restarts the API.
  let apiReady = false;
  let apiCrash = null;
  start('api', SERVER, ['run', 'start:dev'], {
    onLine: (line) => {
      const crash = /application exited with code (\d+)/i.exec(line);
      if (!crash) return;
      if (!apiReady) apiCrash = crash[1];
      else fail(`API crashed (code ${crash[1]}). Fix the error above and save: it restarts automatically.`);
    },
  });
  try {
    await waitUntil(
      'api',
      async () => {
        if (apiCrash !== null) throw new Error(`the application exited with code ${apiCrash} during startup`);
        return httpOk(`${URLS.api}/health/ready`);
      },
      TIMEOUTS.api,
      'its health check passed',
    );
    apiReady = true;
  } catch (error) {
    return abort('api', error.message);
  }
  watchForExit('api');
  say(paint('green', `✔ API is healthy at ${URLS.api}.`));

  // 4. Websites.
  say('Starting the Admin and Public websites …');
  start('admin', WEB, ['run', 'dev:admin']);
  start('public', WEB, ['run', 'dev:public']);
  try {
    await Promise.all([
      waitUntil(
        'admin',
        () => portOpen(PORTS.admin),
        TIMEOUTS.web,
        `port ${PORTS.admin} accepted connections`,
      ).catch((error) => {
        throw Object.assign(error, { service: 'admin' });
      }),
      waitUntil(
        'public',
        () => portOpen(PORTS.public),
        TIMEOUTS.web,
        `port ${PORTS.public} accepted connections`,
      ).catch((error) => {
        throw Object.assign(error, { service: 'public' });
      }),
    ]);
  } catch (error) {
    return abort(error.service ?? 'admin', error.message);
  }
  watchForExit('admin');
  watchForExit('public');

  const line = (name, url, note = '') => say(paint('green', `✔ ${name.padEnd(7)} ${url}${note}`));
  say('');
  say(paint('bold', 'Everything is running:'));
  line('API', URLS.api, `   (health: ${URLS.api}/health/ready)`);
  line('Admin', URLS.admin);
  line('Public', URLS.public);
  say(
    `  PostgreSQL ${target.host}:${target.port}/${target.name}: persistent data (Homebrew ${POSTGRES.service}; stopped again by Ctrl+C / dev:stop).`,
  );
  say(`  Redis 127.0.0.1:${PORTS.redis}: in memory, discarded on exit (sign-in codes, rate limits, caches).`);
  say('  Sign-in codes appear in the [api] log (console SMS driver). Press Ctrl+C (or run npm run dev:stop) to stop everything.');
  say('');
}

main().catch((error) => {
  fail(`Unexpected error: ${error?.stack ?? error}`);
  void shutdown(1);
});
