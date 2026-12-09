// Shared by dev-all.mjs and dev-stop.mjs: the record of what `npm run dev:all` started.
//
// pc/.dev/dev-all.json holds the supervisor's pid and, per service, the pid of the process-group leader
// (the `npm run …` process, started with its own group). Every pid is stored with its start time, so a
// pid that the system has since given to an unrelated process is never mistaken for ours.
import { spawnSync } from 'node:child_process';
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
  // SIGINT to the npm process only: local-services.mjs stops Redis itself. PostgreSQL (Homebrew) is
  // not started by dev:all, so it is never in this list and never signalled.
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
