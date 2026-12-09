// Stops everything `npm run dev:all` started, from any terminal:  npm run dev:stop   (from pc/)
//
// 1. Reads pc/.dev/dev-all.json (written by dev-all.mjs). Only processes recorded there are touched,
//    and only after checking that each is still the same process (pid + start time): no other Node.js,
//    PostgreSQL, Redis or Next.js process is ever signalled, even if it uses the same ports.
// 2. Asks the dev:all supervisor to stop (SIGTERM). It runs its normal shutdown, the same as Ctrl+C:
//    websites, then API, then Redis. This script reports each service as it goes.
// 3. Only if the supervisor is gone or does not finish in time, stops the recorded process groups
//    itself in the same order with the same signals, and forces (SIGKILL) only what is still running
//    after the grace period.
//
// Safe to run again and when nothing is running. Data: PostgreSQL is the persistent Homebrew server
// (127.0.0.1:5433), which dev:all never starts, so it is never stopped here and its data is never
// touched (stop it yourself with `brew services stop postgresql@15`). Redis runs in memory: its
// contents (sign-in codes, rate limits, caches) are discarded when it stops.
import { openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { spawnSync } from 'node:child_process';
import { styleText } from 'node:util';
import {
  groupAlive,
  isSameProcess,
  readState,
  removeState,
  SERVICES,
  startTimeOf,
  STOP_LOCK,
} from './dev-state.mjs';

const PORTS = { API: 3000, 'Admin website': 3001, 'Public website': 3002, Redis: 6379 };
/** The persistent PostgreSQL: reported, never stopped. */
const POSTGRES_PORT = 5433;
/** The supervisor's own shutdown takes at most about 10 + 10 + 10 + 20 s plus 3 s per step. */
const SUPERVISOR_TIMEOUT_MS = 75_000;

const tty = process.stdout.isTTY === true;
const paint = (format, text) => (tty ? styleText(format, text, { validateStream: false }) : text);
const say = (message) => process.stdout.write(`${paint('bold', '[dev:stop]')} ${message}\n`);
const ok = (message) => say(paint('green', `✔ ${message}`));
const warn = (message) => say(paint('yellow', `! ${message}`));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * A recorded service group that is still ours: its leader is the recorded process, or the leader has
 * exited but processes remain in its group (a group id cannot be reused while the group exists).
 */
function ours(record) {
  if (!record?.pid) return false;
  if (isSameProcess(record)) return true;
  return startTimeOf(record.pid) === null && groupAlive(record.pid);
}

function send(pid, sig) {
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await delay(250);
  }
  return check();
}

