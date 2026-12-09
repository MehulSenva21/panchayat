-- =============================================================================
-- v0.3 (part 2 of 2): configurable RBAC and notification targeting - defaults and rules.
--
-- Runs after 20261208000000_rbac_notifications has committed the new enum values.
-- Prisma does not introspect CHECKs, triggers or functions, so they cause no schema drift.
-- =============================================================================

-- ===== 1. Default role permissions (platform-wide, stateId NULL) ===============
-- A state may override any row with its own GRANT or REVOKE (stateId set). Designations
-- (SARPANCH, UP_SARPANCH, TALATI ...) get no administrative permission; PANCHAYAT_ADMIN is a
-- separate role that must be assigned explicitly.
INSERT INTO "role_permissions" ("id", "role", "permissionKey", "updatedAt")
SELECT gen_random_uuid(), d.role::"Role", d.key, now()
FROM (
  SELECT 'SUPER_ADMIN' AS role, key FROM permissions
  UNION ALL
  SELECT 'STATE_ADMIN', key FROM permissions WHERE key <> 'localization.languages.manage'
  UNION ALL
  SELECT r, k FROM unnest(ARRAY['DISTRICT_ADMIN', 'TALUKA_ADMIN']) r,
                   unnest(ARRAY['users.read', 'roles.assign', 'content.read-unpublished', 'content.verify', 'finance.read',
                                'grievances.read', 'grievances.assign', 'projects.manage', 'files.read-private', 'audit.read',
                                'reports.read']) k
  UNION ALL
  SELECT 'PANCHAYAT_ADMIN', k FROM unnest(ARRAY[
    'users.read', 'users.manage', 'roles.assign', 'panchayat.profile.manage', 'geography.manage', 'translations.edit',
    'content.read-unpublished', 'content.create', 'content.submit', 'content.publish', 'media.manage', 'media.publish',
    'projects.manage', 'projects.publish', 'gram-sabha.manage', 'announcements.manage', 'announcements.publish',
    'notifications.broadcast', 'grievances.read', 'grievances.assign', 'files.read-private', 'reports.read']) k
  UNION ALL
  SELECT r, k FROM unnest(ARRAY['SARPANCH', 'UP_SARPANCH']) r,
                   unnest(ARRAY['content.read-unpublished', 'content.approve', 'finance.read', 'finance.approve',
                                'grievances.read', 'grievances.assign', 'grievances.resolve', 'projects.manage',
                                'gram-sabha.manage', 'announcements.manage', 'files.read-private', 'reports.read']) k
  UNION ALL
  SELECT 'TALATI', k FROM unnest(ARRAY[
    'content.read-unpublished', 'content.create', 'content.submit', 'content.verify', 'content.publish', 'translations.edit',
    'finance.read', 'finance.create', 'finance.publish', 'grievances.read', 'grievances.assign', 'grievances.acknowledge',
    'grievances.act', 'grievances.resolve', 'projects.manage', 'projects.publish', 'gram-sabha.manage',
    'announcements.manage', 'announcements.publish', 'notifications.broadcast', 'files.read-private', 'reports.read']) k
  UNION ALL
  SELECT 'WARD_MEMBER', k FROM unnest(ARRAY['grievances.read', 'reports.read']) k
  UNION ALL
  SELECT 'OPERATOR', k FROM unnest(ARRAY['content.read-unpublished', 'content.create', 'content.submit', 'translations.edit',
                                         'media.manage', 'finance.create']) k
  UNION ALL
  SELECT 'FINANCE_MANAGER', k FROM unnest(ARRAY['finance.read', 'finance.create', 'reports.read']) k
  UNION ALL
  SELECT 'CONTENT_MANAGER', k FROM unnest(ARRAY['content.read-unpublished', 'content.create', 'content.submit',
                                                'translations.edit', 'media.manage', 'announcements.manage']) k
  UNION ALL
  SELECT 'DEPARTMENT_OFFICER', k FROM unnest(ARRAY['grievances.read', 'grievances.acknowledge', 'grievances.act']) k
  UNION ALL
  SELECT 'AUDITOR', k FROM unnest(ARRAY['users.read', 'content.read-unpublished', 'finance.read', 'grievances.read',
                                        'files.read-private', 'audit.read', 'reports.read']) k
  UNION ALL
  SELECT 'VILLAGER', k FROM unnest(ARRAY['grievances.submit', 'profile.manage-own']) k
) d;

