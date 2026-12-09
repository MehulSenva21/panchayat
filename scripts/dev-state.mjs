// Shared by dev-all.mjs and dev-stop.mjs: the record of what `npm run dev:all` started, and starting /
// stopping the Homebrew PostgreSQL service (postgresql@15) that both scripts manage.
//
// pc/.dev/dev-all.json holds the supervisor's pid and, per service, the pid of the process-group leader
// (the `npm run …` process, started with its own group). Every pid is stored with its start time, so a
// pid that the system has since given to an unrelated process is never mistaken for ours.
import { spawn, spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const STATE_DIR = join(ROOT, '.dev');
export const STATE_FILE = join(STATE_DIR, 'dev-all.json');
export const STOP_LOCK = join(STATE_DIR, 'dev-stop.lock');

/** Order and wording used by both scripts. `first` is the signal the service's own shutdown expects. */
export const SERVICES = [
  { name: 'admin', title: 'Admin website', first: 'SIGTERM', graceMs: 10_000, stage: 1 },
  { name: 'public', title: 'Public website', first: 'SIGTERM', graceMs: 10_000, stage: 1 },
  { name: 'migrate', title: 'Database migrations', first: 'SIGTERM', graceMs: 10_000, stage: 2 },
  { name: 'api', title: 'API', first: 'SIGTERM', graceMs: 10_000, stage: 3 },
  // SIGINT to the npm process only: local-services.mjs stops Redis itself. PostgreSQL is not a process
  // of dev:all: it is a Homebrew service, started and stopped only through `brew services` (below).
  { name: 'redis', title: 'Redis', first: 'SIGINT', graceMs: 20_000, stage: 4 },
];

/** Start time of a live process as the system reports it, or null when there is no such process. */
export function startTimeOf(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const result = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' });
  const value = result.status === 0 ? result.stdout.trim() : '';
  return value || null;
}

/** True when `pid` is still the very process that was recorded (same pid and start time). */
export function isSameProcess(record) {
  return record?.startedAt != null && startTimeOf(record.pid) === record.startedAt;
}

/** True while any process is left in the process group `pgid`. */
export function groupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function readState() {
  try {
    const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    return state?.version === 1 && state.root === ROOT ? state : null;
  } catch {
    return null;
  }
}

/** Atomic write (temporary file + rename), readable only by this user. */
export function writeState(state) {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const temporary = `${STATE_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, STATE_FILE);
}

/** Removes the record, but only if it still describes the given supervisor. */
export function removeState(supervisorPid) {
  const state = readState();
  if (state && state.supervisor?.pid !== supervisorPid) return;
  rmSync(STATE_FILE, { force: true });
}

// ---------------------------------------------------------------------------------------------------
// PostgreSQL: the Homebrew service postgresql@15 (a machine-level service: stopping it affects every
// program using it). It is only ever started or stopped with `brew services`; its process is never
// signalled here and its data directory is never touched.

export const POSTGRES = { host: '127.0.0.1', port: 5433, service: 'postgresql@15' };
export const POSTGRES_LOG = '/opt/homebrew/var/log/postgresql@15.log';
/** How long `brew services start|stop` may take, and how long PostgreSQL may take to close its port. */
const BREW_TIMEOUT_MS = 60_000;
const PORT_CLOSE_TIMEOUT_MS = 30_000;

/** A timer that keeps Node.js running (an unref'd one would let the process exit mid-wait). */
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** True when something accepts TCP connections on the PostgreSQL port. */
export function postgresListening() {
  return new Promise((done) => {
    const socket = connect({ port: POSTGRES.port, host: POSTGRES.host });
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

/**
 * Runs `brew <args>` and resolves with its exit code and output lines (each also passed to onLine).
 * Own process group, so a Ctrl+C in the terminal does not interrupt brew half-way; the caller decides.
 * code is null when brew is missing, timed out or was killed.
 */
export function brew(args, { onLine, timeoutMs = BREW_TIMEOUT_MS } = {}) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn('brew', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      done({ code: null, lines: [], error: error.message });
      return;
    }
    const lines = [];
    let buffer = '';
    const take = (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.trim()) {
          lines.push(line);
          onLine?.(line);
        }
      }
    };
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', take);
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }, timeoutMs);
    timer.unref();
    child.on('error', (error) => {
      clearTimeout(timer);
      done({ code: null, lines, error: error.code === 'ENOENT' ? 'Homebrew (brew) is not installed or not on PATH' : error.message });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (buffer.trim()) {
        lines.push(buffer.trim());
        onLine?.(buffer.trim());
      }
      done({ code, lines, error: signal ? `brew was stopped (${signal}) after ${timeoutMs / 1000} s` : null });
    });
  });
}

/** True when the `brew` command can be run. */
export async function brewAvailable() {
  const result = await brew(['--version'], { timeoutMs: 15_000 });
  return result.code === 0;
}

/** `brew services info postgresql@15 --json`: { running, loaded }, or null if it cannot be read. */
export async function postgresServiceInfo() {
  const result = await brew(['services', 'info', POSTGRES.service, '--json'], { timeoutMs: 30_000 });
  if (result.code !== 0) return null;
  try {
    const info = JSON.parse(result.lines.join('\n'));
    const entry = Array.isArray(info) ? info[0] : info;
    return { running: entry?.running === true, loaded: entry?.loaded === true };
  } catch {
    return null;
  }
}

/**
 * Starts the Homebrew service unless PostgreSQL is already up. Resolves { ok, how, problem }:
 * how = 'started' | 'already-running' | 'outside-homebrew'. Does not wait for readiness.
 */
export async function startPostgres(log) {
  if (!(await brewAvailable())) {
    return { ok: false, problem: 'Homebrew (brew) is not installed or not on PATH: it is needed to start PostgreSQL.' };
  }
  const info = await postgresServiceInfo();
  const listening = await postgresListening();
  if (listening && info && !info.running) {
    log.warn(
      `Something already listens on ${POSTGRES.host}:${POSTGRES.port} but the Homebrew service ${POSTGRES.service} is not running: using it as it is (not started by brew).`,
    );
    return { ok: true, how: 'outside-homebrew' };
  }
  if (info?.running) {
    log.say(`PostgreSQL (${POSTGRES.service}) is already running under Homebrew.`);
    return { ok: true, how: 'already-running' };
  }
  log.say(`Starting PostgreSQL: brew services start ${POSTGRES.service} …`);
  const result = await brew(['services', 'start', POSTGRES.service], { onLine: log.output });
  if (result.code !== 0) {
    return {
      ok: false,
      problem: `brew services start ${POSTGRES.service} failed (${result.error ?? `exit code ${result.code}`}). Log: ${POSTGRES_LOG}`,
    };
  }
  return { ok: true, how: 'started' };
}

/**
 * Stops the Homebrew service and confirms the port has closed. Resolves { ok, how }:
 * how = 'stopped' | 'already-stopped' | 'outside-homebrew' | 'failed'. Never signals a process itself.
 */
export async function stopPostgres(log) {
  const listening = await postgresListening();
  if (!(await brewAvailable())) {
    if (!listening) {
      log.ok('PostgreSQL is already stopped.');
      return { ok: true, how: 'already-stopped' };
    }
    log.fail('Homebrew (brew) is not installed or not on PATH: PostgreSQL could not be stopped.');
    return { ok: false, how: 'failed' };
  }
  const info = await postgresServiceInfo();
  if (!listening && info && !info.running && !info.loaded) {
    log.ok('PostgreSQL is already stopped.');
    return { ok: true, how: 'already-stopped' };
  }
  if (listening && info && !info.running && !info.loaded) {
    log.warn(
      `PostgreSQL at ${POSTGRES.host}:${POSTGRES.port} was not started by Homebrew, so brew cannot stop it; left running (stop it the way it was started).`,
    );
    return { ok: true, how: 'outside-homebrew' };
  }
  log.say(
    `Stopping PostgreSQL: brew services stop ${POSTGRES.service} (a machine-level service: other programs using it lose their connection) …`,
  );
  const result = await brew(['services', 'stop', POSTGRES.service], { onLine: log.output });
  if (result.code !== 0) {
    log.fail(`brew services stop ${POSTGRES.service} failed (${result.error ?? `exit code ${result.code}`}). Log: ${POSTGRES_LOG}`);
    return { ok: false, how: 'failed' };
  }
  const deadline = Date.now() + PORT_CLOSE_TIMEOUT_MS;
  while (Date.now() < deadline && (await postgresListening())) await pause(500);
  if (await postgresListening()) {
    log.fail(
      `PostgreSQL still accepts connections on ${POSTGRES.host}:${POSTGRES.port} ${PORT_CLOSE_TIMEOUT_MS / 1000} s after brew services stop. Log: ${POSTGRES_LOG}`,
    );
    return { ok: false, how: 'failed' };
  }
  log.ok(`PostgreSQL stopped (${POSTGRES.host}:${POSTGRES.port} closed; its data is kept).`);
  return { ok: true, how: 'stopped' };
}