function portOpen(port, host) {
  return new Promise((done) => {
    const socket = connect({ port, host });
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

function holder(port) {
  const result = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { encoding: 'utf8' });
  const pid = /^p(\d+)/m.exec(result.stdout ?? '')?.[1];
  const command = /^c(.+)$/m.exec(result.stdout ?? '')?.[1];
  return pid ? `${command ?? 'a process'}, pid ${pid}` : 'unknown process';
}

/** Ports of the stack that something else still listens on: reported, never touched. */
async function reportForeignPorts() {
  for (const [name, port] of Object.entries(PORTS)) {
    if ((await portOpen(port, '127.0.0.1')) || (await portOpen(port, '::1'))) {
      warn(`Port ${port} (${name}) is in use by ${holder(port)}: not recorded by npm run dev:all, so left running.`);
    }
  }
  say(
    (await portOpen(POSTGRES_PORT, '127.0.0.1'))
      ? `PostgreSQL 127.0.0.1:${POSTGRES_PORT} keeps running with its data (managed by Homebrew, not by dev:all).`
      : `PostgreSQL 127.0.0.1:${POSTGRES_PORT} is not running (start it: brew services start postgresql@15).`,
  );
}

/** Stops one recorded group directly (fallback): the service's own signal, then SIGTERM, then SIGKILL. */
async function stopGroup(service, record) {
  if (!ours(record)) return false;
  say(`Stopping ${service.title} …`);
  if (isSameProcess(record)) send(record.pid, service.first);
  if (!(await waitFor(() => !groupAlive(record.pid), service.graceMs))) {
    send(-record.pid, 'SIGTERM');
    if (!(await waitFor(() => !groupAlive(record.pid), 3_000))) {
      warn(`${service.title} did not stop in time: forcing it.`);
      send(-record.pid, 'SIGKILL');
      await waitFor(() => !groupAlive(record.pid), 3_000);
    }
  }
  if (groupAlive(record.pid)) {
    warn(`${service.title} could not be stopped (process group ${record.pid}).`);
    return true;
  }
  ok(`${service.title} stopped.`);
  return true;
}

/** One dev:stop at a time; a second one waits for the first instead of signalling again. */
function takeLock() {
  try {
    const fd = openSync(STOP_LOCK, 'wx', 0o600);
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch {
    let holderPid = NaN;
    try {
      holderPid = Number(readFileSync(STOP_LOCK, 'utf8').trim());
    } catch {
      // Removed meanwhile by the other dev:stop.
    }
    if (Number.isInteger(holderPid) && holderPid > 1 && send(holderPid, 0)) return false;
    rmSync(STOP_LOCK, { force: true }); // left by a dev:stop that was killed
    return takeLock();
  }
}

async function main() {
  const state = readState();
  if (!state) {
    say('Nothing to stop: no services started by npm run dev:all are recorded.');
    await reportForeignPorts();
    return 0;
  }

  if (!takeLock()) {
    say('Another npm run dev:stop is already stopping the services; waiting for it …');
    await waitFor(() => readState() === null, SUPERVISOR_TIMEOUT_MS + 60_000);
    say(readState() === null ? 'Done.' : 'Still running: run npm run dev:stop again.');
    return readState() === null ? 0 : 1;
  }

  try {
    const recorded = SERVICES.map((service) => ({ service, record: state.services?.[service.name] }));
    const alive = new Set(recorded.filter(({ record }) => ours(record)).map(({ service }) => service.name));
    const supervisor = isSameProcess(state.supervisor) ? state.supervisor : null;

    if (!supervisor && alive.size === 0) {
      say('Already stopped (removing the record of the earlier run).');
      removeState(state.supervisor?.pid);
      await reportForeignPorts();
      return 0;
    }

    if (supervisor) {
      say(`Asking npm run dev:all (pid ${supervisor.pid}) to stop: websites, then API, then Redis …`);
      send(supervisor.pid, 'SIGTERM');
      // Report each service as its process group empties, in the order dev:all stops them.
      const reported = new Set();
      const finished = await waitFor(() => {
        for (const { service, record } of recorded) {
          if (alive.has(service.name) && !reported.has(service.name) && !groupAlive(record.pid)) {
            reported.add(service.name);
            ok(`${service.title} stopped.`);
          }
        }
        return !isSameProcess(supervisor);
      }, SUPERVISOR_TIMEOUT_MS);
      for (const { service, record } of recorded) {
        if (alive.has(service.name) && !reported.has(service.name) && !groupAlive(record.pid)) {
          ok(`${service.title} stopped.`);
        }
      }
      if (!finished) warn(`npm run dev:all did not finish stopping within ${SUPERVISOR_TIMEOUT_MS / 1000} s.`);
    } else {
      warn('The npm run dev:all process is no longer running; stopping its services directly.');
    }

    // Fallback for anything still running (supervisor gone, stuck, or a process that ignored it).
    for (const stage of [1, 2, 3, 4]) {
      await Promise.all(
        recorded
          .filter(({ service }) => service.stage === stage)
          .map(({ service, record }) => stopGroup(service, record)),
      );
    }
    if (isSameProcess(supervisor)) {
      warn('Stopping the npm run dev:all process itself.');
      send(supervisor.pid, 'SIGKILL');
    }

    const left = recorded.filter(({ record }) => ours(record)).map(({ service }) => service.title);
    if (left.length > 0) {
      warn(`Still running: ${left.join(', ')}. Run npm run dev:stop again.`);
      return 1;
    }
    removeState(state.supervisor?.pid);
    ok('All services stopped.');
    await reportForeignPorts();
    return 0;
  } finally {
    rmSync(STOP_LOCK, { force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`[dev:stop] Unexpected error: ${error?.stack ?? error}\n`);
    process.exit(1);
  },
);
