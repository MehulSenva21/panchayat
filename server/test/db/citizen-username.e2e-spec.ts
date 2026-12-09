import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/**
 * Citizen authentication Phase 2 (schema only): usernames, passwords and permanent username
 * reservations, against the embedded PostgreSQL started by test/support/global-setup.mjs.
 *
 * A throw-away database receives every earlier migration, then accounts, sessions, consents and audit
 * entries like the ones in the development database, then the Phase 2 migration, exactly as
 * `prisma migrate deploy` applies them (one file = one transaction). Writes run in autocommit, so the
 * deferred reservation check runs at every commit as it would in the API.
 */
const MIGRATIONS = join(__dirname, '..', '..', 'prisma', 'migrations');
const PHASE2 = '20261219000000_citizen_username_password';
const folders = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const sqlOf = (folder: string) => readFileSync(join(MIGRATIONS, folder, 'migration.sql'), 'utf8');

const HASH = `$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$${'A'.repeat(43)}`;
const SUPER_ADMIN = '01a00000-0000-7000-8000-000000000001';
const OFFICIAL = '01a00000-0000-7000-8000-000000000002';

function urlFor(database: string): string {
  const url = new URL(process.env.DATABASE_URL as string);
  url.pathname = `/${database}`;
  return url.toString();
}

