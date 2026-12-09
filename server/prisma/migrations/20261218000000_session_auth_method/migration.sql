-- Session sign-in method (approved 2026-12-09, citizen authentication Phase 1). Additive: a new enum
-- and a nullable column on "sessions". No existing row is changed: sessions created before this
-- migration keep authMethod NULL, which the API treats as a citizen session (so officials sign in
-- once more through the official sign-in before using administration endpoints).
--
-- Rules kept by the database:
--   * a session's sign-in method never changes after the session is created (no upgrade from a
--     citizen session to an official one by any UPDATE);
--   * every session of one refresh-token family has the same sign-in method (a refresh copies it; a
--     successor with another method is refused).

-- ===== Pre-checks ==============================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AuthMethod' AND typnamespace = current_schema()::regnamespace) THEN
    RAISE EXCEPTION 'session_auth_method: the AuthMethod type already exists; this migration was applied in part';
  END IF;
END $$;

-- ===== Structure (matches prisma migrate diff) =================================

-- CreateEnum
CREATE TYPE "AuthMethod" AS ENUM ('STAFF_OTP', 'OTP_SMS');

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "authMethod" "AuthMethod";

-- ===== Rules ===================================================================

CREATE FUNCTION sessions_auth_method_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."authMethod" IS DISTINCT FROM OLD."authMethod" THEN
      RAISE EXCEPTION 'sessions: the sign-in method of a session cannot be changed'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM sessions s
     WHERE s."familyId" = NEW."familyId"
       AND s.id <> NEW.id
       AND s."authMethod" IS DISTINCT FROM NEW."authMethod"
  ) THEN
    RAISE EXCEPTION 'sessions: a refreshed session must keep the sign-in method of its family'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER sessions_auth_method_fixed
  BEFORE INSERT OR UPDATE OF "authMethod" ON sessions
  FOR EACH ROW EXECUTE FUNCTION sessions_auth_method_fixed();
