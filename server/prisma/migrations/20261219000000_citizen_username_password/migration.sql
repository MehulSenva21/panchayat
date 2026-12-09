-- Citizen username and password: schema only (approved 2026-12-09, citizen authentication Phase 2).
-- Additive: one new enum, one nullable column on "users", two new tables. No existing row is changed:
-- every existing account keeps username NULL and has no password. Sign-in, registration and erasure
-- code arrive in Phase 3; until then nothing writes these columns and tables.
--
-- Rules kept by the database:
--   * a username is 4–30 characters of a–z 0–9 . _, starts with a letter, has no ".." or "__" and does
--     not end in "." or "_". Only the normalized (lower-case) form can be stored, so the plain unique
--     index users_username_key is case-insensitive;
--   * a username is assigned once and never changed or removed. The only exception is erasure, which
--     moves it to username_reservations in the same transaction;
--   * no username is ever both held by an account and reserved. A SYSTEM reservation also blocks the
--     same name written with or without "." and "_" (super.admin, superadmin);
--   * an erased account holds no username and no password;
--   * a password row is an argon2id hash in PHC form, for a live account that has a username.

-- ===== Pre-checks ==============================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'username')
     OR to_regclass('user_passwords') IS NOT NULL
     OR to_regclass('username_reservations') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_type
                 WHERE typname = 'UsernameReservationReason' AND typnamespace = current_schema()::regnamespace) THEN
    RAISE EXCEPTION 'citizen_username_password: a username column, password table or reservation table already exists; this migration was applied in part';
  END IF;
END $$;

-- ===== Structure (matches prisma migrate diff) =================================

-- CreateEnum
CREATE TYPE "UsernameReservationReason" AS ENUM ('SYSTEM', 'ACCOUNT_ERASED');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "username" VARCHAR(30);

