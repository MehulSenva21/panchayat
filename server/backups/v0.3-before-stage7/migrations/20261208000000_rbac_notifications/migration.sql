-- =============================================================================
-- v0.3 (part 1 of 2): configurable RBAC and notification targeting - structure.
--
-- Approval round 3, items 1 and 2:
--   * roles FINANCE_MANAGER, CONTENT_MANAGER, DEPARTMENT_OFFICER, AUDITOR and the implicit
--     VILLAGER role; a permissions catalogue and configurable role -> permission defaults
--     (platform-wide, with per-state overrides);
--   * notification settings, per-type preferences, place subscriptions, targeted broadcasts
--     (user / Panchayat / village / ward / locality) and per-device delivery records for FCM;
--   * users.homeWardId;
--   * fix: optional composite (child, Panchayat) foreign keys were ON DELETE SET NULL in v0.2,
--     which would also null the tenant / home Panchayat column. They are now RESTRICT.
--
-- New enum values cannot be used in the transaction that adds them, so the default role
-- permissions, CHECK constraints and triggers are in 20261208000001_rbac_notifications_rules.
-- Every check that could refuse existing data runs here first, before anything changes.
-- =============================================================================

-- Pre-flight: existing data must already satisfy the rules part 2 adds.
DO $$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM role_assignments
   WHERE (role::text = 'SUPER_ADMIN'    AND "scopeLevel" <> 'NATIONAL')
      OR (role::text = 'STATE_ADMIN'    AND "scopeLevel" <> 'STATE')
      OR (role::text = 'DISTRICT_ADMIN' AND "scopeLevel" <> 'DISTRICT')
      OR (role::text = 'TALUKA_ADMIN'   AND "scopeLevel" <> 'TALUKA');
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.3: % role assignment(s) are held at a scope that does not match the role; correct them first', n;
  END IF;

  SELECT count(*) INTO n FROM users
   WHERE "homePanchayatId" IS NULL AND ("homeVillageId" IS NOT NULL OR "homeLocalityId" IS NOT NULL);
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.3: % user(s) have a home village or locality without a home Panchayat', n;
  END IF;
END $$;

-- CreateEnum
CREATE TYPE "PermissionEffect" AS ENUM ('GRANT', 'REVOKE');

-- CreateEnum
CREATE TYPE "NotificationTargetLevel" AS ENUM ('USER', 'PANCHAYAT', 'VILLAGE', 'WARD', 'LOCALITY');