describe('Citizen usernames, passwords and username reservations: Phase 2 schema (e2e)', () => {
  const name = `phase2_test_${process.pid}`;
  let db: Client;
  let other: Client;
  let phoneCounter = 0;
  const before: Record<string, unknown> = {};

  /** Runs one statement in its own transaction; returns null on success or the error message. */
  async function attempt(sql: string, params: unknown[] = [], client: Client = db): Promise<string | null> {
    try {
      await client.query(sql, params);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }
  const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await db.query<T>(sql, params)).rows[0];
  const newPhone = () => `+9198${String(++phoneCounter).padStart(8, '0')}`;
  /** Inserts a live account; returns its id. */
  const addUser = async (username: string | null = null) =>
    (
      await one<{ id: string }>(
        `INSERT INTO users (id, phone, username, "updatedAt") VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
        [newPhone(), username],
      )
    ).id;
  const register = (username: string) =>
    attempt(
      `INSERT INTO users (id, phone, username, "updatedAt") VALUES (gen_random_uuid(), $1, $2, now())`,
      [newPhone(), username],
    );
  const setUsername = (id: string, username: string | null) =>
    attempt(`UPDATE users SET username = $2 WHERE id = $1`, [id, username]);
  const addPassword = (userId: string, hash = HASH) =>
    attempt(
      `INSERT INTO user_passwords (id, "userId", "passwordHash", "updatedAt") VALUES (gen_random_uuid(), $1, $2, now())`,
      [userId, hash],
    );
  const reserve = (username: string, reason: 'SYSTEM' | 'ACCOUNT_ERASED', client: Client = db) =>
    attempt(
      `INSERT INTO username_reservations (id, "normalizedUsername", reason) VALUES (gen_random_uuid(), $1, $2)`,
      [username, reason],
      client,
    );
  /** What the Phase 3 erasure service will do, in one transaction (only the username part is tested). */
  async function eraseWithReservation(id: string, username: string): Promise<string | null> {
    await db.query('BEGIN');
    try {
      await db.query(
        `INSERT INTO username_reservations (id, "normalizedUsername", reason) VALUES (gen_random_uuid(), $1, 'ACCOUNT_ERASED')`,
        [username],
      );
      await db.query(`DELETE FROM user_passwords WHERE "userId" = $1`, [id]);
      await db.query(
        `UPDATE users SET username = NULL, status = 'DELETED', "deletedAt" = now(),
                phone = 'erased:' || replace(id::text, '-', ''), "phoneVerifiedAt" = NULL, "fullName" = NULL
          WHERE id = $1`,
        [id],
      );
      await db.query('COMMIT');
      return null;
    } catch (error) {
      await db.query('ROLLBACK');
      return (error as Error).message;
    }
  }

  const DIGESTS = {
    users: `SELECT count(*)::int AS n, md5(string_agg(md5((to_jsonb(u) - 'username')::text), '' ORDER BY id)) AS d FROM users u`,
    roleAssignments: `SELECT count(*)::int AS n, md5(string_agg(md5(r::text), '' ORDER BY id)) AS d FROM role_assignments r`,
    sessions: `SELECT count(*)::int AS n, md5(string_agg(md5(s::text), '' ORDER BY id)) AS d FROM sessions s`,
    consents: `SELECT count(*)::int AS n, md5(string_agg(md5(c::text), '' ORDER BY id)) AS d FROM consents c`,
    auditLogs: `SELECT count(*)::int AS n, md5(string_agg(md5(a::text), '' ORDER BY id)) AS d, audit_logs_verify_chain() AS broken FROM audit_logs a`,
    triggers: `SELECT count(*)::int AS n, md5(string_agg(c.relname || '.' || t.tgname || ':' || t.tgenabled::text, ',' ORDER BY c.relname, t.tgname)) AS d
                 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal`,
  };

  beforeAll(async () => {
    const admin = new Client({ connectionString: urlFor('postgres') });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0`);
    await admin.end();
    db = new Client({ connectionString: urlFor(name) });
    other = new Client({ connectionString: urlFor(name) });
    await db.connect();
    await other.connect();

    expect(folders[folders.length - 1]).toBe(PHASE2);
    for (const folder of folders.slice(0, -1)) await db.query(sqlOf(folder));

    // Existing data: a Super Admin and an official (no username, no password), their sessions,
    // consents and audit entries.
    await db.query(
      `INSERT INTO users (id, phone, "phoneVerifiedAt", "fullName", "updatedAt") VALUES
         ($1, '+919800007001', now(), 'Test Super Admin', now()),
         ($2, '+919800007002', now(), 'Test Official', now())`,
      [SUPER_ADMIN, OFFICIAL],
    );
    await db.query(`SELECT set_config('app.actor_id', $1, false)`, [SUPER_ADMIN]);
    await db.query(
      `INSERT INTO role_assignments (id, "userId", role, "scopeLevel", "scopeKey") VALUES
         (gen_random_uuid(), $1, 'SUPER_ADMIN', 'NATIONAL', 'NATIONAL:ALL')`,
      [SUPER_ADMIN],
    );
    await db.query(
      `INSERT INTO role_assignments (id, "userId", role, "scopeLevel", "scopeKey", "grantedById") VALUES
         (gen_random_uuid(), $1, 'SUPER_ADMIN', 'NATIONAL', 'NATIONAL:ALL', $2)`,
      [OFFICIAL, SUPER_ADMIN],
    );
    for (const [userId, method, family] of [
      [SUPER_ADMIN, 'STAFF_OTP', 'f1'],
      [SUPER_ADMIN, null, 'f2'],
      [OFFICIAL, 'STAFF_OTP', 'f3'],
    ] as const) {
      await db.query(
        `INSERT INTO sessions (id, "userId", "familyId", "refreshTokenHash", "expiresAt", "authMethod")
         VALUES (gen_random_uuid(), $1, gen_random_uuid(), md5($2 || random()::text), now() + interval '30 days', $3)`,
        [userId, family, method],
      );
    }
    for (const userId of [SUPER_ADMIN, OFFICIAL]) {
      await db.query(
        `INSERT INTO consents (id, "userId", purpose, version, granted) VALUES
           (gen_random_uuid(), $1, 'TERMS_OF_SERVICE', '2026-01', true),
           (gen_random_uuid(), $1, 'PRIVACY_POLICY', '2026-01', true)`,
        [userId],
      );
    }
    await db.query(
      `INSERT INTO audit_logs (action, "entityType", "entityId") VALUES ('users.signin', 'User', $1)`,
      [SUPER_ADMIN],
    );
    for (const [key, sql] of Object.entries(DIGESTS)) before[key] = await one(sql);
    before.triggerList = (
      await db.query<{ t: string }>(
        `SELECT c.relname || '.' || t.tgname || ':' || t.tgenabled::text AS t FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal ORDER BY 1`,
      )
    ).rows.map((row) => row.t);
    await db.query(`SELECT set_config('app.actor_id', '', false)`);

    await db.query(sqlOf(PHASE2));
  });

  afterAll(async () => {
    await db?.end().catch(() => undefined);
    await other?.end().catch(() => undefined);
  });

  describe('existing data', () => {
    it('keeps every account, role, session, consent and audit entry exactly as it was', async () => {
      for (const key of ['users', 'roleAssignments', 'sessions', 'consents', 'auditLogs'] as const) {
        expect({ [key]: await one(DIGESTS[key]) }).toEqual({ [key]: before[key] });
      }
      expect(before.auditLogs).toMatchObject({ broken: null });
      expect(await one(`SELECT count(*)::int AS n FROM users WHERE username IS NOT NULL`)).toEqual({ n: 0 });
      expect(await one(`SELECT count(*)::int AS n FROM user_passwords`)).toEqual({ n: 0 });
    });

    it('keeps the Super Admin and the official, with no username and no password', async () => {
      const { rows } = await db.query(
        `SELECT u.id, u.username, u.status, r.role, r."revokedAt"
           FROM users u JOIN role_assignments r ON r."userId" = u.id
          WHERE u.id IN ($1, $2) ORDER BY u.id`,
        [SUPER_ADMIN, OFFICIAL],
      );
      expect(rows).toEqual([
        { id: SUPER_ADMIN, username: null, status: 'ACTIVE', role: 'SUPER_ADMIN', revokedAt: null },
        { id: OFFICIAL, username: null, status: 'ACTIVE', role: 'SUPER_ADMIN', revokedAt: null },
      ]);
    });

    it('keeps every earlier trigger, all enabled, and only adds its own', async () => {
      const after = (
        await db.query<{ t: string }>(
          `SELECT c.relname || '.' || t.tgname || ':' || t.tgenabled::text AS t FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal ORDER BY 1`,
        )
      ).rows.map((row) => row.t);
      const earlier = before.triggerList as string[];
      expect(earlier.length).toBeGreaterThan(50);
      expect(after.filter((t) => !earlier.includes(t)).sort()).toEqual([
        'user_passwords.user_passwords_owner:O',
        'username_reservations.username_reservations_claim:O',
        'username_reservations.username_reservations_fixed:O',
        'username_reservations.username_reservations_no_truncate:O',
        'username_reservations.username_reservations_released:O',
        'users.users_erased_password:O',
        'users.users_username_immutable:O',
        'users.users_username_reserved:O',
      ]);
      expect(earlier.filter((t) => !after.includes(t))).toEqual([]);
      expect(after.every((t) => t.endsWith(':O'))).toBe(true);
    });

    it('lets existing accounts be updated and erased as before (no username, no password)', async () => {
      expect(
        await attempt(`UPDATE users SET "fullName" = 'Renamed Official' WHERE id = $1`, [OFFICIAL]),
      ).toBeNull();
      const legacy = await addUser();
      expect(
        await attempt(
          `UPDATE users SET status = 'DELETED', "deletedAt" = now(), phone = 'erased:' || replace(id::text, '-', '') WHERE id = $1`,
          [legacy],
        ),
      ).toBeNull();
    });

    it('stores reservation and password times as timestamptz (UTC instants)', async () => {
      const { rows } = await db.query(
        `SELECT table_name, column_name, data_type FROM information_schema.columns
          WHERE table_name IN ('user_passwords', 'username_reservations') AND data_type LIKE 'timestamp%'
          ORDER BY 1, 2`,
      );
      expect(rows.every((row) => row.data_type === 'timestamp with time zone')).toBe(true);
      expect(rows).toHaveLength(4);
    });
  });

  describe('username form', () => {
    it('accepts valid usernames, 4 to 30 characters', async () => {
      for (const username of [
        'abcd',
        'ramesh',
        'ram.esh_1',
        'meena.patel',
        'a1_b2.c3',
        `a${'b'.repeat(29)}`,
      ]) {
        expect({ username, error: await register(username) }).toEqual({ username, error: null });
      }
    });

    it.each([
      ['too short', 'abc', /users_username_check/],
      ['too long', `a${'b'.repeat(30)}`, /too long|users_username_check/],
      ['upper case (not normalized)', 'Ramesh', /users_username_check/],
      ['a hyphen', 'ram-esh', /users_username_check/],
      ['a space', 'ram esh', /users_username_check/],
      ['a non-Latin letter', 'રમેશભાઈ', /users_username_check/],
      ['an accented letter', 'josé1', /users_username_check/],
      ['a leading digit', '1ramesh', /users_username_check/],
      ['a leading underscore', '_ramesh', /users_username_check/],
      ['a leading period', '.ramesh', /users_username_check/],
      ['consecutive periods', 'ram..esh', /users_username_check/],
      ['consecutive underscores', 'ram__esh', /users_username_check/],
      ['a trailing period', 'ramesh.', /users_username_check/],
      ['a trailing underscore', 'ramesh_', /users_username_check/],
      ['an empty string', '', /users_username_check/],
    ])('refuses %s', async (_label, username, error) => {
      expect(await register(username)).toMatch(error);
    });

    it('refuses a username already taken, in any letter case', async () => {
      expect(await register('kavita')).toBeNull();
      expect(await register('kavita')).toMatch(/users_username_key/);
      // Only the normalized form can be stored, so no case variant can sit beside it.
      expect(await register('KAVITA')).toMatch(/users_username_check/);
      expect(await register('Kavita')).toMatch(/users_username_check/);
    });
  });

  describe('reserved words', () => {
    it('holds the approved list', async () => {
      const { rows } = await db.query<{ normalizedUsername: string }>(
        `SELECT "normalizedUsername" FROM username_reservations WHERE reason = 'SYSTEM' ORDER BY 1`,
      );
      expect(rows.map((row) => row.normalizedUsername)).toEqual(
        [
          'admin',
          'administrator',
          'superadmin',
          'super_admin',
          'sarpanch',
          'up_sarpanch',
          'talati',
          'talati_mantri',
          'panchayat',
          'gram_panchayat',
          'officer',
          'official',
          'support',
          'system',
          'root',
        ].sort(),
      );
    });

    it('refuses a reserved word and its variants with or without "." and "_"', async () => {
      for (const username of [
        'admin',
        'super.admin',
        'superadmin',
        'super_admin',
        'upsarpanch',
        'up.sarpanch',
        'talatimantri',
        'talati.mantri',
        'grampanchayat',
        'gram.panchayat',
        'ro.ot',
        'sys_tem',
      ]) {
        expect({ username, error: await register(username) }).toEqual({
          username,
          error: expect.stringMatching(/username is reserved/),
        });
      }
    });

    it('cannot be bypassed by letter case: upper case is never stored', async () => {
      for (const username of ['ADMIN', 'Admin', 'SuperAdmin', 'ROOT']) {
        expect(await register(username)).toMatch(/users_username_check/);
      }
    });

    it('does not refuse ordinary names that merely contain a reserved word', async () => {
      for (const username of ['rooted', 'supportive', 'adminbhai', 'talatiwala', 'officers', 'systemic']) {
        expect({ username, error: await register(username) }).toEqual({ username, error: null });
      }
    });

    it('refuses a reserved word as a later assignment too', async () => {
      const id = await addUser();
      expect(await setUsername(id, 'administrator')).toMatch(/username is reserved/);
      expect(await one(`SELECT username FROM users WHERE id = $1`, [id])).toEqual({ username: null });
    });
  });

  describe('username immutability', () => {
    let id: string;
    beforeAll(async () => {
      id = await addUser();
    });

    it('allows the first assignment, and the same value again', async () => {
      expect(await setUsername(id, 'meena')).toBeNull();
      expect(await setUsername(id, 'meena')).toBeNull();
    });

    it('allows unrelated updates', async () => {
      expect(
        await attempt(
          `UPDATE users SET "fullName" = 'Meena', "lastLoginAt" = now(), status = 'SUSPENDED' WHERE id = $1`,
          [id],
        ),
      ).toBeNull();
      expect(await attempt(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [id])).toBeNull();
    });

    it('refuses a change, a case-only change and removal', async () => {
      expect(await setUsername(id, 'meena2')).toMatch(/username cannot be changed or removed/);
      expect(await setUsername(id, 'Meena')).toMatch(/username cannot be changed or removed/);
      expect(await setUsername(id, 'MEENA')).toMatch(/username cannot be changed or removed/);
      expect(await setUsername(id, null)).toMatch(/username cannot be changed or removed/);
      expect(await one(`SELECT username FROM users WHERE id = $1`, [id])).toEqual({ username: 'meena' });
    });

    it('refuses removal from a live account even when the name is reserved as erased', async () => {
      const held = await addUser('suresh');
      await db.query('BEGIN');
      await db.query(
        `INSERT INTO username_reservations (id, "normalizedUsername", reason) VALUES (gen_random_uuid(), 'suresh', 'ACCOUNT_ERASED')`,
      );
      await expect(db.query(`UPDATE users SET username = NULL WHERE id = $1`, [held])).rejects.toThrow(
        /username cannot be changed or removed/,
      );
      await db.query('ROLLBACK');
    });
  });

  describe('passwords', () => {
    let owner: string;
    beforeAll(async () => {
      owner = await addUser('passwordowner');
    });

    it('accepts one argon2id hash per account and refuses a second', async () => {
      expect(await addPassword(owner)).toBeNull();
      expect(await addPassword(owner)).toMatch(/user_passwords_userId_key/);
      expect(
        await attempt(
          `UPDATE user_passwords SET "passwordHash" = $2, "passwordChangedAt" = now() WHERE "userId" = $1`,
          [owner, HASH.replace('AAAA', 'BBBB')],
        ),
      ).toBeNull();
    });

    it('refuses an unknown account', async () => {
      expect(await addPassword('01a00000-0000-7000-8000-00000000dead')).toMatch(/user_passwords_userId_fkey/);
    });

    it('refuses anything but an argon2id PHC hash', async () => {
      const user = await addUser('hashcheck');
      for (const hash of [
        'hunter2hunter2',
        '$2b$12$abcdefghijklmnopqrstuuJ6v3oZ6yQyN8aYw5u9c7Gqk2F0jvO1W',
        HASH.replace('argon2id', 'argon2i'),
        HASH.replace('v=19', 'v=16'),
        `${HASH.slice(0, -43)}short`,
      ]) {
        expect(await addPassword(user, hash)).toMatch(/user_passwords_hash_check/);
      }
    });

    it('only for a live account with a username, and never moved to another account', async () => {
      const nameless = await addUser();
      expect(await addPassword(nameless)).toMatch(/only a live account with a username/);
      const second = await addUser('secondowner');
      expect(
        await attempt(`UPDATE user_passwords SET "userId" = $2 WHERE "userId" = $1`, [owner, second]),
      ).toMatch(/cannot move to another account/);
    });

    it('refuses erasure while the account still has a password', async () => {
      const user = await addUser('erasurewithpw');
      expect(await addPassword(user)).toBeNull();
      expect(
        await attempt(
          `UPDATE users SET username = NULL, status = 'DELETED', "deletedAt" = now() WHERE id = $1`,
          [user],
        ),
      ).toMatch(/username cannot be changed or removed|remove the password/);
    });
  });

  describe('permanent reservation of erased usernames', () => {
    it('moves the username of an erased account to the reservations, keeping nothing else', async () => {
      const id = await addUser('kiran');
      expect(await addPassword(id)).toBeNull();
      expect(await eraseWithReservation(id, 'kiran')).toBeNull();
      expect(
        await one(`SELECT username, status, "deletedAt" IS NOT NULL AS erased FROM users WHERE id = $1`, [
          id,
        ]),
      ).toEqual({
        username: null,
        status: 'DELETED',
        erased: true,
      });
      expect(await one(`SELECT count(*)::int AS n FROM user_passwords WHERE "userId" = $1`, [id])).toEqual({
        n: 0,
      });
      const { rows } = await db.query(
        `SELECT * FROM username_reservations WHERE "normalizedUsername" = 'kiran'`,
      );
      expect(Object.keys(rows[0]).sort()).toEqual(['id', 'normalizedUsername', 'reason', 'reservedAt']);
      expect(rows[0]).toMatchObject({ reason: 'ACCOUNT_ERASED' });
    });

    it('never lets an erased username be registered or assigned again', async () => {
      expect(await register('kiran')).toMatch(/username is reserved/);
      expect(await setUsername(await addUser(), 'kiran')).toMatch(/username is reserved/);
    });

    it('refuses a duplicate reservation', async () => {
      expect(await reserve('kiran', 'ACCOUNT_ERASED')).toMatch(
        /username_reservations_normalizedUsername_key/,
      );
      expect(await reserve('admin', 'SYSTEM')).toMatch(/username_reservations_normalizedUsername_key/);
    });

    it('never lets a name be both reserved and held by an account', async () => {
      await addUser('lalita');
      // A SYSTEM word cannot be added while an account holds it or a variant of it.
      expect(await reserve('lalita', 'SYSTEM')).toMatch(/an account already holds this name/);
      expect(await reserve('lal.ita', 'SYSTEM')).toMatch(/an account already holds this name/);
      // An erased-account reservation whose holder does not release it fails at commit.
      expect(await reserve('lalita', 'ACCOUNT_ERASED')).toMatch(/still held by an account/);
      expect(
        await one(
          `SELECT count(*)::int AS n FROM username_reservations WHERE "normalizedUsername" = 'lalita'`,
        ),
      ).toEqual({ n: 0 });
    });

    it('refuses erasure that drops the username without reserving it, or keeps it', async () => {
      const id = await addUser('vijay');
      expect(
        await attempt(
          `UPDATE users SET username = NULL, status = 'DELETED', "deletedAt" = now() WHERE id = $1`,
          [id],
        ),
      ).toMatch(/username cannot be changed or removed/);
      expect(
        await attempt(`UPDATE users SET status = 'DELETED', "deletedAt" = now() WHERE id = $1`, [id]),
      ).toMatch(/users_erased_username_check/);
      expect(await one(`SELECT username, "deletedAt" FROM users WHERE id = $1`, [id])).toEqual({
        username: 'vijay',
        deletedAt: null,
      });
    });

    it('keeps erased-account reservations permanent; a SYSTEM word can be released', async () => {
      expect(await attempt(`DELETE FROM username_reservations WHERE "normalizedUsername" = 'kiran'`)).toMatch(
        /DELETE is not allowed/,
      );
      expect(
        await attempt(
          `UPDATE username_reservations SET "normalizedUsername" = 'kiran2' WHERE "normalizedUsername" = 'kiran'`,
        ),
      ).toMatch(/UPDATE is not allowed/);
      expect(
        await attempt(
          `UPDATE username_reservations SET reason = 'SYSTEM' WHERE "normalizedUsername" = 'kiran'`,
        ),
      ).toMatch(/UPDATE is not allowed/);
      expect(await attempt(`TRUNCATE username_reservations`)).toMatch(/cannot be truncated/);
      expect(await reserve('temporaryword', 'SYSTEM')).toBeNull();
      expect(
        await attempt(`DELETE FROM username_reservations WHERE "normalizedUsername" = 'temporaryword'`),
      ).toBeNull();
      expect(await register('temporaryword')).toBeNull();
    });
  });

  describe('concurrency', () => {
    /** Starts `second` while `first` holds its transaction open, then commits `first`. */
    async function race(first: string, second: () => Promise<string | null>) {
      await db.query('BEGIN');
      await db.query(first);
      const pending = second();
      // The second writer is now waiting on the advisory lock (or the unique index) held by the first.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await db.query('COMMIT');
      return pending;
    }
    const insertUser = (username: string) =>
      `INSERT INTO users (id, phone, username, "updatedAt") VALUES (gen_random_uuid(), '${newPhone()}', '${username}', now())`;

    it('two registrations of one username: exactly one succeeds', async () => {
      const loser = await race(insertUser('nisha'), () =>
        attempt(
          `INSERT INTO users (id, phone, username, "updatedAt") VALUES (gen_random_uuid(), $1, 'nisha', now())`,
          [newPhone()],
          other,
        ),
      );
      expect(loser).toMatch(/users_username_key/);
      expect(await one(`SELECT count(*)::int AS n FROM users WHERE username = 'nisha'`)).toEqual({ n: 1 });
    });

    it('a reservation racing a registration of the same name cannot both succeed', async () => {
      expect(await race(insertUser('pooja'), () => reserve('pooja', 'SYSTEM', other))).toMatch(
        /an account already holds this name/,
      );
      expect(await race(insertUser('rekha'), () => reserve('rekha', 'ACCOUNT_ERASED', other))).toMatch(
        /still held by an account/,
      );
      expect(
        await race(
          `INSERT INTO username_reservations (id, "normalizedUsername", reason) VALUES (gen_random_uuid(), 'sunita', 'SYSTEM')`,
          () =>
            attempt(
              `INSERT INTO users (id, phone, username, "updatedAt") VALUES (gen_random_uuid(), $1, 'sun.ita', now())`,
              [newPhone()],
              other,
            ),
        ),
      ).toMatch(/username is reserved/);
      for (const username of ['pooja', 'rekha', 'sunita']) {
        expect(
          await one(
            `SELECT (SELECT count(*) FROM users WHERE username_skeleton(username) = $1)::int
                  + (SELECT count(*) FROM username_reservations WHERE "normalizedUsername" = $1)::int AS n`,
            [username],
          ),
        ).toEqual({ n: 1 });
      }
    });

    it('refuses username writes outside READ COMMITTED, where a stale snapshot could miss a rival', async () => {
      await other.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const error = await attempt(
        `INSERT INTO users (id, phone, username, "updatedAt") VALUES (gen_random_uuid(), $1, 'farida', now())`,
        [newPhone()],
        other,
      );
      await other.query('ROLLBACK');
      expect(error).toMatch(/READ COMMITTED/);
      // Accounts without a username are unaffected.
      await other.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      expect(
        await attempt(
          `INSERT INTO users (id, phone, "updatedAt") VALUES (gen_random_uuid(), $1, now())`,
          [newPhone()],
          other,
        ),
      ).toBeNull();
      await other.query('ROLLBACK');
    });
  });
});