-- ===== 2. Permissions catalogue and role permissions ==========================

ALTER TABLE "permissions" ADD CONSTRAINT "permissions_key_check"
  CHECK ("key" ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$');
ALTER TABLE "permissions" ADD CONSTRAINT "permissions_kind_check"
  CHECK (NOT ("isAdministrative" AND "isReadOnly"));
ALTER TABLE "permissions" ADD CONSTRAINT "permissions_description_l10n_check" CHECK (localized_text_is_valid("description"));
ALTER TABLE "permissions" ADD CONSTRAINT "permissions_description_nonempty_check" CHECK ("description" <> '{}'::jsonb);
CREATE TRIGGER "permissions_l10n_languages" BEFORE INSERT OR UPDATE ON "permissions"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('description');

-- Platform defaults only grant; REVOKE exists to take a default away in one state.
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_effect_check"
  CHECK ("stateId" IS NOT NULL OR "effect" = 'GRANT');

CREATE FUNCTION role_permissions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p permissions%ROWTYPE;
BEGIN
  IF NEW.effect = 'REVOKE' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO p FROM permissions WHERE key = NEW."permissionKey";
  IF p."isAdministrative" AND NEW.role NOT IN ('SUPER_ADMIN', 'STATE_ADMIN', 'DISTRICT_ADMIN', 'TALUKA_ADMIN', 'PANCHAYAT_ADMIN') THEN
    RAISE EXCEPTION 'Administrative permission % cannot be given to role %; assign an administrator role or grant it to one person',
      NEW."permissionKey", NEW.role USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.role = 'AUDITOR' AND NOT p."isReadOnly" THEN
    RAISE EXCEPTION 'AUDITOR may only hold read-only permissions (not %)', NEW."permissionKey" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "role_permissions_guard" BEFORE INSERT OR UPDATE ON "role_permissions"
  FOR EACH ROW EXECUTE FUNCTION role_permissions_guard();

-- Re-classifying a catalogue entry must not leave a role holding something it may not hold.
CREATE FUNCTION permissions_kind_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."isAdministrative" AND NOT OLD."isAdministrative" AND EXISTS (
       SELECT 1 FROM role_permissions WHERE "permissionKey" = NEW.key AND effect = 'GRANT'
          AND role NOT IN ('SUPER_ADMIN', 'STATE_ADMIN', 'DISTRICT_ADMIN', 'TALUKA_ADMIN', 'PANCHAYAT_ADMIN')) THEN
    RAISE EXCEPTION 'Permission % is held by non-administrator roles; remove those first', NEW.key USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."isReadOnly" AND NOT NEW."isReadOnly" AND EXISTS (
       SELECT 1 FROM role_permissions WHERE "permissionKey" = NEW.key AND effect = 'GRANT' AND role = 'AUDITOR') THEN
    RAISE EXCEPTION 'Permission % is held by AUDITOR; remove it first', NEW.key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "permissions_kind_guard" BEFORE UPDATE OF "isAdministrative", "isReadOnly" ON "permissions"
  FOR EACH ROW EXECUTE FUNCTION permissions_kind_guard();

-- ===== 3. Role assignments =====================================================

-- VILLAGER is implicit: every registered citizen has it; it is never stored.
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_villager_check" CHECK ("role" <> 'VILLAGER');
-- A DEPARTMENT_OFFICER always belongs to one department; no other role names one.
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_department_check"
  CHECK (("departmentId" IS NOT NULL) = ("role" = 'DEPARTMENT_OFFICER'));
-- Which scope each role can be held at.
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_role_scope_check" CHECK (
  CASE "role"
    WHEN 'SUPER_ADMIN'        THEN "scopeLevel" = 'NATIONAL'
    WHEN 'STATE_ADMIN'        THEN "scopeLevel" = 'STATE'
    WHEN 'DISTRICT_ADMIN'     THEN "scopeLevel" = 'DISTRICT'
    WHEN 'TALUKA_ADMIN'       THEN "scopeLevel" = 'TALUKA'
    WHEN 'FINANCE_MANAGER'    THEN "scopeLevel" IN ('STATE', 'PANCHAYAT')
    WHEN 'CONTENT_MANAGER'    THEN "scopeLevel" IN ('STATE', 'PANCHAYAT')
    WHEN 'DEPARTMENT_OFFICER' THEN "scopeLevel" <> 'NATIONAL'
    WHEN 'AUDITOR'            THEN "scopeLevel" <> 'NATIONAL'
    ELSE true
  END);