-- CreateEnum
CREATE TYPE "BroadcastStatus" AS ENUM ('SCHEDULED', 'QUEUED', 'SENDING', 'SENT', 'PARTIALLY_FAILED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'INVALID_TOKEN', 'SKIPPED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'FINANCE_UPDATE';
ALTER TYPE "NotificationType" ADD VALUE 'EVENT';
ALTER TYPE "NotificationType" ADD VALUE 'QUERY_RESPONSE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Role" ADD VALUE 'FINANCE_MANAGER';
ALTER TYPE "Role" ADD VALUE 'CONTENT_MANAGER';
ALTER TYPE "Role" ADD VALUE 'DEPARTMENT_OFFICER';
ALTER TYPE "Role" ADD VALUE 'AUDITOR';
ALTER TYPE "Role" ADD VALUE 'VILLAGER';

-- DropForeignKey
ALTER TABLE "announcements" DROP CONSTRAINT "announcements_meetingId_gramPanchayatId_fkey";

-- DropForeignKey
ALTER TABLE "events" DROP CONSTRAINT "events_localityId_gramPanchayatId_fkey";

-- DropForeignKey
ALTER TABLE "events" DROP CONSTRAINT "events_meetingId_gramPanchayatId_fkey";

-- DropForeignKey
ALTER TABLE "events" DROP CONSTRAINT "events_villageId_gramPanchayatId_fkey";

-- DropForeignKey
ALTER TABLE "events" DROP CONSTRAINT "events_wardId_gramPanchayatId_fkey";

-- DropForeignKey
ALTER TABLE "users" DROP CONSTRAINT "users_homeLocalityId_homePanchayatId_fkey";

-- DropForeignKey
ALTER TABLE "users" DROP CONSTRAINT "users_homeVillageId_homePanchayatId_fkey";

-- AlterTable
ALTER TABLE "device_tokens" ADD COLUMN     "invalidatedAt" TIMESTAMPTZ(3),
ADD COLUMN     "lastErrorCode" VARCHAR(64),
ADD COLUMN     "pushEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "broadcastId" UUID,
ADD COLUMN     "dedupeKey" VARCHAR(128);

-- AlterTable
ALTER TABLE "role_assignments" ADD COLUMN     "departmentId" UUID;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "homeWardId" UUID;

-- CreateTable
CREATE TABLE "permissions" (
    "key" VARCHAR(96) NOT NULL,
    "description" JSONB NOT NULL,
    "isAdministrative" BOOLEAN NOT NULL DEFAULT false,
    "isReadOnly" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "id" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "permissionKey" VARCHAR(96) NOT NULL,
    "stateId" UUID,
    "effect" "PermissionEffect" NOT NULL DEFAULT 'GRANT',
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_settings" (
    "userId" UUID NOT NULL,
    "pushEnabled" BOOLEAN NOT NULL DEFAULT true,
    "quietHoursStart" SMALLINT,
    "quietHoursEnd" SMALLINT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "userId" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "pushEnabled" BOOLEAN NOT NULL DEFAULT true,
    "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("userId","type")
);

-- CreateTable
CREATE TABLE "notification_subscriptions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "level" "NotificationTargetLevel" NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "villageId" UUID,
    "wardId" UUID,
    "localityId" UUID,
    "targetKey" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_broadcasts" (
    "id" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "targetLevel" "NotificationTargetLevel" NOT NULL,
    "gramPanchayatId" UUID,
    "villageId" UUID,
    "wardId" UUID,
    "localityId" UUID,
    "targetUserId" UUID,
    "title" JSONB NOT NULL,
    "body" JSONB NOT NULL,
    "data" JSONB,
    "sourceType" VARCHAR(32),
    "sourceId" UUID,
    "dedupeKey" VARCHAR(128) NOT NULL,
    "status" "BroadcastStatus" NOT NULL DEFAULT 'QUEUED',
    "scheduledAt" TIMESTAMPTZ(3),
    "startedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_broadcasts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL,
    "notificationId" UUID NOT NULL,
    "deviceTokenId" UUID,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "providerMessageId" VARCHAR(256),
    "errorCode" VARCHAR(64),
    "lastAttemptAt" TIMESTAMPTZ(3),
    "sentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "role_permissions_stateId_idx" ON "role_permissions"("stateId");

-- CreateIndex
CREATE UNIQUE INDEX "role_permissions_platform_key" ON "role_permissions"("role", "permissionKey") WHERE ("stateId" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "role_permissions_state_key" ON "role_permissions"("role", "permissionKey", "stateId") WHERE ("stateId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "notification_subscriptions_gramPanchayatId_level_idx" ON "notification_subscriptions"("gramPanchayatId", "level");

-- CreateIndex
CREATE INDEX "notification_subscriptions_villageId_idx" ON "notification_subscriptions"("villageId");

-- CreateIndex
CREATE INDEX "notification_subscriptions_wardId_idx" ON "notification_subscriptions"("wardId");

-- CreateIndex
CREATE INDEX "notification_subscriptions_localityId_idx" ON "notification_subscriptions"("localityId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_subscriptions_userId_targetKey_key" ON "notification_subscriptions"("userId", "targetKey");

-- CreateIndex
CREATE UNIQUE INDEX "notification_broadcasts_dedupeKey_key" ON "notification_broadcasts"("dedupeKey");

-- CreateIndex
CREATE INDEX "notification_broadcasts_gramPanchayatId_createdAt_idx" ON "notification_broadcasts"("gramPanchayatId", "createdAt");

-- CreateIndex
CREATE INDEX "notification_broadcasts_status_scheduledAt_idx" ON "notification_broadcasts"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "notification_deliveries_status_lastAttemptAt_idx" ON "notification_deliveries"("status", "lastAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_notificationId_deviceTokenId_key" ON "notification_deliveries"("notificationId", "deviceTokenId");

-- CreateIndex
CREATE INDEX "notifications_broadcastId_idx" ON "notifications"("broadcastId");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_dedupe_key" ON "notifications"("userId", "dedupeKey") WHERE ("dedupeKey" IS NOT NULL);

-- CreateIndex
CREATE INDEX "users_homeVillageId_idx" ON "users"("homeVillageId");

-- CreateIndex
CREATE INDEX "users_homeWardId_idx" ON "users"("homeWardId");

-- CreateIndex
CREATE INDEX "users_homeLocalityId_idx" ON "users"("homeLocalityId");

-- -----------------------------------------------------------------------------
-- Permissions catalogue. Descriptions are LocalizedText (English and Gujarati).
-- isAdministrative: may only be given by default to administrator roles.
-- isReadOnly: the only kind an AUDITOR may hold.
-- -----------------------------------------------------------------------------
INSERT INTO "permissions" ("key", "description", "isAdministrative", "isReadOnly", "updatedAt") VALUES
  ('users.read',                   '{"en":"View user accounts","gu":"વપરાશકર્તા ખાતાં જુઓ"}', false, true, now()),
  ('users.manage',                 '{"en":"Manage user accounts","gu":"વપરાશકર્તા ખાતાંનું સંચાલન"}', true, false, now()),
  ('roles.assign',                 '{"en":"Assign and revoke roles","gu":"ભૂમિકા સોંપો અને રદ કરો"}', true, false, now()),
  ('permissions.grant',            '{"en":"Grant individual permissions","gu":"વ્યક્તિગત પરવાનગી આપો"}', true, false, now()),
  ('permissions.configure',        '{"en":"Configure role permissions","gu":"ભૂમિકાની પરવાનગીઓ ગોઠવો"}', true, false, now()),
  ('localization.languages.manage','{"en":"Manage languages","gu":"ભાષાઓનું સંચાલન"}', true, false, now()),
  ('localization.rules.manage',    '{"en":"Manage translation rules","gu":"અનુવાદ નિયમોનું સંચાલન"}', true, false, now()),
  ('translations.edit',            '{"en":"Edit translations","gu":"અનુવાદ સંપાદિત કરો"}', false, false, now()),
  ('geography.manage',             '{"en":"Manage villages, wards and localities","gu":"ગામ, વોર્ડ અને ફળિયાંનું સંચાલન"}', true, false, now()),
  ('departments.manage',           '{"en":"Manage departments","gu":"વિભાગોનું સંચાલન"}', true, false, now()),
  ('panchayat.profile.manage',     '{"en":"Manage the Panchayat profile","gu":"પંચાયત પ્રોફાઇલનું સંચાલન"}', true, false, now()),
  ('content.read-unpublished',     '{"en":"View unpublished content","gu":"અપ્રકાશિત સામગ્રી જુઓ"}', false, true, now()),
  ('content.create',               '{"en":"Create content drafts","gu":"સામગ્રીનો મુસદ્દો બનાવો"}', false, false, now()),
  ('content.submit',               '{"en":"Submit content for verification","gu":"ચકાસણી માટે સામગ્રી મોકલો"}', false, false, now()),
  ('content.verify',               '{"en":"Verify content","gu":"સામગ્રી ચકાસો"}', false, false, now()),
  ('content.approve',              '{"en":"Approve content","gu":"સામગ્રી મંજૂર કરો"}', false, false, now()),
  ('content.publish',              '{"en":"Publish content","gu":"સામગ્રી પ્રકાશિત કરો"}', false, false, now()),
  ('media.manage',                 '{"en":"Manage media library","gu":"મીડિયા લાઇબ્રેરીનું સંચાલન"}', false, false, now()),
  ('media.publish',                '{"en":"Publish media, banners and events","gu":"મીડિયા, બેનર અને કાર્યક્રમો પ્રકાશિત કરો"}', false, false, now()),
  ('finance.read',                 '{"en":"View financial records","gu":"નાણાકીય નોંધો જુઓ"}', false, true, now()),
  ('finance.create',               '{"en":"Enter financial records","gu":"નાણાકીય નોંધો દાખલ કરો"}', false, false, now()),
  ('finance.approve',              '{"en":"Approve financial records","gu":"નાણાકીય નોંધો મંજૂર કરો"}', false, false, now()),
  ('finance.publish',              '{"en":"Publish financial records","gu":"નાણાકીય નોંધો પ્રકાશિત કરો"}', false, false, now()),
  ('grievances.submit',            '{"en":"Submit complaints","gu":"ફરિયાદ નોંધાવો"}', false, false, now()),
  ('grievances.read',              '{"en":"View complaints","gu":"ફરિયાદો જુઓ"}', false, true, now()),
  ('grievances.assign',            '{"en":"Assign complaints","gu":"ફરિયાદો સોંપો"}', false, false, now()),
  ('grievances.acknowledge',       '{"en":"Acknowledge complaints","gu":"ફરિયાદ સ્વીકારો"}', false, false, now()),
  ('grievances.act',               '{"en":"Work on complaints","gu":"ફરિયાદ પર કાર્યવાહી કરો"}', false, false, now()),
  ('grievances.resolve',           '{"en":"Resolve and close complaints","gu":"ફરિયાદનો નિકાલ કરો"}', false, false, now()),
  ('projects.manage',              '{"en":"Manage development works","gu":"વિકાસ કામોનું સંચાલન"}', false, false, now()),
  ('projects.publish',             '{"en":"Publish development works","gu":"વિકાસ કામો પ્રકાશિત કરો"}', false, false, now()),
  ('gram-sabha.manage',            '{"en":"Manage Gram Sabha meetings and resolutions","gu":"ગ્રામ સભા અને ઠરાવોનું સંચાલન"}', false, false, now()),
  ('announcements.manage',         '{"en":"Manage announcements","gu":"જાહેરાતોનું સંચાલન"}', false, false, now()),
  ('announcements.publish',        '{"en":"Publish announcements","gu":"જાહેરાત પ્રકાશિત કરો"}', false, false, now()),
  ('notifications.broadcast',      '{"en":"Send notifications","gu":"સૂચનાઓ મોકલો"}', false, false, now()),
  ('files.read-private',           '{"en":"Open private files","gu":"ખાનગી ફાઇલો ખોલો"}', false, true, now()),
  ('audit.read',                   '{"en":"View audit history","gu":"ઓડિટ ઇતિહાસ જુઓ"}', false, true, now()),
  ('reports.read',                 '{"en":"View reports","gu":"અહેવાલો જુઓ"}', false, true, now()),
  ('profile.manage-own',           '{"en":"Manage own profile and notification settings","gu":"પોતાની પ્રોફાઇલ અને સૂચના સેટિંગ્સ"}', false, false, now());

-- Grants made before v0.3 must name a catalogue permission (the foreign key below needs it).
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(DISTINCT g.permission, ', ') INTO bad FROM permission_grants g
   WHERE NOT EXISTS (SELECT 1 FROM permissions p WHERE p.key = g.permission);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'v0.3: permission_grants uses permission(s) not in the catalogue: %', bad;
  END IF;
END $$;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_meetingId_gramPanchayatId_fkey" FOREIGN KEY ("meetingId", "gramPanchayatId") REFERENCES "gram_sabha_meetings"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permissionKey_fkey" FOREIGN KEY ("permissionKey") REFERENCES "permissions"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_homeVillageId_homePanchayatId_fkey" FOREIGN KEY ("homeVillageId", "homePanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_homeWardId_homePanchayatId_fkey" FOREIGN KEY ("homeWardId", "homePanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_homeLocalityId_homePanchayatId_fkey" FOREIGN KEY ("homeLocalityId", "homePanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_permission_fkey" FOREIGN KEY ("permission") REFERENCES "permissions"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_localityId_gramPanchayatId_fkey" FOREIGN KEY ("localityId", "gramPanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_meetingId_gramPanchayatId_fkey" FOREIGN KEY ("meetingId", "gramPanchayatId") REFERENCES "gram_sabha_meetings"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_broadcastId_fkey" FOREIGN KEY ("broadcastId") REFERENCES "notification_broadcasts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_subscriptions" ADD CONSTRAINT "notification_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_subscriptions" ADD CONSTRAINT "notification_subscriptions_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_subscriptions" ADD CONSTRAINT "notification_subscriptions_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_subscriptions" ADD CONSTRAINT "notification_subscriptions_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_subscriptions" ADD CONSTRAINT "notification_subscriptions_localityId_gramPanchayatId_fkey" FOREIGN KEY ("localityId", "gramPanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_localityId_gramPanchayatId_fkey" FOREIGN KEY ("localityId", "gramPanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "notification_broadcasts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_deviceTokenId_fkey" FOREIGN KEY ("deviceTokenId") REFERENCES "device_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;