-- CreateTable
CREATE TABLE "user_passwords" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "passwordHash" VARCHAR(255) NOT NULL,
    "passwordChangedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "user_passwords_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "username_reservations" (
    "id" UUID NOT NULL,
    "normalizedUsername" VARCHAR(30) NOT NULL,
    "reason" "UsernameReservationReason" NOT NULL,
    "reservedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "username_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_passwords_userId_key" ON "user_passwords"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "username_reservations_normalizedUsername_key" ON "username_reservations"("normalizedUsername");

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- AddForeignKey
ALTER TABLE "user_passwords" ADD CONSTRAINT "user_passwords_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ===== Username form ===========================================================

-- The approved form of a normalized username (D6, O1). Upper case, spaces and other characters are
-- refused, so the API must normalize (trim, lower-case) before storing; the database never rewrites.
CREATE FUNCTION username_is_valid(name text) RETURNS boolean
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT name ~ '^[a-z][a-z0-9._]{2,28}[a-z0-9]$'
     AND strpos(name, '..') = 0
     AND strpos(name, '__') = 0
$$;

-- The name without "." and "_": a SYSTEM reservation blocks every username with the same skeleton.
CREATE FUNCTION username_skeleton(name text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT translate(name, '._', '')
$$;

ALTER TABLE "users" ADD CONSTRAINT "users_username_check"
  CHECK ("username" IS NULL OR username_is_valid("username"));

-- An erased account holds no username: erasure moves it to username_reservations.
ALTER TABLE "users" ADD CONSTRAINT "users_erased_username_check"
  CHECK ("deletedAt" IS NULL OR "username" IS NULL);

ALTER TABLE "username_reservations" ADD CONSTRAINT "username_reservations_username_check"
  CHECK (username_is_valid("normalizedUsername"));

-- ===== Claiming a name =========================================================

-- Every write that claims a name (a new username, a new reservation) runs under one transaction-level
-- advisory lock per skeleton, so a registration and a reservation of the same name are serialised.
-- After the lock the checks read with a fresh snapshot, which READ COMMITTED gives and REPEATABLE READ
-- or SERIALIZABLE would not; such writes are therefore refused outside READ COMMITTED.
CREATE FUNCTION username_claim_lock(name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'usernames can only be assigned or reserved in a READ COMMITTED transaction'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('username:' || username_skeleton(name)));
END $$;

-- ===== Username immutability ===================================================

-- NULL -> a valid username: allowed (once: it can never go back to NULL on a live account).
-- Same value again: allowed. Any other change, including a change of letter case only ('ramesh' ->
-- 'Ramesh') or removal, is refused. The value is compared exactly as stored; it is not normalized here,
-- so a case-only change is a change and is refused before the format CHECK runs.
-- Removal is allowed only by erasure: the row is being erased (deletedAt set) and the same name has
-- already been reserved as ACCOUNT_ERASED in this transaction.
CREATE FUNCTION users_username_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."username" IS NULL OR NEW."username" IS NOT DISTINCT FROM OLD."username" THEN
    RETURN NEW;
  END IF;
  IF NEW."username" IS NULL
     AND NEW."deletedAt" IS NOT NULL
     AND EXISTS (SELECT 1 FROM username_reservations r
                  WHERE r."normalizedUsername" = OLD."username" AND r.reason = 'ACCOUNT_ERASED') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'users: a username cannot be changed or removed once assigned'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'users_username_immutable';
END $$;

CREATE TRIGGER "users_username_immutable" BEFORE UPDATE OF "username" ON "users"
  FOR EACH ROW EXECUTE FUNCTION users_username_immutable();

-- A newly assigned username must not be reserved: not an erased account's name, and not a SYSTEM name
-- or its variant with or without "." and "_". (Fires after users_username_immutable: name order.)
CREATE FUNCTION users_username_reserved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."username" IS NULL
     OR (TG_OP = 'UPDATE' AND NEW."username" IS NOT DISTINCT FROM OLD."username") THEN
    RETURN NEW;
  END IF;
  PERFORM username_claim_lock(NEW."username");
  IF EXISTS (SELECT 1 FROM username_reservations r
              WHERE r."normalizedUsername" = NEW."username"
                 OR (r.reason = 'SYSTEM'
                     AND username_skeleton(r."normalizedUsername") = username_skeleton(NEW."username"))) THEN
    RAISE EXCEPTION 'users: this username is reserved'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'users_username_reserved';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "users_username_reserved" BEFORE INSERT OR UPDATE OF "username" ON "users"
  FOR EACH ROW EXECUTE FUNCTION users_username_reserved();

-- ===== Reservations ============================================================

-- A SYSTEM name cannot be reserved while an account holds it (or its variant). An ACCOUNT_ERASED name
-- is still held by the account being erased when it is reserved; the deferred check below makes sure
-- that account has released it by the end of the transaction.
CREATE FUNCTION username_reservations_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM username_claim_lock(NEW."normalizedUsername");
  IF NEW.reason = 'SYSTEM' AND EXISTS (
       SELECT 1 FROM users u
        WHERE u."username" IS NOT NULL
          AND username_skeleton(u."username") = username_skeleton(NEW."normalizedUsername")) THEN
    RAISE EXCEPTION 'username_reservations: an account already holds this name'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'username_reservations_held';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "username_reservations_claim" BEFORE INSERT ON "username_reservations"
  FOR EACH ROW EXECUTE FUNCTION username_reservations_claim();

-- At commit: no reserved name is still held by an account.
CREATE FUNCTION username_reservations_released() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM users u WHERE u."username" = NEW."normalizedUsername") THEN
    RAISE EXCEPTION 'username_reservations: a reserved name is still held by an account'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'username_reservations_held';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "username_reservations_released" AFTER INSERT ON "username_reservations"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION username_reservations_released();

-- Reservations are never edited. ACCOUNT_ERASED rows are permanent (D2); SYSTEM rows may be deleted
-- (by a migration) to release a reserved word.
CREATE FUNCTION username_reservations_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.reason = 'SYSTEM' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'username_reservations: % is not allowed on this row', TG_OP
    USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER "username_reservations_fixed" BEFORE UPDATE OR DELETE ON "username_reservations"
  FOR EACH ROW EXECUTE FUNCTION username_reservations_fixed();

CREATE FUNCTION username_reservations_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'username_reservations cannot be truncated' USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER "username_reservations_no_truncate" BEFORE TRUNCATE ON "username_reservations"
  FOR EACH STATEMENT EXECUTE FUNCTION username_reservations_no_truncate();

-- ===== Passwords ===============================================================

-- Only an argon2id hash in PHC string form (salt at least 8 bytes, hash at least 16 bytes, unpadded
-- base64): plain text, or any other scheme, is refused.
ALTER TABLE "user_passwords" ADD CONSTRAINT "user_passwords_hash_check" CHECK (
  "passwordHash" ~ '^\$argon2id\$v=19\$m=[1-9][0-9]*,t=[1-9][0-9]*,p=[1-9][0-9]*\$[A-Za-z0-9+/]{11,}\$[A-Za-z0-9+/]{22,}$');

ALTER TABLE "user_passwords" ADD CONSTRAINT "user_passwords_changed_check"
  CHECK ("passwordChangedAt" >= "createdAt");

-- A password belongs to a live account that has a username, and never moves to another account.
-- The account row is locked (FOR SHARE) so a concurrent erasure waits and then sees the password.
-- An unknown userId is left to the foreign key, which refuses it.
CREATE FUNCTION user_passwords_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."userId" IS DISTINCT FROM OLD."userId" THEN
      RAISE EXCEPTION 'user_passwords: a password cannot move to another account'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT u."deletedAt", u."username" INTO owner FROM users u WHERE u.id = NEW."userId" FOR SHARE;
  IF FOUND AND (owner."deletedAt" IS NOT NULL OR owner."username" IS NULL) THEN
    RAISE EXCEPTION 'user_passwords: only a live account with a username can have a password'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "user_passwords_owner" BEFORE INSERT OR UPDATE OF "userId" ON "user_passwords"
  FOR EACH ROW EXECUTE FUNCTION user_passwords_owner();

-- Erasure removes the password first.
CREATE FUNCTION users_erased_password() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."deletedAt" IS NOT NULL AND OLD."deletedAt" IS NULL
     AND EXISTS (SELECT 1 FROM user_passwords p WHERE p."userId" = NEW.id) THEN
    RAISE EXCEPTION 'users: remove the password before erasing the account'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "users_erased_password" BEFORE UPDATE OF "deletedAt" ON "users"
  FOR EACH ROW EXECUTE FUNCTION users_erased_password();

-- ===== Reserved words ==========================================================

-- Official titles and system words (O1). Each also blocks its variants with or without "." and "_".
-- Further words are added by later migrations.
INSERT INTO "username_reservations" ("id", "normalizedUsername", "reason") VALUES
  (gen_random_uuid(), 'admin',          'SYSTEM'),
  (gen_random_uuid(), 'administrator',  'SYSTEM'),
  (gen_random_uuid(), 'superadmin',     'SYSTEM'),
  (gen_random_uuid(), 'super_admin',    'SYSTEM'),
  (gen_random_uuid(), 'sarpanch',       'SYSTEM'),
  (gen_random_uuid(), 'up_sarpanch',    'SYSTEM'),
  (gen_random_uuid(), 'talati',         'SYSTEM'),
  (gen_random_uuid(), 'talati_mantri',  'SYSTEM'),
  (gen_random_uuid(), 'panchayat',      'SYSTEM'),
  (gen_random_uuid(), 'gram_panchayat', 'SYSTEM'),
  (gen_random_uuid(), 'officer',        'SYSTEM'),
  (gen_random_uuid(), 'official',       'SYSTEM'),
  (gen_random_uuid(), 'support',        'SYSTEM'),
  (gen_random_uuid(), 'system',         'SYSTEM'),
  (gen_random_uuid(), 'root',           'SYSTEM');