-- An officer cannot be attached to a department that was merged away.
CREATE FUNCTION role_assignments_department_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."departmentId" IS NOT NULL AND NEW."revokedAt" IS NULL
     AND (SELECT "reviewStatus" FROM departments WHERE id = NEW."departmentId") = 'MERGED' THEN
    RAISE EXCEPTION 'Department % was merged; assign the officer to the department it was merged into', NEW."departmentId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "role_assignments_department" BEFORE INSERT OR UPDATE OF "departmentId", "revokedAt" ON "role_assignments"
  FOR EACH ROW EXECUTE FUNCTION role_assignments_department_guard();

-- ===== 4. Audit history for every RBAC change ==================================
-- Written in the same transaction as the change; the actor comes from app.actor_id (set by
-- the API per request) or, failing that, from the row itself.
CREATE FUNCTION rbac_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  before jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  after  jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  rec    jsonb := COALESCE(after, before);
  actor  uuid  := COALESCE(NULLIF(current_setting('app.actor_id', true), '')::uuid,
                           (rec ->> 'updatedById')::uuid, (rec ->> 'revokedById')::uuid, (rec ->> 'grantedById')::uuid);
BEGIN
  INSERT INTO audit_logs ("actorId", action, "entityType", "entityId", "gramPanchayatId", changes, "requestId")
  VALUES (actor, TG_TABLE_NAME || '.' || lower(TG_OP), TG_TABLE_NAME, rec ->> 'id',
          (rec ->> 'gramPanchayatId')::uuid, jsonb_build_object('before', before, 'after', after),
          NULLIF(current_setting('app.request_id', true), ''));
  RETURN NULL;
END $$;
CREATE TRIGGER "role_permissions_audit" AFTER INSERT OR UPDATE OR DELETE ON "role_permissions"
  FOR EACH ROW EXECUTE FUNCTION rbac_audit();
CREATE TRIGGER "role_assignments_audit" AFTER INSERT OR UPDATE OR DELETE ON "role_assignments"
  FOR EACH ROW EXECUTE FUNCTION rbac_audit();
CREATE TRIGGER "permission_grants_audit" AFTER INSERT OR UPDATE OR DELETE ON "permission_grants"
  FOR EACH ROW EXECUTE FUNCTION rbac_audit();

-- ===== 5. Users: home place ====================================================

-- Composite foreign keys are not checked when one column is NULL, so a home village, ward or
-- locality needs the home Panchayat to be set.
ALTER TABLE "users" ADD CONSTRAINT "users_home_place_check" CHECK (
  "homePanchayatId" IS NOT NULL OR ("homeVillageId" IS NULL AND "homeWardId" IS NULL AND "homeLocalityId" IS NULL));

DROP TRIGGER "users_place" ON "users";
CREATE TRIGGER "users_place" BEFORE INSERT OR UPDATE OF "homeVillageId", "homeWardId", "homeLocalityId" ON "users"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('homeVillageId', 'homeWardId', 'homeLocalityId');

