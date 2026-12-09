import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, Pool } from 'pg';

/**
 * Database migration and integrity tests (v0.1 -> v0.2 -> v0.3 -> v0.4), against the embedded PostgreSQL
 * started by test/support/global-setup.mjs. Each scenario uses its own throw-away database.
 *
 * The SQL fixtures report every passing assertion with RAISE NOTICE 'ok ...' and raise an
 * exception on the first failure, so a failing check fails the test with its own message.
 */
const ROOT = join(__dirname, '..', '..');
const MIGRATIONS = join(ROOT, 'prisma', 'migrations');
const FIXTURES = join(__dirname, 'fixtures');
const V01 = readFileSync(join(MIGRATIONS, '20261206000000_init', 'migration.sql'), 'utf8');
const V02 = readFileSync(
  join(MIGRATIONS, '20261207000000_v0_2_localization_integrity', 'migration.sql'),
  'utf8',
);
const V03 = ['20261208000000_rbac_notifications', '20261208000001_rbac_notifications_rules'].map((folder) =>
  readFileSync(join(MIGRATIONS, folder, 'migration.sql'), 'utf8'),
);
// v0.4 Stage 7 finance: enums, structure, rules (three transactions, as Prisma applies them).
const V04 = [
  '20261215000000_finance_enums',
  '20261215000001_finance_structure',
  '20261215000002_finance_rules',
].map((folder) => readFileSync(join(MIGRATIONS, folder, 'migration.sql'), 'utf8'));
// User profile: address line, PIN code, profile photo, one account per email address.
const PROFILE = readFileSync(join(MIGRATIONS, '20261216000000_user_profile', 'migration.sql'), 'utf8');
// Geography management: codes, descriptions, PIN code, active villages, unique names, audit.
const GEOGRAPHY = readFileSync(
  join(MIGRATIONS, '20261217000000_geography_management', 'migration.sql'),
  'utf8',
);
// Department management: logo, created by, code format, unique names per area, audit.
const DEPARTMENTS = readFileSync(
  join(MIGRATIONS, '20261217000001_department_management', 'migration.sql'),
  'utf8',
);
// Department officers: officer types, profiles, assignment history, postings within the department.
const OFFICERS = readFileSync(
  join(MIGRATIONS, '20261217000002_department_officers', 'migration.sql'),
  'utf8',
);
// Villages under the taluka: own taluka / district / state, optional Gram Panchayat.
const VILLAGES = readFileSync(
  join(MIGRATIONS, '20261217000003_villages_under_taluka', 'migration.sql'),
  'utf8',
);
// Countries: a Country level above the states; every existing state goes under India.
const COUNTRIES = readFileSync(join(MIGRATIONS, '20261217000004_countries', 'migration.sql'), 'utf8');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');
/** Number of assertions in a fixture (each one emits exactly one "ok" notice when it passes). */
const assertionCount = (name: string) =>
  fixture(name).match(/^SELECT pg_temp\.(eq|must_fail|must_pass|probe)\(/gm)?.length ?? 0;

function urlFor(database: string): string {
  const url = new URL(process.env.DATABASE_URL as string);
  url.pathname = `/${database}`;
  return url.toString();
}

let databaseCounter = 0;
const openClients: Client[] = [];

/** Creates an empty database and returns a connected client that records "ok" notices. */
async function freshDatabase(options: { encoding?: 'UTF8' | 'SQL_ASCII' } = {}) {
  const name = `migration_test_${process.pid}_${++databaseCounter}`;
  const admin = new Client({ connectionString: urlFor('postgres') });
  await admin.connect();
  const encoding =
    options.encoding === 'SQL_ASCII'
      ? `ENCODING 'SQL_ASCII' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`
      : `ENCODING 'UTF8' TEMPLATE template0`;
  await admin.query(`CREATE DATABASE "${name}" ${encoding}`);
  await admin.end();

  const client = new Client({ connectionString: urlFor(name) });
  await client.connect();
  openClients.push(client);
  const passed: string[] = [];
  client.on('notice', (notice) => {
    if (notice.message?.startsWith('ok  ')) passed.push(notice.message.slice(4));
  });
  return { client, passed, name };
}

afterAll(async () => {
  await Promise.all(openClients.map((client) => client.end().catch(() => undefined)));
});

describe('v0.2, v0.3, v0.4, user profile, geography, department, officer, village and country migrations (e2e)', () => {
  describe('upgrade of existing v0.1 data', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;

    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      // Each v0.3 file runs as its own transaction, as Prisma applies them.
      for (const sql of V03) await db.client.query(sql);
    });

    it('preserves every migrated value (names, statuses, documents, finance, complaints, audit chain)', async () => {
      await db.client.query(fixture('preservation-checks.sql'));
      expect(db.passed.length).toBe(assertionCount('preservation-checks.sql'));
    });

    it('enforces localization, tenant, hierarchy, complaint, workflow, finance and audit constraints', async () => {
      const before = db.passed.length;
      await db.client.query(fixture('constraint-checks.sql'));
      expect(db.passed.length - before).toBe(assertionCount('constraint-checks.sql'));
    });

    it('enforces roles, locality tree, legacy departments, file scanning, media and Gujarati handling', async () => {
      const before = db.passed.length;
      await db.client.query(fixture('media-and-admin-checks.sql'));
      expect(db.passed.length - before).toBe(assertionCount('media-and-admin-checks.sql'));
    });

    it('enforces configurable RBAC, the new roles, notification targeting and FCM delivery records', async () => {
      const before = db.passed.length;
      await db.client.query(fixture('rbac-notification-checks.sql'));
      expect(db.passed.length - before).toBe(assertionCount('rbac-notification-checks.sql'));
    });
  });

  describe('refuses data it cannot migrate faithfully, changing nothing', () => {
    const scenarios = readdirSync(join(FIXTURES, 'bad-data')).filter((file) => file.endsWith('.sql'));

    it.each(scenarios)('%s', async (file) => {
      const { client } = await freshDatabase();
      await client.query(V01);
      await client.query(fixture('v01-sample-data.sql'));
      await client.query(fixture(join('bad-data', file)));

      await expect(client.query(V02)).rejects.toThrow(/^v0\.2/);

      // All-or-nothing: the v0.1 schema is intact and no v0.2 table exists.
      const { rows } = await client.query<{ legacy: number; v02: number }>(`
        SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'states' AND column_name = 'nameEn') AS legacy,
               (SELECT count(*)::int FROM information_schema.tables WHERE table_name = 'languages') AS v02`);
      expect(rows[0]).toEqual({ legacy: 1, v02: 0 });
    });
  });

  describe('v0.3 refuses data it cannot migrate faithfully, changing nothing', () => {
    const scenarios = readdirSync(join(FIXTURES, 'bad-data-v03')).filter((file) => file.endsWith('.sql'));

    it.each(scenarios)('%s', async (file) => {
      const { client } = await freshDatabase();
      await client.query(V01);
      await client.query(fixture('v01-sample-data.sql'));
      await client.query(V02);
      await client.query(fixture(join('bad-data-v03', file)));

      await expect(client.query(V03[0])).rejects.toThrow(/^v0\.3/);

      const { rows } = await client.query<{ v03: number; homeWard: number }>(`
        SELECT (SELECT count(*)::int FROM information_schema.tables WHERE table_name = 'permissions') AS v03,
               (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'homeWardId') AS "homeWard"`);
      expect(rows[0]).toEqual({ v03: 0, homeWard: 0 });
    });
  });

  describe('v0.4 finance: upgrade of existing v0.2 finance data, then the Stage 7 rules', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;

    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      for (const sql of V03) await db.client.query(sql);
      for (const sql of V04) await db.client.query(sql);
    });

    it('moves v0.2 finance rows to POSTED/PUBLISHED, LEGACY account, mapped category, estimated dates', async () => {
      await db.client.query(fixture('finance-v04-preservation.sql'));
      expect(db.passed.length).toBe(assertionCount('finance-v04-preservation.sql'));
    });

    it('enforces D1-D13: posting, reversals, schemes, balances, closings, reconciliation (golden dataset)', async () => {
      const before = db.passed.length;
      await db.client.query(fixture('finance-v04-checks.sql'));
      expect(db.passed.length - before).toBe(assertionCount('finance-v04-checks.sql'));
    });

    it('D5 under concurrency: two parallel postings cannot both spend the same scheme money', async () => {
      // After the checks fixture: Golden GP's scheme has 4,29,500 available; FY 2027-28 is open.
      const id = (k: string) => `00000000-0000-7000-8000-${k.padStart(12, '0')}`;
      const post = (client: Client, key: string) =>
        client.query(
          `INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "schemeId", description,
                                 amount, "paymentDate", "postingStatus", "postedAt", "postedById", "updatedAt")
           SELECT $1, $2, '2027-28', c.id, $3, $4, '{"en":"Parallel"}', 300000, '2027-05-01', 'POSTED', now(), $5, now()
             FROM expense_categories c WHERE c.code = 'SANITATION' AND c."stateId" IS NULL`,
          [id(key), id('9004'), id('a003'), id('d001'), id('11')],
        );
      const [first, second] = [
        new Client({ connectionString: urlFor(db.name) }),
        new Client({ connectionString: urlFor(db.name) }),
      ];
      openClients.push(first, second);
      await Promise.all([first.connect(), second.connect()]);

      await first.query('BEGIN');
      await second.query('BEGIN');
      await post(first, 'f901'); // fits (4,29,500 available); holds the scheme lock until COMMIT
      let secondSettled = false;
      const secondPosting = post(second, 'f902').finally(() => {
        secondSettled = true;
      });
      secondPosting.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(secondSettled).toBe(false); // waiting for the lock, not reading stale totals

      await first.query('COMMIT');
      await expect(secondPosting).rejects.toThrow(/SCHEME_FUNDS_EXCEEDED/);
      await second.query('ROLLBACK');

      const { rows } = await first.query<{ available: string; differences: number }>(
        `SELECT scheme_available_funds($1, $2)::text AS available, (SELECT count(*)::int FROM finance_rollup_differences()) AS differences`,
        [id('9004'), id('d001')],
      );
      expect(rows[0]).toEqual({ available: '129500.00', differences: 0 });
    });
  });

  describe('v0.4 refuses finance data it cannot migrate faithfully, changing nothing', () => {
    const scenarios = readdirSync(join(FIXTURES, 'bad-data-v04')).filter((file) => file.endsWith('.sql'));

    it.each(scenarios)('%s', async (file) => {
      const { client } = await freshDatabase();
      await client.query(V01);
      await client.query(fixture('v01-sample-data.sql'));
      await client.query(V02);
      for (const sql of V03) await client.query(sql);
      await client.query(fixture(join('bad-data-v04', file)));
      await client.query(V04[0]);

      await expect(client.query(V04[1])).rejects.toThrow(/^v0\.4/);

      const { rows } = await client.query<{ v04: number; contentStatus: number }>(`
        SELECT (SELECT count(*)::int FROM information_schema.tables WHERE table_name = 'fund_accounts') AS v04,
               (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'expenses' AND column_name = 'contentStatus') AS "contentStatus"`);
      expect(rows[0]).toEqual({ v04: 0, contentStatus: 1 });
    });
  });

  describe('user profile: upgrade of existing users, then the new rules', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;
    const usersDigest = `SELECT count(*)::int AS n,
        md5(string_agg(concat_ws('|', id, phone, "fullName", email, gender, "preferredLanguageCode", "homePanchayatId",
                                 "homeVillageId", "homeWardId", "homeLocalityId", status, "deletedAt"), ',' ORDER BY id)) AS digest
      FROM users`;

    /** Runs `sql` in a savepoint and returns the error message, or null when it succeeded. */
    async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.client.query('SAVEPOINT attempt');
      try {
        await db.client.query(sql, params);
        await db.client.query('RELEASE SAVEPOINT attempt');
        return null;
      } catch (error) {
        await db.client.query('ROLLBACK TO SAVEPOINT attempt');
        return (error as Error).message;
      }
    }
    const newUser = async (phone: string) =>
      (
        await db.client.query<{ id: string }>(
          `INSERT INTO users (id, phone, "updatedAt") VALUES (gen_random_uuid(), $1, now()) RETURNING id`,
          [phone],
        )
      ).rows[0].id;
    const newFile = async (owner: string, overrides: Record<string, string> = {}) => {
      const f = { visibility: 'PRIVATE', scanStatus: 'CLEAN', mimeType: 'image/webp', ...overrides };
      return (
        await db.client.query<{ id: string }>(
          `INSERT INTO files (id, "storageKey", "originalName", "mimeType", "sizeBytes", sha256, visibility, "scanStatus", "uploadedById")
           VALUES (gen_random_uuid(), 'avatars/' || gen_random_uuid() || '.webp', 'photo.webp', $1, 10, repeat('a', 64),
                   $2::"FileVisibility", $3::"FileScanStatus", $4)
           RETURNING id`,
          [f.mimeType, f.visibility, f.scanStatus, owner],
        )
      ).rows[0].id;
    };

    let before: { n: number; digest: string };
    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      for (const sql of V03) await db.client.query(sql);
      for (const sql of V04) await db.client.query(sql);
      before = (await db.client.query<{ n: number; digest: string }>(usersDigest)).rows[0];
      await db.client.query(PROFILE);
      await db.client.query('BEGIN');
    });
    afterAll(async () => {
      await db.client.query('ROLLBACK');
    });

    it('keeps every existing user exactly as it was, with the new fields empty', async () => {
      expect(before.n).toBeGreaterThan(0);
      const after = (await db.client.query<{ n: number; digest: string }>(usersDigest)).rows[0];
      expect(after).toEqual(before);
      const { rows } = await db.client.query<{ filled: number }>(
        `SELECT count(*)::int AS filled FROM users WHERE "addressLine" IS NOT NULL OR "pinCode" IS NOT NULL OR "avatarFileId" IS NOT NULL`,
      );
      expect(rows[0].filled).toBe(0);
    });

    it('checks the PIN code, the address line and the email form', async () => {
      const id = await newUser('+919800000101');
      const set = (column: string, value: string) =>
        attempt(`UPDATE users SET "${column}" = $1 WHERE id = $2`, [value, id]);
      expect(await set('pinCode', '380001')).toBeNull();
      expect(await set('pinCode', '012345')).toMatch(/users_pin_code_check/);
      expect(await set('pinCode', '38000A')).toMatch(/users_pin_code_check/);
      expect(await set('addressLine', '12, Main Road')).toBeNull();
      expect(await set('addressLine', ' padded ')).toMatch(/users_address_line_check/);
      expect(await set('addressLine', '')).toMatch(/users_address_line_check/);
      expect(await set('email', 'Person@Example.in')).toMatch(/users_email_normalised_check/);
      expect(await set('email', 'person@example.in')).toBeNull();
    });

    it('allows one live account per email address', async () => {
      const a = await newUser('+919800000102');
      const b = await newUser('+919800000103');
      expect(await attempt(`UPDATE users SET email = 'same@example.in' WHERE id = $1`, [a])).toBeNull();
      expect(await attempt(`UPDATE users SET email = 'same@example.in' WHERE id = $1`, [b])).toMatch(
        /users_email_key/,
      );
    });

    it('accepts only the owner’s live, private, clean WebP as the profile photo', async () => {
      const owner = await newUser('+919800000104');
      const other = await newUser('+919800000105');
      const setAvatar = (file: string) =>
        attempt(`UPDATE users SET "avatarFileId" = $1 WHERE id = $2`, [file, owner]);
      const bad = /users.avatarFileId must be/;
      expect(await setAvatar(await newFile(other))).toMatch(bad);
      expect(await setAvatar(await newFile(owner, { scanStatus: 'PENDING_SCAN' }))).toMatch(bad);
      expect(await setAvatar(await newFile(owner, { visibility: 'PUBLIC' }))).toMatch(bad);
      expect(await setAvatar(await newFile(owner, { mimeType: 'image/png' }))).toMatch(bad);

      const photo = await newFile(owner);
      expect(await setAvatar(photo)).toBeNull();
      // While in use it cannot be published or deleted, nor used by a second account.
      expect(await attempt(`UPDATE files SET visibility = 'PUBLIC' WHERE id = $1`, [photo])).toMatch(
        /is a profile photo/,
      );
      expect(await attempt(`UPDATE files SET "deletedAt" = now() WHERE id = $1`, [photo])).toMatch(
        /is a profile photo/,
      );
      // Erasure must clear the profile fields.
      expect(
        await attempt(
          `UPDATE users SET "deletedAt" = now(), phone = 'erased:' || replace(id::text, '-', '') WHERE id = $1`,
          [owner],
        ),
      ).toMatch(/users_erased_profile_check/);
      expect(await attempt(`UPDATE users SET "avatarFileId" = NULL WHERE id = $1`, [owner])).toBeNull();
      expect(await attempt(`UPDATE files SET "deletedAt" = now() WHERE id = $1`, [photo])).toBeNull();
    });
  });

  describe('user profile refuses email addresses it cannot index, changing nothing', () => {
    it.each([
      [
        'two live accounts with one address',
        `UPDATE users SET email = 'dup@example.in' WHERE id IN (SELECT id FROM users WHERE "deletedAt" IS NULL ORDER BY id LIMIT 2)`,
        /more than one account/,
      ],
      [
        'an address that is not lower-case',
        `UPDATE users SET email = 'Mixed@Example.in' WHERE id = (SELECT id FROM users ORDER BY id LIMIT 1)`,
        /not lower-case/,
      ],
    ])('%s', async (_name, setup, message) => {
      const { client } = await freshDatabase();
      await client.query(V01);
      await client.query(fixture('v01-sample-data.sql'));
      await client.query(V02);
      for (const sql of V03) await client.query(sql);
      for (const sql of V04) await client.query(sql);
      await client.query(setup);

      await expect(client.query(PROFILE)).rejects.toThrow(message);
      const { rows } = await client.query<{ columns: number }>(
        `SELECT count(*)::int AS columns FROM information_schema.columns WHERE table_name = 'users' AND column_name IN ('addressLine', 'pinCode', 'avatarFileId')`,
      );
      expect(rows[0].columns).toBe(0);
    });
  });

  describe('geography management: upgrade of existing places, then the new rules', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;
    const digest = `SELECT
        (SELECT md5(string_agg(concat_ws('|', id, code, name::text, "isActive"), ',' ORDER BY id)) FROM states) AS states,
        (SELECT md5(string_agg(concat_ws('|', id, "stateId", name::text, "isActive"), ',' ORDER BY id)) FROM districts) AS districts,
        (SELECT md5(string_agg(concat_ws('|', id, "districtId", name::text, "isActive"), ',' ORDER BY id)) FROM talukas) AS talukas,
        (SELECT md5(string_agg(concat_ws('|', id, "talukaId", name::text, slug, "isActive"), ',' ORDER BY id)) FROM gram_panchayats) AS panchayats,
        (SELECT md5(string_agg(concat_ws('|', id, "gramPanchayatId", name::text), ',' ORDER BY id)) FROM villages) AS villages`;

    async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.client.query('SAVEPOINT attempt');
      try {
        await db.client.query(sql, params);
        await db.client.query('RELEASE SAVEPOINT attempt');
        return null;
      } catch (error) {
        await db.client.query('ROLLBACK TO SAVEPOINT attempt');
        return (error as Error).message;
      }
    }

    let before: Record<string, string>;
    let stateId: string;
    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      for (const sql of V03) await db.client.query(sql);
      for (const sql of V04) await db.client.query(sql);
      await db.client.query(PROFILE);
      before = (await db.client.query<Record<string, string>>(digest)).rows[0];
      await db.client.query(GEOGRAPHY);
      stateId = (await db.client.query<{ id: string }>('SELECT id FROM states ORDER BY id LIMIT 1')).rows[0]
        .id;
      await db.client.query('BEGIN');
    });
    afterAll(async () => {
      await db.client.query('ROLLBACK');
    });

    it('keeps every place as it was; existing villages stay active and the new fields are empty', async () => {
      expect(before.villages).toBeTruthy();
      expect((await db.client.query<Record<string, string>>(digest)).rows[0]).toEqual(before);
      const { rows } = await db.client.query<{ inactive: number; filled: number }>(
        `SELECT (SELECT count(*)::int FROM villages WHERE NOT "isActive") AS inactive,
                (SELECT count(*)::int FROM villages WHERE code IS NOT NULL OR pincode IS NOT NULL OR description IS NOT NULL
                   OR "createdById" IS NOT NULL)
              + (SELECT count(*)::int FROM districts WHERE code IS NOT NULL OR description IS NOT NULL) AS filled`,
      );
      expect(rows[0]).toEqual({ inactive: 0, filled: 0 });
    });

    it('refuses a second place with the same name under one parent, in any case; allows it elsewhere', async () => {
      const add = (state: string, name: object) =>
        attempt(
          `INSERT INTO districts (id, "stateId", name, "updatedAt") VALUES (gen_random_uuid(), $1, $2, now())`,
          [state, JSON.stringify(name)],
        );
      expect(await add(stateId, { en: 'Unique Test District', gu: 'અનન્ય' })).toBeNull();
      expect(await add(stateId, { en: '  unique test DISTRICT ' })).toMatch(/districts_name_en_key/);
      expect(await add(stateId, { gu: 'અનન્ય' })).toMatch(/districts_name_gu_key/);
      const other = (
        await db.client.query<{ id: string }>(
          `INSERT INTO states (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'ZZ', '{"en":"Other State"}', now()) RETURNING id`,
        )
      ).rows[0].id;
      expect(await add(other, { en: 'Unique Test District' })).toBeNull();
      expect(
        await attempt(
          `INSERT INTO states (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'ZY', '{"en":"other state"}', now())`,
        ),
      ).toMatch(/states_name_en_key/);
    });

    it('checks codes, PIN codes and descriptions, and keeps codes unique under one parent', async () => {
      const village = (
        await db.client.query<{ id: string; gp: string }>(
          'SELECT id, "gramPanchayatId" AS gp FROM villages ORDER BY id LIMIT 1',
        )
      ).rows[0];
      const set = (column: string, value: unknown) =>
        attempt(`UPDATE villages SET "${column}" = $1 WHERE id = $2`, [value, village.id]);
      expect(await set('code', 'v-01')).toMatch(/villages_code_check/);
      expect(await set('code', 'V-01')).toBeNull();
      expect(await set('pincode', '012345')).toMatch(/villages_pincode_check/);
      expect(await set('pincode', '382715')).toBeNull();
      expect(await set('description', JSON.stringify({ en: '  ' }))).toMatch(/description_l10n_check/);
      expect(await set('description', JSON.stringify({ xx: 'Unknown language' }))).toMatch(
        /Unregistered language/,
      );
      expect(await set('description', JSON.stringify({ en: 'Main village' }))).toBeNull();
      expect(
        await attempt(
          `INSERT INTO villages (id, "gramPanchayatId", name, code, "updatedAt") VALUES (gen_random_uuid(), $1, '{"en":"Second"}', 'V-01', now())`,
          [village.gp],
        ),
      ).toMatch(/villages_gramPanchayatId_code_key/);
    });

    it('records every change in the audit log, with the actor', async () => {
      const actor = (await db.client.query<{ id: string }>('SELECT id FROM users ORDER BY id LIMIT 1'))
        .rows[0].id;
      await db.client.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      await db.client.query(
        `UPDATE talukas SET "isActive" = false WHERE id = (SELECT id FROM talukas ORDER BY id LIMIT 1)`,
      );
      const { rows } = await db.client.query<{ actorId: string; before: boolean; after: boolean }>(
        `SELECT "actorId", (changes #>> '{before,isActive}')::boolean AS before, (changes #>> '{after,isActive}')::boolean AS after
           FROM audit_logs WHERE action = 'talukas.update' ORDER BY id DESC LIMIT 1`,
      );
      expect(rows[0]).toEqual({ actorId: actor, before: true, after: false });
    });
  });

  it('geography management refuses places with the same name under one parent, changing nothing', async () => {
    const { client } = await freshDatabase();
    await client.query(V01);
    await client.query(fixture('v01-sample-data.sql'));
    await client.query(V02);
    for (const sql of V03) await client.query(sql);
    for (const sql of V04) await client.query(sql);
    await client.query(PROFILE);
    await client.query(
      `INSERT INTO districts (id, "stateId", name, "updatedAt")
       SELECT gen_random_uuid(), "stateId", jsonb_build_object('en', upper(name ->> 'en')), now()
         FROM districts WHERE name ? 'en' ORDER BY id LIMIT 1`,
    );
    await expect(client.query(GEOGRAPHY)).rejects.toThrow(
      /district name\(s\) are used twice under the same parent/,
    );
    const { rows } = await client.query<{ columns: number }>(
      `SELECT count(*)::int AS columns FROM information_schema.columns WHERE table_name = 'districts' AND column_name = 'code'`,
    );
    expect(rows[0].columns).toBe(0);
  });

  describe('department management: upgrade of existing departments, then the new rules', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;
    const digest = `SELECT count(*)::int AS n,
        md5(string_agg(concat_ws('|', id, code, level, "legacyName", "reviewStatus", "mergedIntoId", "stateId",
                                 "districtId", "talukaId", name::text, "isActive"), ',' ORDER BY id)) AS digest
      FROM departments`;

    async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.client.query('SAVEPOINT attempt');
      try {
        await db.client.query(sql, params);
        await db.client.query('RELEASE SAVEPOINT attempt');
        return null;
      } catch (error) {
        await db.client.query('ROLLBACK TO SAVEPOINT attempt');
        return (error as Error).message;
      }
    }
    const addDepartment = (code: string, level: string, scope: string | null, name: object) =>
      attempt(
        `INSERT INTO departments (id, code, level, "stateId", "districtId", "talukaId", name, "updatedAt")
         VALUES (gen_random_uuid(), $1, $2::"ScopeLevel", CASE WHEN $2 = 'STATE' THEN $3::uuid END,
                 CASE WHEN $2 = 'DISTRICT' THEN $3::uuid END, CASE WHEN $2 = 'TALUKA' THEN $3::uuid END, $4, now())`,
        [code, level, scope, JSON.stringify(name)],
      );
    const newFile = async (overrides: Record<string, string> = {}) => {
      const f = { visibility: 'PRIVATE', scanStatus: 'CLEAN', mimeType: 'image/webp', ...overrides };
      return (
        await db.client.query<{ id: string }>(
          `INSERT INTO files (id, "storageKey", "originalName", "mimeType", "sizeBytes", sha256, visibility, "scanStatus")
           VALUES (gen_random_uuid(), 'department-logos/' || gen_random_uuid() || '.webp', 'logo.webp', $1, 10, repeat('a', 64),
                   $2::"FileVisibility", $3::"FileScanStatus")
           RETURNING id`,
          [f.mimeType, f.visibility, f.scanStatus],
        )
      ).rows[0].id;
    };

    let before: { n: number; digest: string };
    let stateId: string;
    let otherStateId: string;
    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      for (const sql of V03) await db.client.query(sql);
      for (const sql of V04) await db.client.query(sql);
      await db.client.query(PROFILE);
      await db.client.query(GEOGRAPHY);
      before = (await db.client.query<{ n: number; digest: string }>(digest)).rows[0];
      await db.client.query(DEPARTMENTS);
      stateId = (await db.client.query<{ id: string }>('SELECT id FROM states ORDER BY id LIMIT 1')).rows[0]
        .id;
      await db.client.query('BEGIN');
      otherStateId = (
        await db.client.query<{ id: string }>(
          `INSERT INTO states (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'ZD', '{"en":"Department Test State"}', now()) RETURNING id`,
        )
      ).rows[0].id;
    });
    afterAll(async () => {
      await db.client.query('ROLLBACK');
    });

    it('keeps every department as it was, with the new fields empty', async () => {
      expect((await db.client.query<{ n: number; digest: string }>(digest)).rows[0]).toEqual(before);
      const { rows } = await db.client.query<{ filled: number }>(
        `SELECT count(*)::int AS filled FROM departments WHERE "logoFileId" IS NOT NULL OR "createdById" IS NOT NULL`,
      );
      expect(rows[0].filled).toBe(0);
    });

    it('checks the code and keeps names unique within one area, in any case', async () => {
      expect(await addDepartment('water-supply', 'STATE', stateId, { en: 'Water' })).toMatch(
        /departments_code_check/,
      );
      expect(
        await addDepartment('DT-WATER', 'STATE', stateId, { en: 'Dept Test Water', gu: 'પાણી ટેસ્ટ' }),
      ).toBeNull();
      expect(await addDepartment('DT-WATER-2', 'STATE', stateId, { en: ' dept TEST water ' })).toMatch(
        /departments_name_en_key/,
      );
      expect(await addDepartment('DT-WATER-3', 'STATE', stateId, { gu: 'પાણી ટેસ્ટ' })).toMatch(
        /departments_name_gu_key/,
      );
      // The same name is fine in another state, and at national level.
      expect(await addDepartment('DT-WATER-4', 'STATE', otherStateId, { en: 'Dept Test Water' })).toBeNull();
      expect(await addDepartment('DT-WATER-5', 'NATIONAL', null, { en: 'Dept Test Water' })).toBeNull();
      expect(await addDepartment('DT-WATER-6', 'NATIONAL', null, { en: 'DEPT TEST WATER' })).toMatch(
        /departments_name_en_key/,
      );
      expect(await addDepartment('DT-WATER', 'NATIONAL', null, { en: 'Another' })).toMatch(
        /departments_code_key/,
      );
    });

    it('accepts only a live, private, clean WebP as the logo, and protects it while in use', async () => {
      const id = (await db.client.query<{ id: string }>(`SELECT id FROM departments WHERE code = 'DT-WATER'`))
        .rows[0].id;
      const setLogo = async (file: string | null) =>
        attempt(`UPDATE departments SET "logoFileId" = $1 WHERE id = $2`, [file, id]);
      const bad = /departments.logoFileId must be/;
      expect(await setLogo(await newFile({ scanStatus: 'PENDING_SCAN' }))).toMatch(bad);
      expect(await setLogo(await newFile({ visibility: 'PUBLIC' }))).toMatch(bad);
      expect(await setLogo(await newFile({ mimeType: 'image/png' }))).toMatch(bad);
      const logo = await newFile();
      expect(await setLogo(logo)).toBeNull();
      expect(await attempt(`UPDATE files SET visibility = 'PUBLIC' WHERE id = $1`, [logo])).toMatch(
        /in use as an image/,
      );
      expect(await attempt(`UPDATE files SET "deletedAt" = now() WHERE id = $1`, [logo])).toMatch(
        /in use as an image/,
      );
      expect(await setLogo(null)).toBeNull();
      expect(await attempt(`UPDATE files SET "deletedAt" = now() WHERE id = $1`, [logo])).toBeNull();
    });

    it('records every change in the audit log with the actor, and moves need a reason', async () => {
      const actor = (await db.client.query<{ id: string }>('SELECT id FROM users ORDER BY id LIMIT 1'))
        .rows[0].id;
      await db.client.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      await db.client.query(`UPDATE departments SET "isActive" = false WHERE code = 'DT-WATER'`);
      const { rows } = await db.client.query<{ actorId: string; before: boolean; after: boolean }>(
        `SELECT "actorId", (changes #>> '{before,isActive}')::boolean AS before, (changes #>> '{after,isActive}')::boolean AS after
           FROM audit_logs WHERE action = 'departments.update' ORDER BY id DESC LIMIT 1`,
      );
      expect(rows[0]).toEqual({ actorId: actor, before: true, after: false });
      const third = (
        await db.client.query<{ id: string }>(
          `INSERT INTO states (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'ZE', '{"en":"Third Test State"}', now()) RETURNING id`,
        )
      ).rows[0].id;
      const move = () => attempt(`UPDATE departments SET "stateId" = $1 WHERE code = 'DT-WATER'`, [third]);
      expect(await move()).toMatch(/needs app.actor_id and app.change_reason/);
      // In the department's area, a name already used there is refused too.
      expect(
        await attempt(`UPDATE departments SET "stateId" = $1 WHERE code = 'DT-WATER'`, [otherStateId]),
      ).toMatch(/departments_name_en_key/);
      await db.client.query(`SELECT set_config('app.change_reason', 'Moved for the test', true)`);
      expect(await move()).toBeNull();
      const history = await db.client.query<{ reason: string; actorId: string }>(
        `SELECT reason, "actorId" FROM department_reclassifications ORDER BY id DESC LIMIT 1`,
      );
      expect(history.rows[0]).toEqual({ reason: 'Moved for the test', actorId: actor });
    });
  });

  it('department management refuses department codes it cannot keep, changing nothing', async () => {
    const { client } = await freshDatabase();
    await client.query(V01);
    await client.query(fixture('v01-sample-data.sql'));
    await client.query(V02);
    for (const sql of V03) await client.query(sql);
    for (const sql of V04) await client.query(sql);
    await client.query(PROFILE);
    await client.query(GEOGRAPHY);
    await client.query(
      `INSERT INTO departments (id, code, level, name, "updatedAt") VALUES (gen_random_uuid(), 'lower-case', 'NATIONAL', '{"en":"Lower"}', now())`,
    );
    await expect(client.query(DEPARTMENTS)).rejects.toThrow(/department code\(s\) are not upper-case/);
    const { rows } = await client.query<{ columns: number }>(
      `SELECT count(*)::int AS columns FROM information_schema.columns WHERE table_name = 'departments' AND column_name = 'logoFileId'`,
    );
    expect(rows[0].columns).toBe(0);
  });

  describe('department officers: new tables, then the posting, history and photo rules', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;
    const rolesDigest = `SELECT count(*)::int AS n,
        md5(string_agg(concat_ws('|', id, "userId", role, "scopeKey", "departmentId", "revokedAt"), ',' ORDER BY id)) AS digest
      FROM role_assignments`;

    async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.client.query('SAVEPOINT attempt');
      try {
        await db.client.query(sql, params);
        await db.client.query('RELEASE SAVEPOINT attempt');
        return null;
      } catch (error) {
        await db.client.query('ROLLBACK TO SAVEPOINT attempt');
        return (error as Error).message;
      }
    }
    const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      (await db.client.query<T>(sql, params)).rows[0];

    let before: { n: number; digest: string };
    let place: { state: string; district: string; taluka: string; gp: string };
    let otherDistrict: string;
    let actor: string;
    let dept: string;
    let type: string;
    const officer = (employeeId: string, level: string, scope: string, department = dept) =>
      attempt(
        `INSERT INTO department_officers (id, "employeeId", name, "departmentId", "officerTypeId", designation, "jurisdictionLevel",
                                          "stateId", "districtId", "talukaId", "gramPanchayatId", "updatedAt")
         VALUES (gen_random_uuid(), $1, '{"en":"Test Officer"}', $2, $3, '{"en":"Engineer"}', $4::"ScopeLevel",
                 CASE WHEN $4 = 'STATE' THEN $5::uuid END, CASE WHEN $4 = 'DISTRICT' THEN $5::uuid END,
                 CASE WHEN $4 = 'TALUKA' THEN $5::uuid END, CASE WHEN $4 = 'PANCHAYAT' THEN $5::uuid END, now())`,
        [employeeId, department, type, level, scope],
      );

    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      for (const sql of V03) await db.client.query(sql);
      for (const sql of V04) await db.client.query(sql);
      await db.client.query(PROFILE);
      await db.client.query(GEOGRAPHY);
      await db.client.query(DEPARTMENTS);
      before = (await db.client.query<{ n: number; digest: string }>(rolesDigest)).rows[0];
      await db.client.query(OFFICERS);
      await db.client.query('BEGIN');
      const gp = await one<{ id: string; stateId: string; districtId: string; talukaId: string }>(
        'SELECT id, "stateId", "districtId", "talukaId" FROM gram_panchayats ORDER BY id LIMIT 1',
      );
      place = { state: gp.stateId, district: gp.districtId, taluka: gp.talukaId, gp: gp.id };
      otherDistrict = (
        await one<{ id: string }>(
          `INSERT INTO districts (id, "stateId", name, "updatedAt") VALUES (gen_random_uuid(), $1, '{"en":"Officer Test District"}', now()) RETURNING id`,
          [place.state],
        )
      ).id;
      actor = (await one<{ id: string }>('SELECT id FROM users ORDER BY id LIMIT 1')).id;
      await db.client.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      dept = (
        await one<{ id: string }>(
          `INSERT INTO departments (id, code, level, "districtId", name, "updatedAt")
           VALUES (gen_random_uuid(), 'OT-ROADS', 'DISTRICT', $1, '{"en":"Officer Test Roads"}', now()) RETURNING id`,
          [place.district],
        )
      ).id;
      type = (
        await one<{ id: string }>(
          `INSERT INTO officer_types (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'ENGINEER', '{"en":"Engineer"}', now()) RETURNING id`,
        )
      ).id;
    });
    afterAll(async () => {
      await db.client.query('ROLLBACK');
    });

    it('changes no existing role assignment and starts with empty tables', async () => {
      expect((await db.client.query<{ n: number; digest: string }>(rolesDigest)).rows[0]).toEqual(before);
      const counts = await one<{ n: number }>(
        `SELECT (SELECT count(*) FROM department_officers) + (SELECT count(*) FROM officer_assignments)::int AS n`,
      );
      expect(Number(counts.n)).toBe(0);
    });

    it('keeps officer types unique and well-formed', async () => {
      expect(
        await attempt(
          `INSERT INTO officer_types (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'talati', '{"en":"Talati"}', now())`,
        ),
      ).toMatch(/officer_types_code_check/);
      expect(
        await attempt(
          `INSERT INTO officer_types (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'ENG-2', '{"en":" engineer "}', now())`,
        ),
      ).toMatch(/officer_types_name_en_key/);
      expect(
        await attempt(
          `INSERT INTO officer_types (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'BLANK', '{}', now())`,
        ),
      ).toMatch(/officer_types_name_nonempty_check/);
    });

    it('posts officers only within an active, confirmed department’s area', async () => {
      expect(await officer('OT/001', 'DISTRICT', place.district)).toBeNull();
      expect(await officer('OT/002', 'TALUKA', place.taluka)).toBeNull();
      expect(await officer('OT/003', 'PANCHAYAT', place.gp)).toBeNull();
      expect(await officer('OT/004', 'STATE', place.state)).toMatch(/outside the department's area/);
      expect(await officer('OT/005', 'DISTRICT', otherDistrict)).toMatch(/outside the department's area/);
      expect(await officer('OT/001', 'DISTRICT', place.district)).toMatch(/employeeId_key/);
      expect(await officer('bad id!', 'DISTRICT', place.district)).toMatch(/employeeId_check/);
      await db.client.query(`UPDATE departments SET "isActive" = false WHERE id = $1`, [dept]);
      expect(await officer('OT/006', 'DISTRICT', place.district)).toMatch(/must be active and confirmed/);
      await db.client.query(`UPDATE departments SET "isActive" = true WHERE id = $1`, [dept]);
      // DEPARTMENT_OFFICER roles follow the same rule (new or changed assignments only).
      const role = (level: string, column: string, id: string) =>
        attempt(
          `INSERT INTO role_assignments (id, "userId", role, "scopeLevel", "${column}", "scopeKey", "departmentId", "grantedById")
           VALUES (gen_random_uuid(), $1, 'DEPARTMENT_OFFICER', $2::"ScopeLevel", $3::uuid, $2::text || ':' || $3::text, $4, $5)`,
          [actor, level, id, dept, granter],
        );
      const granter = (
        await one<{ id: string }>('SELECT id FROM users WHERE id <> $1 ORDER BY id LIMIT 1', [actor])
      ).id;
      expect(await role('DISTRICT', 'districtId', otherDistrict)).toMatch(/outside the department's area/);
      expect(await role('TALUKA', 'talukaId', place.taluka)).toBeNull();
      // The department cannot then move away from them.
      await db.client.query(`SELECT set_config('app.change_reason', 'Test move', true)`);
      expect(
        await attempt(`UPDATE departments SET "districtId" = $1 WHERE id = $2`, [otherDistrict, dept]),
      ).toMatch(/officers are posted outside the new area/);
      await db.client.query(`SELECT set_config('app.change_reason', '', true)`);
    });

    it('records appointments, transfers (with a reason), redesignations and status changes', async () => {
      const id = (
        await one<{ id: string }>(`SELECT id FROM department_officers WHERE "employeeId" = 'OT/002'`)
      ).id;
      const transfer = () =>
        attempt(
          `UPDATE department_officers SET "jurisdictionLevel" = 'PANCHAYAT', "talukaId" = NULL, "gramPanchayatId" = $1 WHERE id = $2`,
          [place.gp, id],
        );
      expect(await transfer()).toMatch(/needs app.change_reason/);
      await db.client.query(
        `SELECT set_config('app.change_reason', 'Posted to the Panchayat', true), set_config('app.effective_from', '2026-12-01', true)`,
      );
      expect(await transfer()).toBeNull();
      await db.client.query(
        `SELECT set_config('app.change_reason', '', true), set_config('app.effective_from', '', true)`,
      );
      expect(
        await attempt(
          `UPDATE department_officers SET designation = '{"en":"Senior Engineer"}' WHERE id = $1`,
          [id],
        ),
      ).toBeNull();
      expect(
        await attempt(`UPDATE department_officers SET status = 'ON_LEAVE' WHERE id = $1`, [id]),
      ).toBeNull();
      expect(
        await attempt(`UPDATE department_officers SET "officePhone" = '+91 2762 222222' WHERE id = $1`, [id]),
      ).toBeNull();
      const { rows } = await db.client.query<{
        action: string;
        reason: string | null;
        effective: string;
        actorId: string;
      }>(
        `SELECT action, reason, to_char("effectiveFrom", 'YYYY-MM-DD') AS effective, "actorId" FROM officer_assignments WHERE "officerId" = $1 ORDER BY id`,
        [id],
      );
      expect(rows.map((r) => r.action)).toEqual([
        'APPOINTED',
        'TRANSFERRED',
        'REDESIGNATED',
        'STATUS_CHANGED',
      ]);
      expect(rows[1]).toMatchObject({
        reason: 'Posted to the Panchayat',
        effective: '2026-12-01',
        actorId: actor,
      });
      expect(await attempt(`DELETE FROM officer_assignments WHERE "officerId" = $1`, [id])).toMatch(
        /append-only/,
      );
      const audit = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_logs WHERE "entityType" = 'department_officers' AND "entityId" = $1`,
        [id],
      );
      expect(audit.n).toBe(5);
    });

    it('accepts only a live, private, clean WebP as the photo, and protects it while in use', async () => {
      const id = (
        await one<{ id: string }>(`SELECT id FROM department_officers WHERE "employeeId" = 'OT/001'`)
      ).id;
      const file = async (overrides: Record<string, string> = {}) => {
        const f = { visibility: 'PRIVATE', scanStatus: 'CLEAN', mimeType: 'image/webp', ...overrides };
        return (
          await one<{ id: string }>(
            `INSERT INTO files (id, "storageKey", "originalName", "mimeType", "sizeBytes", sha256, visibility, "scanStatus")
             VALUES (gen_random_uuid(), 'officer-photos/' || gen_random_uuid() || '.webp', 'p.webp', $1, 10, repeat('a', 64),
                     $2::"FileVisibility", $3::"FileScanStatus") RETURNING id`,
            [f.mimeType, f.visibility, f.scanStatus],
          )
        ).id;
      };
      const setPhoto = (f: string | null) =>
        attempt(`UPDATE department_officers SET "photoFileId" = $1 WHERE id = $2`, [f, id]);
      expect(await setPhoto(await file({ visibility: 'PUBLIC' }))).toMatch(/photoFileId must be/);
      expect(await setPhoto(await file({ mimeType: 'image/jpeg' }))).toMatch(/photoFileId must be/);
      const photo = await file();
      expect(await setPhoto(photo)).toBeNull();
      expect(await attempt(`UPDATE files SET "deletedAt" = now() WHERE id = $1`, [photo])).toMatch(
        /in use as an image/,
      );
      expect(await setPhoto(null)).toBeNull();
      expect(await attempt(`UPDATE files SET "deletedAt" = now() WHERE id = $1`, [photo])).toBeNull();
    });
  });

  describe('villages under the taluka: upgrade of existing villages, then the new rules', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;
    const STATE = '00000000-0000-7000-8000-000000000001';
    const DISTRICT = '00000000-0000-7000-8000-000000000002';
    const TALUKA = '00000000-0000-7000-8000-000000000003';
    const GP = '00000000-0000-7000-8000-000000000004';
    const VILLAGE = '00000000-0000-7000-8000-000000000005';
    const digest = `SELECT
        (SELECT md5(string_agg(concat_ws('|', id, "gramPanchayatId", name::text, code, "isActive"), ',' ORDER BY id)) FROM villages) AS villages,
        (SELECT md5(string_agg(concat_ws('|', id, "homePanchayatId", "homeVillageId", "homeWardId"), ',' ORDER BY id)) FROM users) AS users,
        (SELECT md5(string_agg(concat_ws('|', id, "gramPanchayatId", "villageId"), ',' ORDER BY id)) FROM wards) AS wards`;

    async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.client.query('SAVEPOINT attempt');
      try {
        await db.client.query(sql, params);
        await db.client.query('RELEASE SAVEPOINT attempt');
        return null;
      } catch (error) {
        await db.client.query('ROLLBACK TO SAVEPOINT attempt');
        return (error as Error).message;
      }
    }
    const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      (await db.client.query<T>(sql, params)).rows[0];
    const addVillage = (name: string, taluka: string | null, gp: string | null, code: string | null = null) =>
      attempt(
        `INSERT INTO villages (id, "talukaId", "gramPanchayatId", name, code, "updatedAt")
         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::jsonb, $4::text, now())`,
        [taluka, gp, JSON.stringify({ en: name }), code],
      );

    let before: Record<string, string>;
    let otherTaluka: string;
    let otherGp: string;
    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      for (const sql of V03) await db.client.query(sql);
      for (const sql of V04) await db.client.query(sql);
      for (const sql of [PROFILE, GEOGRAPHY, DEPARTMENTS, OFFICERS]) await db.client.query(sql);
      before = (await db.client.query<Record<string, string>>(digest)).rows[0];
      await db.client.query(VILLAGES);
      await db.client.query('BEGIN');
      otherTaluka = (
        await one<{ id: string }>(
          `INSERT INTO talukas (id, "districtId", "stateId", name, "updatedAt")
           VALUES (gen_random_uuid(), $1, $2, '{"en":"Kadi"}', now()) RETURNING id`,
          [DISTRICT, STATE],
        )
      ).id;
      otherGp = (
        await one<{ id: string }>(
          `INSERT INTO gram_panchayats (id, "talukaId", "districtId", "stateId", name, slug, "updatedAt")
           VALUES (gen_random_uuid(), $1, $2, $3, '{"en":"Daran"}', 'daran-test', now()) RETURNING id`,
          [otherTaluka, DISTRICT, STATE],
        )
      ).id;
    });
    afterAll(async () => {
      await db.client.query('ROLLBACK');
    });

    it('keeps every village, resident and ward as it was, with the taluka taken from its Panchayat', async () => {
      expect(before.villages).toBeTruthy();
      expect((await db.client.query<Record<string, string>>(digest)).rows[0]).toEqual(before);
      expect(
        await one(
          `SELECT "talukaId", "districtId", "stateId", "gramPanchayatId" FROM villages WHERE id = $1`,
          [VILLAGE],
        ),
      ).toEqual({ talukaId: TALUKA, districtId: DISTRICT, stateId: STATE, gramPanchayatId: GP });
      expect(await one(`SELECT count(*)::int AS n FROM villages WHERE "talukaId" IS NULL`)).toEqual({ n: 0 });
    });

    it('allows a village without a Panchayat, which Panchayat data still cannot refer to', async () => {
      expect(await addVillage('Unlinked', TALUKA, null)).toBeNull();
      const v = await one<{ id: string; districtId: string; stateId: string }>(
        `SELECT id, "districtId", "stateId" FROM villages WHERE name ->> 'en' = 'Unlinked'`,
      );
      expect(v).toMatchObject({ districtId: DISTRICT, stateId: STATE });
      // As before: only the Panchayat given; the taluka comes from it.
      expect(await addVillage('Old Style', null, GP)).toBeNull();
      expect(await one(`SELECT "talukaId" FROM villages WHERE name ->> 'en' = 'Old Style'`)).toEqual({
        talukaId: TALUKA,
      });
      expect(await addVillage('Nowhere', null, null)).toMatch(/violates not-null constraint/);
      expect(
        await attempt(
          `INSERT INTO wards (id, "gramPanchayatId", "villageId", number, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 9, now())`,
          [GP, v.id],
        ),
      ).toMatch(/wards_villageId_gramPanchayatId_fkey/);
      expect(
        await attempt(
          `UPDATE users SET "homeVillageId" = $1 WHERE id = '00000000-0000-7000-8000-000000000010'`,
          [v.id],
        ),
      ).toMatch(/users_homeVillageId_homePanchayatId_fkey/);
    });

    it('links a Panchayat once, in the same taluka, and never moves a village or its Panchayat', async () => {
      expect(await addVillage('Linkable', TALUKA, null)).toBeNull();
      const id = (await one<{ id: string }>(`SELECT id FROM villages WHERE name ->> 'en' = 'Linkable'`)).id;
      const setGp = (gp: string | null) =>
        attempt(`UPDATE villages SET "gramPanchayatId" = $1::uuid WHERE id = $2`, [gp, id]);
      expect(await setGp(otherGp)).toMatch(/Gram Panchayat is in another taluka/);
      expect(await addVillage('Elsewhere', TALUKA, otherGp)).toMatch(/Gram Panchayat is in another taluka/);
      expect(await setGp(GP)).toBeNull();
      expect(await setGp(null)).toMatch(/cannot be changed or removed/);
      expect(
        await attempt(`UPDATE villages SET "talukaId" = $1 WHERE id = $2`, [otherTaluka, VILLAGE]),
      ).toMatch(/cannot move to another taluka/);
      expect(
        await attempt(`UPDATE gram_panchayats SET "talukaId" = $1 WHERE id = $2`, [otherTaluka, GP]),
      ).toMatch(/with villages cannot move/);
    });

    it('keeps names and codes unique within the taluka, whatever the Panchayat', async () => {
      expect(await addVillage('  SAMPLE ', TALUKA, null)).toMatch(/villages_name_en_key/);
      expect(await addVillage('Sample', otherTaluka, null)).toBeNull();
      expect(await addVillage('Coded One', TALUKA, GP, 'C-1')).toBeNull();
      expect(await addVillage('Coded Two', TALUKA, null, 'C-1')).toMatch(/villages_talukaId_code_key/);
      expect(await addVillage('Coded Three', otherTaluka, otherGp, 'C-1')).toBeNull();
    });
  });

  it('villages under the taluka refuses names used twice in one taluka, changing nothing', async () => {
    const { client } = await freshDatabase();
    await client.query(V01);
    await client.query(fixture('v01-sample-data.sql'));
    await client.query(V02);
    for (const sql of V03) await client.query(sql);
    for (const sql of V04) await client.query(sql);
    for (const sql of [PROFILE, GEOGRAPHY, DEPARTMENTS, OFFICERS]) await client.query(sql);
    // Allowed until now: the same village name in two Panchayats of one taluka.
    await client.query(
      `INSERT INTO gram_panchayats (id, "talukaId", "districtId", "stateId", name, slug, "updatedAt")
       SELECT gen_random_uuid(), "talukaId", "districtId", "stateId", '{"en":"Second Gram"}', 'second-gram', now()
         FROM gram_panchayats ORDER BY id LIMIT 1`,
    );
    await client.query(
      `INSERT INTO villages (id, "gramPanchayatId", name, "updatedAt")
       SELECT gen_random_uuid(), id, '{"en":"SAMPLE"}', now() FROM gram_panchayats WHERE slug = 'second-gram'`,
    );
    await expect(client.query(VILLAGES)).rejects.toThrow(
      /village name\(s\) are used twice in the same taluka/,
    );
    const { rows } = await client.query<{ columns: number }>(
      `SELECT count(*)::int AS columns FROM information_schema.columns WHERE table_name = 'villages' AND column_name = 'talukaId'`,
    );
    expect(rows[0].columns).toBe(0);
  });

  describe('countries: every existing state under India, then the new rules', () => {
    let db: Awaited<ReturnType<typeof freshDatabase>>;
    const digest = `SELECT md5(string_agg(concat_ws('|', id, code, name::text, "isActive"), ',' ORDER BY id)) AS states FROM states`;
    async function attempt(sql: string, params: unknown[] = []): Promise<string | null> {
      await db.client.query('SAVEPOINT attempt');
      try {
        await db.client.query(sql, params);
        await db.client.query('RELEASE SAVEPOINT attempt');
        return null;
      } catch (error) {
        await db.client.query('ROLLBACK TO SAVEPOINT attempt');
        return (error as Error).message;
      }
    }
    const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      (await db.client.query<T>(sql, params)).rows[0];
    const addState = (code: string, name: string, country: string | null = null) =>
      attempt(
        `INSERT INTO states (id, "countryId", code, name, "updatedAt") VALUES (gen_random_uuid(), $1::uuid, $2, $3::jsonb, now())`,
        [country, code, JSON.stringify({ en: name })],
      );

    let before: { states: string };
    beforeAll(async () => {
      db = await freshDatabase();
      await db.client.query(V01);
      await db.client.query(fixture('v01-sample-data.sql'));
      await db.client.query(V02);
      for (const sql of V03) await db.client.query(sql);
      for (const sql of V04) await db.client.query(sql);
      for (const sql of [PROFILE, GEOGRAPHY, DEPARTMENTS, OFFICERS, VILLAGES]) await db.client.query(sql);
      before = await one<{ states: string }>(digest);
      await db.client.query(COUNTRIES);
      await db.client.query('BEGIN');
    });
    afterAll(async () => {
      await db.client.query('ROLLBACK');
    });

    it('adds India and puts every existing state under it, changing nothing else', async () => {
      expect(before.states).toBeTruthy();
      expect(await one(digest)).toEqual(before);
      expect(await one(`SELECT code, name, "isActive" FROM countries`)).toEqual({
        code: 'IN',
        name: { en: 'India', gu: 'ભારત' },
        isActive: true,
      });
      expect(
        await one(
          `SELECT count(*)::int AS n FROM states s JOIN countries c ON c.id = s."countryId" WHERE c.code <> 'IN'`,
        ),
      ).toEqual({ n: 0 });
    });

    it('defaults a new state to the only country, and needs one once there are several', async () => {
      expect(await addState('QA', 'Quiet State')).toBeNull();
      const other = (
        await one<{ id: string }>(
          `INSERT INTO countries (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'NP', '{"en":"Nepal"}', now()) RETURNING id`,
        )
      ).id;
      expect(await addState('QB', 'Another State')).toMatch(/countryId/);
      // State names are unique within a country, not across countries.
      expect(await addState('QC', 'quiet state', other)).toBeNull();
      expect(
        await addState(
          'QD',
          'QUIET STATE',
          (await one<{ id: string }>(`SELECT id FROM countries WHERE code = 'IN'`)).id,
        ),
      ).toMatch(/states_name_en_key/);
    });

    it('checks country codes and names, and audits changes', async () => {
      const add = (code: string, name: object) =>
        attempt(
          `INSERT INTO countries (id, code, name, "updatedAt") VALUES (gen_random_uuid(), $1, $2, now())`,
          [code, JSON.stringify(name)],
        );
      expect(await add('in', { en: 'Lower' })).toMatch(/countries_code_check/);
      expect(await add('IND', { en: 'Three' })).toMatch(/value too long|countries_code_check/);
      expect(await add('IN', { en: 'Again' })).toMatch(/countries_code_key/);
      expect(await add('BT', { en: ' INDIA ' })).toMatch(/countries_name_en_key/);
      expect(await add('BT', {})).toMatch(/countries_name_nonempty_check/);
      expect(await add('BT', { xx: 'Bhutan' })).toMatch(/Unregistered language/);
      const actor = (await one<{ id: string }>('SELECT id FROM users ORDER BY id LIMIT 1')).id;
      await db.client.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      expect(await add('BT', { en: 'Bhutan' })).toBeNull();
      expect(
        await one(
          `SELECT "actorId" FROM audit_logs WHERE action = 'countries.insert' ORDER BY id DESC LIMIT 1`,
        ),
      ).toEqual({
        actorId: actor,
      });
    });
  });

  it('refuses a database that is not UTF-8', async () => {
    const { client } = await freshDatabase({ encoding: 'SQL_ASCII' });
    await client.query(V01);
    await expect(client.query(V02)).rejects.toThrow(/database encoding must be UTF8/);
  });

  it('leaves no drift between the migrations and the Prisma schema', () => {
    // --exit-code: 0 = identical, 2 = differences (execFileSync throws on non-zero).
    const output = execFileSync(
      'npx',
      [
        'prisma',
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema',
        '--exit-code',
      ],
      { cwd: ROOT, env: process.env, encoding: 'utf8', stdio: 'pipe' },
    );
    expect(output).toMatch(/No difference detected|empty migration/i);
  });

  it('keeps the audit hash chain intact under concurrent writers', async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
    try {
      const { rows: start } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_logs');
      await Promise.all(
        Array.from({ length: 10 }, async (_, worker) => {
          for (let i = 0; i < 20; i++) {
            await pool.query(
              `INSERT INTO audit_logs (action, "entityType", "entityId") VALUES ('TEST', 'Concurrency', $1)`,
              [`${worker}-${i}`],
            );
          }
        }),
      );
      const { rows } = await pool.query<{ n: number; broken: string | null }>(
        'SELECT count(*)::int AS n, audit_logs_verify_chain() AS broken FROM audit_logs',
      );
      expect(rows[0]).toEqual({ n: start[0].n + 200, broken: null });
    } finally {
      await pool.end();
    }
  });
});
