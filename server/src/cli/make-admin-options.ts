/**
 * Pure parts of `npm run dev:make-admin` (unit-tested without a database): argument parsing, identifier
 * recognition, the confirmation answer and the local-development guard.
 */
import { type Identifier } from '../modules/access/promote-super-admin.service';
import { normalizePhone } from '../modules/auth/phone';

export const USAGE = `Usage: npm run dev:make-admin -- <mobile number | username>

Makes an existing account a SUPER_ADMIN (national scope) of a local development system, so it can sign
in to the administration website (http://localhost:3001) through the official sign-in. The person must
have signed in once on the Public website or the app first; no account is ever created.

* No SUPER_ADMIN yet: the account given by mobile number becomes the first one (no confirmation).
* A SUPER_ADMIN already exists: the account (mobile number or username) is shown with a masked
  number, and is promoted only after you type "yes". Existing roles are kept. Running it again for a
  SUPER_ADMIN changes nothing.

Only for local development: refuses NODE_ENV=production and any database or Redis that is not on
this computer. Every other role (PANCHAYAT_ADMIN, TALATI, SARPANCH ...) is assigned by an
administrator on the administration website, where the normal permission checks apply.`;

export type MakeAdminArgs =
  { kind: 'help' } | { kind: 'run'; identifier: string } | { kind: 'error'; message: string };

const SCOPE_FLAGS = new Set(['--role', '--panchayat', '--scope', '--state', '--district', '--taluka']);

export function parseMakeAdminArgs(argv: readonly string[]): MakeAdminArgs {
  if (argv.some((a) => a === '--help' || a === '-h')) return { kind: 'help' };
  const flag = argv.find((a) => a.startsWith('-'));
  if (flag) {
    const name = flag.split('=')[0];
    if (SCOPE_FLAGS.has(name)) {
      return {
        kind: 'error',
        message:
          `${name} is not accepted: this command only assigns SUPER_ADMIN, which is held at national ` +
          'scope. Panchayat roles (PANCHAYAT_ADMIN, TALATI ...) need an explicit Panchayat and a granting ' +
          'administrator, so the SUPER_ADMIN assigns them on the administration website.',
      };
    }
    return { kind: 'error', message: `Unknown option ${name}` };
  }
  if (argv.length !== 1) {
    return {
      kind: 'error',
      message:
        argv.length === 0
          ? 'Give one mobile number or username'
          : 'Give exactly one mobile number or username',
    };
  }
  return { kind: 'run', identifier: argv[0] };
}

/** Same form as the database CHECK users_username_check (username_is_valid). */
const USERNAME = /^[a-z][a-z0-9._]{2,28}[a-z0-9]$/;

/**
 * A username starts with a letter; a mobile number never contains one. So an input is a username when
 * it starts with a letter and a mobile number otherwise; it can never be both. Usernames are normalized
 * as they are stored (NFKC, trimmed, lower case); numbers as everywhere else (E.164, Indian by default).
 */
export function parseIdentifier(raw: string): Identifier {
  const text = raw.normalize('NFKC').trim();
  if (/^\p{L}/u.test(text)) {
    const username = text.toLowerCase();
    const valid = USERNAME.test(username) && !username.includes('..') && !username.includes('__');
    return valid ? { kind: 'username', username } : { kind: 'invalid' };
  }
  const phone = normalizePhone(text);
  return phone ? { kind: 'phone', phone } : { kind: 'invalid' };
}

/** Only an explicit "yes" confirms; anything else, including no answer, cancels. */
export function isConfirmed(answer: string | null | undefined): boolean {
  return (answer ?? '').trim().toLowerCase() === 'yes';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isLocalUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(value).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Why the command must not run in this environment, or null when it may. Local development only:
 * NODE_ENV development (or test, for the automated tests), and PostgreSQL and Redis on this computer.
 * There is deliberately no override: a production system gets its first administrator through the
 * database operator's documented procedure, never through an application command.
 */
export function bootstrapRefusal(env: {
  NODE_ENV?: string;
  DATABASE_URL?: string;
  REDIS_URL?: string;
}): string | null {
  const nodeEnv = env.NODE_ENV ?? 'development';
  if (nodeEnv !== 'development' && nodeEnv !== 'test') {
    return `NODE_ENV is ${nodeEnv}; this command only runs in local development`;
  }
  if (!isLocalUrl(env.DATABASE_URL)) return 'DATABASE_URL does not point to this computer (localhost)';
  if (!isLocalUrl(env.REDIS_URL)) return 'REDIS_URL does not point to this computer (localhost)';
  return null;
}