-- Moving a ward or locality must not strand users, subscriptions or broadcasts that use it.
CREATE OR REPLACE FUNCTION wards_village_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."villageId" IS NOT NULL AND NEW."villageId" IS DISTINCT FROM OLD."villageId" AND (
       EXISTS (SELECT 1 FROM localities WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM projects   WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM grievances WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM events     WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM users      WHERE "homeWardId" = NEW.id AND "homeVillageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM notification_subscriptions WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM notification_broadcasts    WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId")) THEN
    RAISE EXCEPTION 'Ward % is used with another village; move those records first', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION localities_place_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."villageId", NEW."wardId") IS DISTINCT FROM (OLD."villageId", OLD."wardId") AND (
       EXISTS (SELECT 1 FROM projects   WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM grievances WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM events     WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM localities WHERE "parentId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM users      WHERE "homeLocalityId" = NEW.id AND ("homeVillageId" <> NEW."villageId" OR "homeWardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM notification_subscriptions WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM notification_broadcasts    WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId"))) THEN
    RAISE EXCEPTION 'Locality % is in use with its current village/ward; move those records first', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ===== 6. Notifications ========================================================

-- Settings: quiet hours are minutes after midnight (local time), both set or neither.
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_quiet_hours_check" CHECK (
  ("quietHoursStart" IS NULL AND "quietHoursEnd" IS NULL) OR
  ("quietHoursStart" IS NOT NULL AND "quietHoursEnd" IS NOT NULL AND
   "quietHoursStart" BETWEEN 0 AND 1439 AND "quietHoursEnd" BETWEEN 0 AND 1439 AND "quietHoursStart" <> "quietHoursEnd"));

-- Security and account notices cannot be switched off.
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_system_check"
  CHECK ("type" <> 'SYSTEM' OR ("pushEnabled" AND "inAppEnabled"));

-- Target shape shared by subscriptions and broadcasts:
--   PANCHAYAT: no place; VILLAGE: village only; WARD: ward (village optional); LOCALITY: village + locality (ward optional).
CREATE FUNCTION notification_target_is_valid(lvl "NotificationTargetLevel", gp uuid, v uuid, w uuid, l uuid)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lvl
    WHEN 'USER'      THEN v IS NULL AND w IS NULL AND l IS NULL
    WHEN 'PANCHAYAT' THEN gp IS NOT NULL AND v IS NULL AND w IS NULL AND l IS NULL
    WHEN 'VILLAGE'   THEN gp IS NOT NULL AND v IS NOT NULL AND w IS NULL AND l IS NULL
    WHEN 'WARD'      THEN gp IS NOT NULL AND w IS NOT NULL AND l IS NULL
    WHEN 'LOCALITY'  THEN gp IS NOT NULL AND v IS NOT NULL AND l IS NOT NULL
  END
$$;

ALTER TABLE "notification_subscriptions" ADD CONSTRAINT "notification_subscriptions_target_check" CHECK (
  "level" <> 'USER' AND notification_target_is_valid("level", "gramPanchayatId", "villageId", "wardId", "localityId"));
ALTER TABLE "notification_subscriptions" ADD CONSTRAINT "notification_subscriptions_target_key_check" CHECK (
  "targetKey" = "level"::text || ':' || COALESCE("localityId", "wardId", "villageId", "gramPanchayatId")::text);
CREATE TRIGGER "notification_subscriptions_place" BEFORE INSERT OR UPDATE ON "notification_subscriptions"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('villageId', 'wardId', 'localityId');

ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_target_check" CHECK (
  notification_target_is_valid("targetLevel", "gramPanchayatId", "villageId", "wardId", "localityId") AND
  (("targetLevel" = 'USER') = ("targetUserId" IS NOT NULL)));
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_counts_check" CHECK (
  "recipientCount" >= 0 AND "sentCount" >= 0 AND "failedCount" >= 0 AND "sentCount" + "failedCount" <= "recipientCount");
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_schedule_check" CHECK (
  ("status" <> 'SCHEDULED' OR "scheduledAt" IS NOT NULL) AND
  ("completedAt" IS NULL OR ("startedAt" IS NOT NULL AND "completedAt" >= "startedAt")));
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_source_check" CHECK (
  ("sourceType" IS NULL) = ("sourceId" IS NULL) AND ("sourceType" IS NULL OR "sourceType" ~ '^[a-z][a-z0-9-]*$'));
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_data_check"
  CHECK ("data" IS NULL OR jsonb_typeof("data") = 'object');
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_dedupe_key_check" CHECK (btrim("dedupeKey") <> '');
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_title_l10n_check" CHECK (localized_text_is_valid("title"));
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_body_l10n_check" CHECK (localized_text_is_valid("body"));
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_title_nonempty_check" CHECK ("title" <> '{}'::jsonb);
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_body_nonempty_check" CHECK ("body" <> '{}'::jsonb);
CREATE TRIGGER "notification_broadcasts_l10n_languages" BEFORE INSERT OR UPDATE ON "notification_broadcasts"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('title', 'body');
CREATE TRIGGER "notification_broadcasts_place" BEFORE INSERT OR UPDATE ON "notification_broadcasts"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('villageId', 'wardId', 'localityId');

ALTER TABLE "notifications" ADD CONSTRAINT "notifications_dedupe_key_check" CHECK ("dedupeKey" IS NULL OR btrim("dedupeKey") <> '');

ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_attempts_check" CHECK ("attempts" >= 0);
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_sent_check"
  CHECK (("status" = 'SENT') = ("sentAt" IS NOT NULL));

-- An invalidated FCM token is never pushed to again.
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_invalidated_check"
  CHECK ("invalidatedAt" IS NULL OR NOT "pushEnabled");
