-- =============================================================================
-- v0.2 migration: multilingual content, foreign-key hardening (G1), locality (G2),
-- complaint assignment / action plan (G3), verification workflow (G4), finance depth and
-- integrity (G5), soft-delete-aware uniqueness (G6), hierarchy consistency (G7).
--
-- Data-preserving: every dropped column is copied first. The migration runs in a single
-- transaction; any failed guard or constraint rolls back everything (nothing half-applied).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Part 0. Pre-flight guards: abort before changing anything if existing data cannot be
-- migrated without loss or would violate the new foreign keys.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  n bigint;
  r record;
BEGIN
  -- Gujarati text, search and NFC checks need a UTF-8 database.
  IF pg_encoding_to_char((SELECT encoding FROM pg_database WHERE datname = current_database())) <> 'UTF8' THEN
    RAISE EXCEPTION 'v0.2 pre-flight: database encoding must be UTF8 (create it with ENCODING ''UTF8'' and a UTF-8 locale such as C.UTF-8)';
  END IF;

  -- Budget revisions become new budget versions; per-line revisedAmount has no target column.
  SELECT count(*) INTO n FROM "budget_lines" WHERE "revisedAmount" IS NOT NULL;
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.2 pre-flight: % budget_lines have revisedAmount; convert them to a REVISED budget version first', n;
  END IF;

  -- Stored budget totals are dropped (computed from lines from now on); they must agree.
  SELECT count(*) INTO n FROM "budgets" b
   WHERE b."totalEstimatedReceipts" <> COALESCE((SELECT sum(l."estimatedAmount") FROM "budget_lines" l
                                                  WHERE l."budgetId" = b.id AND l."type" = 'RECEIPT'), 0)
      OR b."totalEstimatedExpenditure" <> COALESCE((SELECT sum(l."estimatedAmount") FROM "budget_lines" l
                                                     WHERE l."budgetId" = b.id AND l."type" = 'EXPENDITURE'), 0);
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.2 pre-flight: % budgets have stored totals that differ from their lines', n;
  END IF;

  -- New unique rule: no duplicate active role at the same scope.
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM "role_assignments" WHERE "revokedAt" IS NULL
     GROUP BY "userId", "role", "scopeLevel", COALESCE("stateId", "districtId", "talukaId", "gramPanchayatId")
    HAVING count(*) > 1) d;
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.2 pre-flight: % duplicate active role assignments', n;
  END IF;

  -- Columns that gain a foreign key: report dangling references by name instead of failing
  -- later with a generic FK error.
  FOR r IN SELECT * FROM (VALUES
      ('users', 'homePanchayatId', 'gram_panchayats'), ('users', 'homeVillageId', 'villages'),
      ('role_assignments', 'stateId', 'states'), ('role_assignments', 'districtId', 'districts'),
      ('role_assignments', 'talukaId', 'talukas'), ('role_assignments', 'gramPanchayatId', 'gram_panchayats'),
      ('role_assignments', 'grantedById', 'users'),
      ('panchayat_functionaries', 'photoId', 'files'), ('panchayat_functionaries', 'userId', 'users'),
      ('gram_panchayats', 'coverPhotoId', 'files'),
      ('files', 'gramPanchayatId', 'gram_panchayats'), ('files', 'uploadedById', 'users'),
      ('grievance_categories', 'stateId', 'states'),
      ('grievances', 'gramPanchayatId', 'gram_panchayats'), ('grievances', 'villageId', 'villages'),
      ('grievances', 'wardId', 'wards'),
      ('grievance_attachments', 'fileId', 'files'), ('grievance_attachments', 'uploadedById', 'users'),
      ('grievance_events', 'actorId', 'users'),
      ('schemes', 'stateId', 'states'), ('schemes', 'gramPanchayatId', 'gram_panchayats'), ('schemes', 'createdById', 'users'),
      ('documents', 'gramPanchayatId', 'gram_panchayats'), ('documents', 'stateId', 'states'),
      ('documents', 'fileId', 'files'), ('documents', 'createdById', 'users'),
      ('announcements', 'stateId', 'states'), ('announcements', 'districtId', 'districts'),
      ('announcements', 'talukaId', 'talukas'), ('announcements', 'gramPanchayatId', 'gram_panchayats'),
      ('announcements', 'attachmentFileId', 'files'), ('announcements', 'meetingId', 'gram_sabha_meetings'),
      ('announcements', 'createdById', 'users'),
      ('fund_sources', 'stateId', 'states'),
      ('budgets', 'gramPanchayatId', 'gram_panchayats'), ('budgets', 'resolutionId', 'resolutions'),
      ('budgets', 'createdById', 'users'),
      ('fund_allocations', 'gramPanchayatId', 'gram_panchayats'), ('fund_allocations', 'documentFileId', 'files'),
      ('fund_allocations', 'createdById', 'users'),
      ('expenses', 'gramPanchayatId', 'gram_panchayats'), ('expenses', 'budgetLineId', 'budget_lines'),
      ('expenses', 'billFileId', 'files'), ('expenses', 'createdById', 'users'),
      ('projects', 'gramPanchayatId', 'gram_panchayats'), ('projects', 'villageId', 'villages'),
      ('projects', 'wardId', 'wards'), ('projects', 'schemeId', 'schemes'),
      ('projects', 'resolutionId', 'resolutions'), ('projects', 'createdById', 'users'),
      ('project_progress_updates', 'reportedById', 'users'),
      ('project_photos', 'fileId', 'files'), ('project_photos', 'uploadedById', 'users'),
      ('gram_sabha_meetings', 'gramPanchayatId', 'gram_panchayats'), ('gram_sabha_meetings', 'minutesFileId', 'files'),
      ('gram_sabha_meetings', 'createdById', 'users'),
      ('resolutions', 'gramPanchayatId', 'gram_panchayats'), ('resolutions', 'fileId', 'files'),
      ('resolutions', 'createdById', 'users')
    ) AS t(tbl, col, parent)
  LOOP
    EXECUTE format(
      'SELECT count(*) FROM %I c WHERE c.%I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM %I p WHERE p.id = c.%I)',
      r.tbl, r.col, r.parent, r.col) INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'v0.2 pre-flight: %.% has % reference(s) to missing %', r.tbl, r.col, n, r.parent;
    END IF;
  END LOOP;

  -- Cross-Panchayat references that the new composite FKs forbid.
  FOR r IN SELECT * FROM (VALUES
      ('wards', 'villageId', 'villages'), ('grievances', 'villageId', 'villages'), ('grievances', 'wardId', 'wards'),
      ('projects', 'villageId', 'villages'), ('projects', 'wardId', 'wards'), ('projects', 'resolutionId', 'resolutions'),
      ('budgets', 'resolutionId', 'resolutions'), ('resolutions', 'meetingId', 'gram_sabha_meetings'),
      ('announcements', 'meetingId', 'gram_sabha_meetings'), ('expenses', 'projectId', 'projects'),
      ('panchayat_functionaries', 'wardId', 'wards')
    ) AS t(tbl, col, parent)
  LOOP
    EXECUTE format(
      'SELECT count(*) FROM %I c JOIN %I p ON p.id = c.%I WHERE p."gramPanchayatId" IS DISTINCT FROM c."gramPanchayatId"',
      r.tbl, r.parent, r.col) INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'v0.2 pre-flight: %.% has % reference(s) to % of another Panchayat', r.tbl, r.col, n, r.parent;
    END IF;
  END LOOP;

  SELECT count(*) INTO n FROM "users" u JOIN "villages" v ON v.id = u."homeVillageId"
   WHERE u."homePanchayatId" IS NOT NULL AND v."gramPanchayatId" <> u."homePanchayatId";
  IF n > 0 THEN RAISE EXCEPTION 'v0.2 pre-flight: % users have a home village outside their home Panchayat', n; END IF;

  SELECT count(*) INTO n FROM "users" WHERE "phone" !~ '^\+[1-9][0-9]{6,14}$';
  IF n > 0 THEN RAISE EXCEPTION 'v0.2 pre-flight: % users have a phone number that is not E.164 (+<country><number>)', n; END IF;

  -- A ward tied to a village must not be combined with a different village (G2).
  FOR r IN SELECT * FROM (VALUES ('projects'), ('grievances')) AS t(tbl) LOOP
    EXECUTE format('SELECT count(*) FROM %I c JOIN "wards" w ON w.id = c."wardId"
                     WHERE c."villageId" IS NOT NULL AND w."villageId" IS NOT NULL AND w."villageId" <> c."villageId"', r.tbl) INTO n;
    IF n > 0 THEN RAISE EXCEPTION 'v0.2 pre-flight: % % rows combine a ward with a different village', n, r.tbl; END IF;
  END LOOP;

  -- Copied hierarchy ids must already agree (G7).
  SELECT count(*) INTO n FROM "talukas" t JOIN "districts" d ON d.id = t."districtId" WHERE d."stateId" <> t."stateId";
  IF n > 0 THEN RAISE EXCEPTION 'v0.2 pre-flight: % talukas have a stateId different from their district', n; END IF;
  SELECT count(*) INTO n FROM "gram_panchayats" g JOIN "talukas" t ON t.id = g."talukaId"
   WHERE t."districtId" <> g."districtId" OR t."stateId" <> g."stateId";
  IF n > 0 THEN RAISE EXCEPTION 'v0.2 pre-flight: % gram_panchayats disagree with their taluka hierarchy', n; END IF;
END $$;


-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- CreateEnum
CREATE TYPE "ContentStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'VERIFIED', 'APPROVED', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "DepartmentReviewStatus" AS ENUM ('PENDING_REVIEW', 'CONFIRMED', 'MERGED');

-- CreateEnum
CREATE TYPE "DepartmentChangeAction" AS ENUM ('RECLASSIFIED', 'CONFIRMED', 'MERGED', 'REOPENED');

-- CreateEnum
CREATE TYPE "DocumentFileKind" AS ENUM ('MAIN', 'ANNEXURE', 'SUMMARY', 'OTHER');

-- CreateEnum
CREATE TYPE "FileScanStatus" AS ENUM ('PENDING_SCAN', 'CLEAN', 'QUARANTINED', 'SCAN_FAILED');

-- CreateEnum
CREATE TYPE "FlowDirection" AS ENUM ('RECEIPT', 'EXPENDITURE');

-- CreateEnum
CREATE TYPE "BudgetKind" AS ENUM ('ORIGINAL', 'REVISED');

-- CreateEnum
CREATE TYPE "FinancialEntryType" AS ENUM ('ORIGINAL', 'REVERSAL');

-- CreateEnum
CREATE TYPE "RevenueType" AS ENUM ('PROPERTY_TAX', 'WATER_TAX', 'LIGHT_TAX', 'SANITATION_TAX', 'LICENCE_FEE', 'RENT', 'MARKET_FEE', 'INTEREST', 'OTHER');

-- CreateEnum
CREATE TYPE "AssignmentEndReason" AS ENUM ('REASSIGNED', 'ESCALATED', 'RESOLVED', 'CLOSED', 'REJECTED');

-- CreateEnum
CREATE TYPE "GrievanceActionStatus" AS ENUM ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TextDirection" AS ENUM ('LTR', 'RTL');

-- CreateEnum
CREATE TYPE "TranslationRequirement" AS ENUM ('REQUIRED', 'OPTIONAL', 'HIDDEN');

-- CreateEnum
CREATE TYPE "TranslationSource" AS ENUM ('MANUAL', 'IMPORT', 'MACHINE_SUGGESTED');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('IMAGE', 'VIDEO');

-- CreateEnum
CREATE TYPE "MediaSource" AS ENUM ('UPLOAD', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "VideoProvider" AS ENUM ('YOUTUBE', 'VIMEO', 'FACEBOOK', 'OTHER');

-- CreateEnum
CREATE TYPE "EventLifecycle" AS ENUM ('SCHEDULED', 'POSTPONED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "BannerKind" AS ENUM ('BANNER', 'POSTER');

-- CreateEnum
CREATE TYPE "BannerPlacement" AS ENUM ('HOME_CAROUSEL', 'HOME_STRIP', 'NOTICE_BOARD', 'POPUP');

-- CreateEnum
CREATE TYPE "VerificationAction" AS ENUM ('SUBMITTED', 'VERIFIED', 'APPROVED', 'REJECTED', 'PUBLISHED', 'UNPUBLISHED', 'WITHDRAWN');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "GrievanceEventType" ADD VALUE 'ACTION_PLANNED';
ALTER TYPE "GrievanceEventType" ADD VALUE 'ACTION_UPDATED';

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'PANCHAYAT_ADMIN';

-- DropForeignKey
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_projectId_fkey";

-- DropForeignKey
ALTER TABLE "talukas" DROP CONSTRAINT "talukas_districtId_fkey";

-- DropForeignKey
ALTER TABLE "gram_panchayats" DROP CONSTRAINT "gram_panchayats_talukaId_fkey";

-- DropForeignKey
ALTER TABLE "wards" DROP CONSTRAINT "wards_villageId_fkey";

-- DropForeignKey
ALTER TABLE "resolutions" DROP CONSTRAINT "resolutions_meetingId_fkey";

-- DropForeignKey
ALTER TABLE "panchayat_functionaries" DROP CONSTRAINT "panchayat_functionaries_wardId_fkey";

-- DropIndex
DROP INDEX "schemes_status_level_sector_idx";

-- DropIndex
DROP INDEX "documents_gramPanchayatId_status_category_idx";

-- DropIndex
DROP INDEX "documents_stateId_status_idx";

-- DropIndex
DROP INDEX "announcements_gramPanchayatId_status_publishedAt_idx";

-- DropIndex
DROP INDEX "announcements_talukaId_status_idx";

-- DropIndex
DROP INDEX "announcements_districtId_status_idx";

-- DropIndex
DROP INDEX "announcements_stateId_status_idx";

-- DropIndex
DROP INDEX "budgets_gramPanchayatId_financialYear_key";

-- DropIndex
DROP INDEX "budget_lines_budgetId_type_idx";

-- DropIndex
DROP INDEX "fund_allocations_gramPanchayatId_financialYear_status_idx";

-- DropIndex
DROP INDEX "expenses_gramPanchayatId_financialYear_status_idx";

-- DropIndex
DROP INDEX "districts_stateId_nameEn_key";

-- DropIndex
DROP INDEX "talukas_districtId_nameEn_key";

-- DropIndex
DROP INDEX "villages_gramPanchayatId_nameEn_key";

-- DropIndex
DROP INDEX "gram_sabha_meetings_gramPanchayatId_publicationStatus_idx";

-- DropIndex
DROP INDEX "resolutions_gramPanchayatId_resolutionNumber_key";

-- DropIndex
DROP INDEX "projects_gramPanchayatId_publicationStatus_status_idx";

-- DropIndex
DROP INDEX "projects_gramPanchayatId_workCode_key";


-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "level" "ScopeLevel" NOT NULL,
    "legacyName" VARCHAR(200),
    "reviewStatus" "DepartmentReviewStatus" NOT NULL DEFAULT 'CONFIRMED',
    "mergedIntoId" UUID,
    "stateId" UUID,
    "districtId" UUID,
    "talukaId" UUID,
    "name" JSONB NOT NULL,
    "description" JSONB,
    "phone" VARCHAR(20),
    "email" VARCHAR(254),
    "website" VARCHAR(500),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department_reclassifications" (
    "id" BIGSERIAL NOT NULL,
    "departmentId" UUID NOT NULL,
    "action" "DepartmentChangeAction" NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "mergedIntoId" UUID,
    "reason" VARCHAR(1000) NOT NULL,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "department_reclassifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department_contacts" (
    "id" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "designationTitle" JSONB NOT NULL,
    "name" JSONB,
    "phone" VARCHAR(20),
    "email" VARCHAR(254),
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "department_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_files" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "kind" "DocumentFileKind" NOT NULL DEFAULT 'MAIN',
    "languageTag" VARCHAR(12) NOT NULL,
    "contentLanguages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "title" JSONB,
    "version" SMALLINT NOT NULL DEFAULT 1,
    "supersedesId" UUID,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "uploadedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_scan_events" (
    "id" BIGSERIAL NOT NULL,
    "fileId" UUID NOT NULL,
    "fromStatus" "FileScanStatus",
    "toStatus" "FileScanStatus" NOT NULL,
    "engine" VARCHAR(64),
    "detail" VARCHAR(500),
    "actorId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_scan_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_heads" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "direction" "FlowDirection" NOT NULL,
    "name" JSONB NOT NULL,
    "parentId" UUID,
    "stateId" UUID,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "account_heads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_releases" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "allocationId" UUID NOT NULL,
    "installmentNumber" SMALLINT NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "releasedOn" DATE NOT NULL,
    "receivedOn" DATE,
    "transactionReference" VARCHAR(120),
    "documentFileId" UUID,
    "entryType" "FinancialEntryType" NOT NULL DEFAULT 'ORIGINAL',
    "reversalOfId" UUID,
    "correctionReason" VARCHAR(1000),
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "fund_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "revenue_receipts" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "revenueType" "RevenueType" NOT NULL,
    "fundSourceId" UUID,
    "accountHeadId" UUID,
    "amount" DECIMAL(15,2) NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "referenceNumber" VARCHAR(120),
    "description" JSONB,
    "entryType" "FinancialEntryType" NOT NULL DEFAULT 'ORIGINAL',
    "reversalOfId" UUID,
    "correctionReason" VARCHAR(1000),
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "revenue_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "locality_types" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "stateId" UUID,
    "name" JSONB NOT NULL,
    "description" JSONB,
    "allowsChildren" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "locality_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "localities" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "villageId" UUID NOT NULL,
    "wardId" UUID,
    "parentId" UUID,
    "typeId" UUID NOT NULL,
    "name" JSONB NOT NULL,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "localities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievance_issue_templates" (
    "id" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "title" JSONB NOT NULL,
    "description" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "grievance_issue_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievance_assignments" (
    "id" UUID NOT NULL,
    "grievanceId" UUID NOT NULL,
    "assignedToId" UUID NOT NULL,
    "assignedById" UUID,
    "level" "EscalationLevel" NOT NULL,
    "note" VARCHAR(1000),
    "dueAt" TIMESTAMPTZ(3),
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMPTZ(3),
    "endReason" "AssignmentEndReason",

    CONSTRAINT "grievance_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievance_actions" (
    "id" UUID NOT NULL,
    "grievanceId" UUID NOT NULL,
    "sequence" SMALLINT NOT NULL,
    "description" VARCHAR(2000) NOT NULL,
    "languageCode" VARCHAR(12) NOT NULL DEFAULT 'gu',
    "responsibleUserId" UUID,
    "responsibleName" VARCHAR(200),
    "targetDate" DATE,
    "status" "GrievanceActionStatus" NOT NULL DEFAULT 'PLANNED',
    "completedAt" TIMESTAMPTZ(3),
    "completionNote" VARCHAR(2000),
    "evidenceFileId" UUID,
    "isVisibleToCitizen" BOOLEAN NOT NULL DEFAULT true,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "grievance_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permission_grants" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "permission" VARCHAR(96) NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "districtId" UUID,
    "talukaId" UUID,
    "gramPanchayatId" UUID,
    "reason" VARCHAR(500) NOT NULL,
    "grantedById" UUID NOT NULL,
    "expiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedById" UUID,

    CONSTRAINT "permission_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "languages" (
    "code" VARCHAR(12) NOT NULL,
    "nameEn" VARCHAR(64) NOT NULL,
    "nativeName" VARCHAR(64) NOT NULL,
    "script" VARCHAR(4) NOT NULL,
    "direction" "TextDirection" NOT NULL DEFAULT 'LTR',
    "icuCollation" VARCHAR(32),
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "languages_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "state_languages" (
    "stateId" UUID NOT NULL,
    "languageCode" VARCHAR(12) NOT NULL,
    "fallbackOrder" SMALLINT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "state_languages_pkey" PRIMARY KEY ("stateId","languageCode")
);

-- CreateTable
CREATE TABLE "localization_rules" (
    "id" UUID NOT NULL,
    "contentType" VARCHAR(48) NOT NULL,
    "fieldKey" VARCHAR(48) NOT NULL,
    "languageCode" VARCHAR(12) NOT NULL,
    "stateId" UUID,
    "requirement" "TranslationRequirement" NOT NULL,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "localization_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "option_labels" (
    "enumName" VARCHAR(64) NOT NULL,
    "value" VARCHAR(64) NOT NULL,
    "label" JSONB NOT NULL,
    "description" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "option_labels_pkey" PRIMARY KEY ("enumName","value")
);

-- CreateTable
CREATE TABLE "translation_status" (
    "entityType" VARCHAR(48) NOT NULL,
    "entityId" UUID NOT NULL,
    "languageCode" VARCHAR(12) NOT NULL,
    "gramPanchayatId" UUID,
    "stateId" UUID,
    "missingRequired" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "missingOptional" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "staleFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isComplete" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "translation_status_pkey" PRIMARY KEY ("entityType","entityId","languageCode")
);

-- CreateTable
CREATE TABLE "translation_revisions" (
    "id" BIGSERIAL NOT NULL,
    "entityType" VARCHAR(48) NOT NULL,
    "entityId" UUID NOT NULL,
    "fieldKey" VARCHAR(48) NOT NULL,
    "languageCode" VARCHAR(12) NOT NULL,
    "gramPanchayatId" UUID,
    "previousValue" TEXT,
    "newValue" TEXT,
    "source" "TranslationSource" NOT NULL DEFAULT 'MANUAL',
    "changedById" UUID,
    "requestId" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "translation_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_entries" (
    "id" UUID NOT NULL,
    "entityType" VARCHAR(48) NOT NULL,
    "entityId" UUID NOT NULL,
    "languageCode" VARCHAR(12) NOT NULL,
    "stateId" UUID,
    "districtId" UUID,
    "talukaId" UUID,
    "gramPanchayatId" UUID,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "searchVector" tsvector,
    "isPublic" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "search_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_categories" (
    "id" UUID NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "gramPanchayatId" UUID,
    "scopeKey" VARCHAR(64) NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" JSONB NOT NULL,
    "description" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_tags" (
    "id" UUID NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "gramPanchayatId" UUID,
    "scopeKey" VARCHAR(64) NOT NULL,
    "slug" VARCHAR(64) NOT NULL,
    "name" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "gramPanchayatId" UUID,
    "kind" "MediaKind" NOT NULL,
    "source" "MediaSource" NOT NULL DEFAULT 'UPLOAD',
    "fileId" UUID,
    "optimizedFileId" UUID,
    "thumbnailFileId" UUID,
    "externalUrl" VARCHAR(1000),
    "videoProvider" "VideoProvider",
    "externalVideoId" VARCHAR(64),
    "title" JSONB,
    "caption" JSONB,
    "altText" JSONB,
    "credit" VARCHAR(200),
    "languageTag" VARCHAR(12) NOT NULL DEFAULT 'und',
    "categoryId" UUID,
    "width" INTEGER,
    "height" INTEGER,
    "durationSeconds" INTEGER,
    "takenAt" TIMESTAMPTZ(3),
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_asset_tags" (
    "assetId" UUID NOT NULL,
    "tagId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_asset_tags_pkey" PRIMARY KEY ("assetId","tagId")
);

-- CreateTable
CREATE TABLE "albums" (
    "id" UUID NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "gramPanchayatId" UUID,
    "title" JSONB NOT NULL,
    "description" JSONB,
    "categoryId" UUID,
    "coverAssetId" UUID,
    "eventId" UUID,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "albums_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "album_items" (
    "albumId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "caption" JSONB,
    "addedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "album_items_pkey" PRIMARY KEY ("albumId","assetId")
);

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "gramPanchayatId" UUID,
    "villageId" UUID,
    "wardId" UUID,
    "localityId" UUID,
    "meetingId" UUID,
    "title" JSONB NOT NULL,
    "description" JSONB,
    "venue" JSONB,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3),
    "isAllDay" BOOLEAN NOT NULL DEFAULT false,
    "lifecycle" "EventLifecycle" NOT NULL DEFAULT 'SCHEDULED',
    "categoryId" UUID,
    "coverAssetId" UUID,
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "banners" (
    "id" UUID NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "gramPanchayatId" UUID,
    "kind" "BannerKind" NOT NULL DEFAULT 'BANNER',
    "placement" "BannerPlacement" NOT NULL DEFAULT 'HOME_CAROUSEL',
    "title" JSONB NOT NULL,
    "subtitle" JSONB,
    "ctaLabel" JSONB,
    "categoryId" UUID,
    "linkUrl" VARCHAR(1000),
    "announcementId" UUID,
    "projectId" UUID,
    "schemeId" UUID,
    "eventId" UUID,
    "albumId" UUID,
    "documentId" UUID,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "banners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "banner_images" (
    "id" UUID NOT NULL,
    "bannerId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "languageTag" VARCHAR(12) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "banner_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_policies" (
    "id" UUID NOT NULL,
    "contentType" VARCHAR(48) NOT NULL,
    "stateId" UUID,
    "requireApproval" BOOLEAN NOT NULL DEFAULT true,
    "verificationLevel" "ScopeLevel",
    "autoPublishOnApproval" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "workflow_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_records" (
    "id" BIGSERIAL NOT NULL,
    "entityType" VARCHAR(48) NOT NULL,
    "entityId" UUID NOT NULL,
    "gramPanchayatId" UUID,
    "action" "VerificationAction" NOT NULL,
    "fromStatus" "ContentStatus" NOT NULL,
    "toStatus" "ContentStatus" NOT NULL,
    "actorId" UUID NOT NULL,
    "actorRole" "Role" NOT NULL,
    "actorScopeLevel" "ScopeLevel" NOT NULL,
    "comment" VARCHAR(2000),
    "snapshotHash" VARCHAR(64) NOT NULL,
    "requestId" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_records_pkey" PRIMARY KEY ("id")
);



-- -----------------------------------------------------------------------------
-- Part 3. Data-preserving table changes (replaces Prisma's generated drop/re-add).
-- -----------------------------------------------------------------------------

-- 3.1 Language registry rows: reference data required by the new language foreign keys.
INSERT INTO "languages" ("code", "nameEn", "nativeName", "script", "direction", "icuCollation", "isEnabled", "sortOrder", "createdAt", "updatedAt")
VALUES ('gu', 'Gujarati', 'ગુજરાતી', 'Gujr', 'LTR', 'gu-x-icu', true, 1, now(), now()),
       ('en', 'English',  'English', 'Latn', 'LTR', 'en-x-icu', true, 2, now(), now());

-- Platform locality types (configurable: admins can add more, states can add their own).
INSERT INTO "locality_types" ("id", "code", "name", "allowsChildren", "sortOrder", "createdAt", "updatedAt") VALUES
  (gen_random_uuid(), 'FALIA',   '{"en": "Falia", "gu": "ફળિયું"}',     true, 1, now(), now()),
  (gen_random_uuid(), 'HAMLET',  '{"en": "Hamlet", "gu": "પરું"}',      true, 2, now(), now()),
  (gen_random_uuid(), 'AREA',    '{"en": "Area", "gu": "વિસ્તાર"}',     true, 3, now(), now()),
  (gen_random_uuid(), 'SOCIETY', '{"en": "Society", "gu": "સોસાયટી"}',  true, 4, now(), now()),
  (gen_random_uuid(), 'STREET',  '{"en": "Street", "gu": "શેરી"}',      false, 5, now(), now()),
  (gen_random_uuid(), 'OTHER',   '{"en": "Other", "gu": "અન્ય"}',       true, 9, now(), now());

-- Temporary helpers (dropped at the end of this part).
-- Build LocalizedText from legacy English / Gujarati columns: NFC, trimmed, blanks omitted.
CREATE FUNCTION "_v02_l10n"(en text, gu text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'en', NULLIF(btrim(normalize(en, NFC)), ''),
    'gu', NULLIF(btrim(normalize(gu, NFC)), '')))
$$;
-- Single free-text value of unknown language: Gujarati script -> "gu", otherwise "en".
CREATE FUNCTION "_v02_l10n_guess"(t text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN t ~ '[઀-૿]' THEN "_v02_l10n"(NULL, t) ELSE "_v02_l10n"(t, NULL) END
$$;

-- 3.2 Names: nameEn + nameLocal -> name (LocalizedText). v0.1 only supported EN/GU, so the
--     local name is Gujarati.
ALTER TABLE "states" ADD COLUMN "name" JSONB, ADD COLUMN "defaultLanguageCode" VARCHAR(12) NOT NULL DEFAULT 'en';
UPDATE "states" SET "name" = "_v02_l10n"("nameEn", "nameLocal"), "defaultLanguageCode" = lower("defaultLanguage"::text);
ALTER TABLE "states" ALTER COLUMN "name" SET NOT NULL,
  DROP COLUMN "nameEn", DROP COLUMN "nameLocal", DROP COLUMN "defaultLanguage";

ALTER TABLE "districts" ADD COLUMN "name" JSONB;
UPDATE "districts" SET "name" = "_v02_l10n"("nameEn", "nameLocal");
ALTER TABLE "districts" ALTER COLUMN "name" SET NOT NULL, DROP COLUMN "nameEn", DROP COLUMN "nameLocal";

ALTER TABLE "talukas" ADD COLUMN "name" JSONB;
UPDATE "talukas" SET "name" = "_v02_l10n"("nameEn", "nameLocal");
ALTER TABLE "talukas" ALTER COLUMN "name" SET NOT NULL, DROP COLUMN "nameEn", DROP COLUMN "nameLocal";

ALTER TABLE "gram_panchayats" ADD COLUMN "name" JSONB;
UPDATE "gram_panchayats" SET "name" = "_v02_l10n"("nameEn", "nameLocal");
ALTER TABLE "gram_panchayats" ALTER COLUMN "name" SET NOT NULL, DROP COLUMN "nameEn", DROP COLUMN "nameLocal";

ALTER TABLE "villages" ADD COLUMN "name" JSONB;
UPDATE "villages" SET "name" = "_v02_l10n"("nameEn", "nameLocal");
ALTER TABLE "villages" ALTER COLUMN "name" SET NOT NULL, DROP COLUMN "nameEn", DROP COLUMN "nameLocal";

ALTER TABLE "panchayat_functionaries" ADD COLUMN "name" JSONB, ADD COLUMN "designationTitle" JSONB;
UPDATE "panchayat_functionaries" SET "name" = "_v02_l10n"("nameEn", "nameLocal");
ALTER TABLE "panchayat_functionaries" ALTER COLUMN "name" SET NOT NULL, DROP COLUMN "nameEn", DROP COLUMN "nameLocal";

-- Ward names were free text of unknown language: detect Gujarati script.
ALTER TABLE "wards" ALTER COLUMN "name" TYPE JSONB USING (NULLIF("_v02_l10n_guess"("name"), '{}'::jsonb));

-- 3.3 Workflow status: PublicationStatus -> ContentStatus. Same values carried over
--     (DRAFT / PUBLISHED / ARCHIVED); column renamed to contentStatus everywhere.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('schemes', 'status'), ('documents', 'status'), ('announcements', 'status'),
      ('budgets', 'status'), ('fund_allocations', 'status'), ('expenses', 'status'),
      ('projects', 'publicationStatus'), ('gram_sabha_meetings', 'publicationStatus'),
      ('resolutions', 'publicationStatus')) AS t(tbl, col)
  LOOP
    EXECUTE format('ALTER TABLE %I RENAME COLUMN %I TO "contentStatus"', r.tbl, r.col);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN "contentStatus" DROP DEFAULT, '
                   'ALTER COLUMN "contentStatus" TYPE "ContentStatus" USING ("contentStatus"::text::"ContentStatus"), '
                   'ALTER COLUMN "contentStatus" SET DEFAULT ''DRAFT''', r.tbl);
  END LOOP;
END $$;

-- Progress updates and photos of already-published projects stay visible.
ALTER TABLE "project_progress_updates" ADD COLUMN "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT';
UPDATE "project_progress_updates" u SET "contentStatus" = 'PUBLISHED'
  FROM "projects" p WHERE p.id = u."projectId" AND p."contentStatus" = 'PUBLISHED';
ALTER TABLE "project_photos" ADD COLUMN "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN "progressUpdateId" UUID;
UPDATE "project_photos" ph SET "contentStatus" = 'PUBLISHED'
  FROM "projects" p WHERE p.id = ph."projectId" AND p."contentStatus" = 'PUBLISHED';
ALTER TABLE "projects" ADD COLUMN "localityId" UUID;

-- 3.4 Language enum columns -> language codes (FK to languages).
ALTER TABLE "users" ADD COLUMN "preferredLanguageCode" VARCHAR(12) NOT NULL DEFAULT 'gu',
  ADD COLUMN "homeLocalityId" UUID,
  ALTER COLUMN "phone" SET DATA TYPE VARCHAR(40);
UPDATE "users" SET "preferredLanguageCode" = lower("preferredLanguage"::text);
ALTER TABLE "users" DROP COLUMN "preferredLanguage";

ALTER TABLE "device_tokens" ADD COLUMN "languageCode" VARCHAR(12) NOT NULL DEFAULT 'gu', ADD COLUMN "sessionId" UUID;
UPDATE "device_tokens" SET "languageCode" = lower("language"::text);
ALTER TABLE "device_tokens" DROP COLUMN "language";

ALTER TABLE "grievances" ADD COLUMN "languageCode" VARCHAR(12) NOT NULL DEFAULT 'gu',
  ADD COLUMN "acknowledgedById" UUID,
  ADD COLUMN "acknowledgementNote" VARCHAR(2000),
  ADD COLUMN "issueTemplateId" UUID,
  ADD COLUMN "localityId" UUID,
  ADD COLUMN "projectId" UUID,
  ADD COLUMN "targetResolutionDate" DATE;
UPDATE "grievances" SET "languageCode" = lower("language"::text);
ALTER TABLE "grievances" DROP COLUMN "language";

-- 3.5 Documents: single fileId + language -> document_files (one MAIN file, version 1).
INSERT INTO "document_files" ("id", "documentId", "fileId", "kind", "languageTag", "contentLanguages",
                              "version", "isCurrent", "displayOrder", "uploadedById", "createdAt")
SELECT gen_random_uuid(), d.id, d."fileId", 'MAIN',
       CASE d."language" WHEN 'EN' THEN 'en' WHEN 'GU' THEN 'gu' ELSE 'und' END,
       CASE d."language" WHEN 'EN' THEN ARRAY['en'] WHEN 'GU' THEN ARRAY['gu'] ELSE ARRAY[]::text[] END,
       1, true, 0, d."createdById", d."createdAt"
  FROM "documents" d;
ALTER TABLE "documents" DROP COLUMN "fileId", DROP COLUMN "language";

-- 3.6 Schemes: free-text department -> departments row (level NATIONAL, code LEGACY-*,
--     legacyName = original text, PENDING_REVIEW until an administrator reclassifies it) + departmentId.
ALTER TABLE "schemes" ADD COLUMN "departmentId" UUID;
INSERT INTO "departments" ("id", "code", "level", "legacyName", "reviewStatus", "name", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'LEGACY-' || upper(substr(md5(d), 1, 12)), 'NATIONAL', d, 'PENDING_REVIEW', "_v02_l10n_guess"(d), true, now(), now()
  FROM (SELECT DISTINCT btrim("department") AS d FROM "schemes" WHERE NULLIF(btrim("department"), '') IS NOT NULL) s;
UPDATE "schemes" s SET "departmentId" = dep.id
  FROM "departments" dep
 WHERE NULLIF(btrim(s."department"), '') IS NOT NULL
   AND dep.code = 'LEGACY-' || upper(substr(md5(btrim(s."department")), 1, 12));
ALTER TABLE "schemes" DROP COLUMN "department";

-- 3.7 Finance.
-- Budgets: totals are computed from lines (pre-flight proved they matched); versioning added.
ALTER TABLE "budgets" DROP COLUMN "totalEstimatedReceipts", DROP COLUMN "totalEstimatedExpenditure",
  ADD COLUMN "version" SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN "kind" "BudgetKind" NOT NULL DEFAULT 'ORIGINAL',
  ADD COLUMN "supersedesId" UUID;

-- Budget lines: type (BudgetLineType) -> direction (FlowDirection), same values.
ALTER TABLE "budget_lines" RENAME COLUMN "type" TO "direction";
ALTER TABLE "budget_lines" ALTER COLUMN "direction" TYPE "FlowDirection" USING ("direction"::text::"FlowDirection"),
  ADD COLUMN "accountHeadId" UUID,
  DROP COLUMN "revisedAmount"; -- pre-flight proved it is empty

-- Allocations: releasedAmount / releasedOn -> first fund_releases instalment.
ALTER TABLE "fund_allocations" ADD COLUMN "entryType" "FinancialEntryType" NOT NULL DEFAULT 'ORIGINAL',
  ADD COLUMN "reversalOfId" UUID,
  ADD COLUMN "correctionReason" VARCHAR(1000);
INSERT INTO "fund_releases" ("id", "gramPanchayatId", "allocationId", "installmentNumber", "amount", "releasedOn",
                             "entryType", "contentStatus", "publishedAt", "createdById", "createdAt", "updatedAt")
SELECT gen_random_uuid(), a."gramPanchayatId", a.id, 1, a."releasedAmount",
       COALESCE(a."releasedOn", a."orderDate", (a."createdAt" AT TIME ZONE 'Asia/Kolkata')::date),
       'ORIGINAL', a."contentStatus", a."publishedAt", a."createdById", a."createdAt", now()
  FROM "fund_allocations" a
 WHERE a."releasedAmount" > 0;
ALTER TABLE "fund_allocations" DROP COLUMN "releasedAmount", DROP COLUMN "releasedOn";

ALTER TABLE "expenses" ADD COLUMN "accountHeadId" UUID,
  ADD COLUMN "entryType" "FinancialEntryType" NOT NULL DEFAULT 'ORIGINAL',
  ADD COLUMN "reversalOfId" UUID,
  ADD COLUMN "correctionReason" VARCHAR(1000),
  ADD COLUMN "transactionReference" VARCHAR(120);

-- 3.8 Grievances: current assignee -> first assignment-history row (keeps the invariant
--     "assignedToId = active assignment"). Start time unknown in v0.1: updatedAt is used.
INSERT INTO "grievance_assignments" ("id", "grievanceId", "assignedToId", "level", "startedAt")
SELECT gen_random_uuid(), g.id, g."assignedToId", g."escalationLevel", g."updatedAt"
  FROM "grievances" g WHERE g."assignedToId" IS NOT NULL;
ALTER TABLE "grievance_attachments" ADD COLUMN "isInternal" BOOLEAN NOT NULL DEFAULT false;

-- 3.9 Identity.
ALTER TABLE "role_assignments" ADD COLUMN "scopeKey" VARCHAR(64),
  ADD COLUMN "revokedById" UUID,
  ADD COLUMN "revokeReason" VARCHAR(300);
UPDATE "role_assignments"
   SET "scopeKey" = "scopeLevel"::text || ':' ||
                    COALESCE(COALESCE("stateId", "districtId", "talukaId", "gramPanchayatId")::text, 'ALL');
ALTER TABLE "role_assignments" ALTER COLUMN "scopeKey" SET NOT NULL;

-- 3.10 Files: scan status. Existing files were never scanned: PENDING_SCAN (not served until CLEAN),
--      with the first entry of their scan history.
ALTER TABLE "files" ADD COLUMN "scanStatus" "FileScanStatus" NOT NULL DEFAULT 'PENDING_SCAN',
  ADD COLUMN "scannedAt" TIMESTAMPTZ(3);
INSERT INTO "file_scan_events" ("fileId", "fromStatus", "toStatus", "engine", "detail", "createdAt")
SELECT "id", NULL, 'PENDING_SCAN', 'v0.2-migration', 'Existing file queued for security scanning', now() FROM "files";

-- 3.11 Audit log hash chain columns; existing rows are chained in Part 5.
ALTER TABLE "audit_logs" ADD COLUMN "prevHash" VARCHAR(64), ADD COLUMN "hash" VARCHAR(64) NOT NULL DEFAULT '';

-- 3.12 Retire replaced enum types and temporary helpers.
DROP TYPE "Language";
DROP TYPE "PublicationStatus";
DROP TYPE "BudgetLineType";
DROP FUNCTION "_v02_l10n_guess"(text);
DROP FUNCTION "_v02_l10n"(text, text);


-- CreateIndex
CREATE UNIQUE INDEX "departments_code_key" ON "departments"("code");

-- CreateIndex
CREATE INDEX "departments_level_stateId_idx" ON "departments"("level", "stateId");

-- CreateIndex
CREATE INDEX "departments_reviewStatus_idx" ON "departments"("reviewStatus");

-- CreateIndex
CREATE INDEX "department_reclassifications_departmentId_createdAt_idx" ON "department_reclassifications"("departmentId", "createdAt");

-- CreateIndex
CREATE INDEX "department_contacts_departmentId_idx" ON "department_contacts"("departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "document_files_supersedesId_key" ON "document_files"("supersedesId");

-- CreateIndex
CREATE INDEX "document_files_documentId_isCurrent_idx" ON "document_files"("documentId", "isCurrent");

-- CreateIndex
CREATE INDEX "file_scan_events_fileId_createdAt_idx" ON "file_scan_events"("fileId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "account_heads_code_key" ON "account_heads"("code");

-- CreateIndex
CREATE INDEX "account_heads_parentId_idx" ON "account_heads"("parentId");

-- CreateIndex
CREATE INDEX "fund_releases_gramPanchayatId_releasedOn_idx" ON "fund_releases"("gramPanchayatId", "releasedOn");

-- CreateIndex
CREATE UNIQUE INDEX "fund_releases_id_gramPanchayatId_key" ON "fund_releases"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_releases_installment_key" ON "fund_releases"("allocationId", "installmentNumber") WHERE ("entryType" = 'ORIGINAL' AND "deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "fund_releases_reversalOfId_gramPanchayatId_key" ON "fund_releases"("reversalOfId", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "revenue_receipts_gramPanchayatId_financialYear_contentStatu_idx" ON "revenue_receipts"("gramPanchayatId", "financialYear", "contentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "revenue_receipts_id_gramPanchayatId_key" ON "revenue_receipts"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "revenue_receipts_reversalOfId_gramPanchayatId_key" ON "revenue_receipts"("reversalOfId", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "locality_types_platform_key" ON "locality_types"("code") WHERE ("stateId" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "locality_types_state_key" ON "locality_types"("stateId", "code") WHERE ("stateId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "localities_gramPanchayatId_isActive_idx" ON "localities"("gramPanchayatId", "isActive");

-- CreateIndex
CREATE INDEX "localities_villageId_idx" ON "localities"("villageId");

-- CreateIndex
CREATE INDEX "localities_parentId_idx" ON "localities"("parentId");

-- CreateIndex
CREATE INDEX "localities_typeId_idx" ON "localities"("typeId");

-- CreateIndex
CREATE UNIQUE INDEX "localities_id_gramPanchayatId_key" ON "localities"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "grievance_issue_templates_code_key" ON "grievance_issue_templates"("code");

-- CreateIndex
CREATE INDEX "grievance_issue_templates_categoryId_isActive_idx" ON "grievance_issue_templates"("categoryId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "grievance_issue_templates_id_categoryId_key" ON "grievance_issue_templates"("id", "categoryId");

-- CreateIndex
CREATE INDEX "grievance_assignments_grievanceId_startedAt_idx" ON "grievance_assignments"("grievanceId", "startedAt");

-- CreateIndex
CREATE INDEX "grievance_assignments_assignedToId_endedAt_idx" ON "grievance_assignments"("assignedToId", "endedAt");

-- CreateIndex
CREATE UNIQUE INDEX "grievance_assignments_one_active_key" ON "grievance_assignments"("grievanceId") WHERE ("endedAt" IS NULL);

-- CreateIndex
CREATE INDEX "grievance_actions_responsibleUserId_status_idx" ON "grievance_actions"("responsibleUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "grievance_actions_grievanceId_sequence_key" ON "grievance_actions"("grievanceId", "sequence");

-- CreateIndex
CREATE INDEX "permission_grants_userId_revokedAt_idx" ON "permission_grants"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "permission_grants_permission_idx" ON "permission_grants"("permission");

-- CreateIndex
CREATE UNIQUE INDEX "state_languages_stateId_fallbackOrder_key" ON "state_languages"("stateId", "fallbackOrder");

-- CreateIndex
CREATE UNIQUE INDEX "state_languages_one_default_key" ON "state_languages"("stateId") WHERE ("isDefault");

-- CreateIndex
CREATE UNIQUE INDEX "localization_rules_platform_key" ON "localization_rules"("contentType", "fieldKey", "languageCode") WHERE ("stateId" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "localization_rules_state_key" ON "localization_rules"("contentType", "fieldKey", "languageCode", "stateId") WHERE ("stateId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "translation_status_gramPanchayatId_languageCode_isComplete_idx" ON "translation_status"("gramPanchayatId", "languageCode", "isComplete");

-- CreateIndex
CREATE INDEX "translation_status_stateId_languageCode_isComplete_idx" ON "translation_status"("stateId", "languageCode", "isComplete");

-- CreateIndex
CREATE INDEX "translation_revisions_entityType_entityId_fieldKey_language_idx" ON "translation_revisions"("entityType", "entityId", "fieldKey", "languageCode", "createdAt");

-- CreateIndex
CREATE INDEX "translation_revisions_changedById_createdAt_idx" ON "translation_revisions"("changedById", "createdAt");

-- CreateIndex
CREATE INDEX "search_entries_gramPanchayatId_isPublic_entityType_idx" ON "search_entries"("gramPanchayatId", "isPublic", "entityType");

-- CreateIndex
CREATE INDEX "search_entries_stateId_isPublic_entityType_idx" ON "search_entries"("stateId", "isPublic", "entityType");

-- CreateIndex
CREATE INDEX "search_entries_title_trgm_idx" ON "search_entries" USING GIN ("title" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "search_entries_body_trgm_idx" ON "search_entries" USING GIN ("body" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "search_entries_vector_idx" ON "search_entries" USING GIN ("searchVector");

-- CreateIndex
CREATE UNIQUE INDEX "search_entries_entityType_entityId_languageCode_key" ON "search_entries"("entityType", "entityId", "languageCode");

-- CreateIndex
CREATE INDEX "media_categories_gramPanchayatId_idx" ON "media_categories"("gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "media_categories_scopeKey_code_key" ON "media_categories"("scopeKey", "code");

-- CreateIndex
CREATE UNIQUE INDEX "media_tags_scopeKey_slug_key" ON "media_tags"("scopeKey", "slug");

-- CreateIndex
CREATE INDEX "media_assets_gramPanchayatId_kind_contentStatus_createdAt_idx" ON "media_assets"("gramPanchayatId", "kind", "contentStatus", "createdAt");

-- CreateIndex
CREATE INDEX "media_assets_stateId_kind_contentStatus_idx" ON "media_assets"("stateId", "kind", "contentStatus");

-- CreateIndex
CREATE INDEX "media_assets_categoryId_idx" ON "media_assets"("categoryId");

-- CreateIndex
CREATE INDEX "media_assets_fileId_idx" ON "media_assets"("fileId");

-- CreateIndex
CREATE INDEX "media_asset_tags_tagId_idx" ON "media_asset_tags"("tagId");

-- CreateIndex
CREATE INDEX "albums_gramPanchayatId_contentStatus_publishAt_idx" ON "albums"("gramPanchayatId", "contentStatus", "publishAt");

-- CreateIndex
CREATE INDEX "albums_stateId_contentStatus_idx" ON "albums"("stateId", "contentStatus");

-- CreateIndex
CREATE INDEX "albums_eventId_idx" ON "albums"("eventId");

-- CreateIndex
CREATE INDEX "album_items_assetId_idx" ON "album_items"("assetId");

-- CreateIndex
CREATE INDEX "album_items_albumId_sortOrder_idx" ON "album_items"("albumId", "sortOrder");

-- CreateIndex
CREATE INDEX "events_gramPanchayatId_contentStatus_startsAt_idx" ON "events"("gramPanchayatId", "contentStatus", "startsAt");

-- CreateIndex
CREATE INDEX "events_stateId_contentStatus_startsAt_idx" ON "events"("stateId", "contentStatus", "startsAt");

-- CreateIndex
CREATE INDEX "banners_gramPanchayatId_placement_contentStatus_publishAt_idx" ON "banners"("gramPanchayatId", "placement", "contentStatus", "publishAt");

-- CreateIndex
CREATE INDEX "banners_stateId_placement_contentStatus_idx" ON "banners"("stateId", "placement", "contentStatus");

-- CreateIndex
CREATE INDEX "banner_images_assetId_idx" ON "banner_images"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "banner_images_bannerId_languageTag_key" ON "banner_images"("bannerId", "languageTag");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_policies_platform_key" ON "workflow_policies"("contentType") WHERE ("stateId" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "workflow_policies_state_key" ON "workflow_policies"("contentType", "stateId") WHERE ("stateId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "verification_records_entityType_entityId_createdAt_idx" ON "verification_records"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "verification_records_gramPanchayatId_createdAt_idx" ON "verification_records"("gramPanchayatId", "createdAt");

-- CreateIndex
CREATE INDEX "verification_records_actorId_createdAt_idx" ON "verification_records"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "schemes_contentStatus_level_sector_idx" ON "schemes"("contentStatus", "level", "sector");

-- CreateIndex
CREATE INDEX "documents_gramPanchayatId_contentStatus_category_idx" ON "documents"("gramPanchayatId", "contentStatus", "category");

-- CreateIndex
CREATE INDEX "documents_stateId_contentStatus_idx" ON "documents"("stateId", "contentStatus");

-- CreateIndex
CREATE INDEX "announcements_gramPanchayatId_contentStatus_publishedAt_idx" ON "announcements"("gramPanchayatId", "contentStatus", "publishedAt");

-- CreateIndex
CREATE INDEX "announcements_talukaId_contentStatus_idx" ON "announcements"("talukaId", "contentStatus");

-- CreateIndex
CREATE INDEX "announcements_districtId_contentStatus_idx" ON "announcements"("districtId", "contentStatus");

-- CreateIndex
CREATE INDEX "announcements_stateId_contentStatus_idx" ON "announcements"("stateId", "contentStatus");

-- CreateIndex
CREATE INDEX "files_sha256_idx" ON "files"("sha256");

-- CreateIndex
CREATE INDEX "files_scanStatus_idx" ON "files"("scanStatus");

-- CreateIndex
CREATE UNIQUE INDEX "budgets_gramPanchayatId_financialYear_version_key" ON "budgets"("gramPanchayatId", "financialYear", "version");

-- CreateIndex
CREATE UNIQUE INDEX "budgets_id_gramPanchayatId_key" ON "budgets"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "budgets_supersedesId_gramPanchayatId_key" ON "budgets"("supersedesId", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "budget_lines_budgetId_direction_idx" ON "budget_lines"("budgetId", "direction");

-- CreateIndex
CREATE INDEX "fund_allocations_gramPanchayatId_financialYear_contentStatu_idx" ON "fund_allocations"("gramPanchayatId", "financialYear", "contentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "fund_allocations_id_gramPanchayatId_key" ON "fund_allocations"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_allocations_reversalOfId_gramPanchayatId_key" ON "fund_allocations"("reversalOfId", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "expenses_gramPanchayatId_financialYear_contentStatus_idx" ON "expenses"("gramPanchayatId", "financialYear", "contentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_id_gramPanchayatId_key" ON "expenses"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_voucher_key" ON "expenses"("gramPanchayatId", "financialYear", "voucherNumber") WHERE ("voucherNumber" IS NOT NULL AND "entryType" = 'ORIGINAL' AND "deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "expenses_reversalOfId_gramPanchayatId_key" ON "expenses"("reversalOfId", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "districts_stateId_idx" ON "districts"("stateId");

-- CreateIndex
CREATE UNIQUE INDEX "districts_id_stateId_key" ON "districts"("id", "stateId");

-- CreateIndex
CREATE INDEX "talukas_districtId_idx" ON "talukas"("districtId");

-- CreateIndex
CREATE UNIQUE INDEX "talukas_id_districtId_stateId_key" ON "talukas"("id", "districtId", "stateId");

-- CreateIndex
CREATE INDEX "villages_gramPanchayatId_idx" ON "villages"("gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "villages_id_gramPanchayatId_key" ON "villages"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "wards_id_gramPanchayatId_key" ON "wards"("id", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "gram_sabha_meetings_gramPanchayatId_contentStatus_idx" ON "gram_sabha_meetings"("gramPanchayatId", "contentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "gram_sabha_meetings_id_gramPanchayatId_key" ON "gram_sabha_meetings"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "resolutions_id_gramPanchayatId_key" ON "resolutions"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "resolutions_number_key" ON "resolutions"("gramPanchayatId", "resolutionNumber") WHERE ("deletedAt" IS NULL);

-- CreateIndex
CREATE INDEX "grievances_projectId_idx" ON "grievances"("projectId");

-- CreateIndex
CREATE INDEX "role_assignments_talukaId_idx" ON "role_assignments"("talukaId");

-- CreateIndex
CREATE INDEX "role_assignments_districtId_idx" ON "role_assignments"("districtId");

-- CreateIndex
CREATE INDEX "role_assignments_stateId_idx" ON "role_assignments"("stateId");

-- CreateIndex
CREATE UNIQUE INDEX "role_assignments_active_key" ON "role_assignments"("userId", "role", "scopeKey") WHERE ("revokedAt" IS NULL);

-- CreateIndex
CREATE INDEX "sessions_expiresAt_idx" ON "sessions"("expiresAt");

-- CreateIndex
CREATE INDEX "device_tokens_sessionId_idx" ON "device_tokens"("sessionId");

-- CreateIndex
CREATE INDEX "projects_gramPanchayatId_contentStatus_status_idx" ON "projects"("gramPanchayatId", "contentStatus", "status");

-- CreateIndex
CREATE UNIQUE INDEX "projects_id_gramPanchayatId_key" ON "projects"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "projects_work_code_key" ON "projects"("gramPanchayatId", "workCode") WHERE ("workCode" IS NOT NULL AND "deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "project_progress_updates_id_projectId_key" ON "project_progress_updates"("id", "projectId");


-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "districts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_talukaId_fkey" FOREIGN KEY ("talukaId") REFERENCES "talukas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department_reclassifications" ADD CONSTRAINT "department_reclassifications_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department_reclassifications" ADD CONSTRAINT "department_reclassifications_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department_reclassifications" ADD CONSTRAINT "department_reclassifications_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department_contacts" ADD CONSTRAINT "department_contacts_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schemes" ADD CONSTRAINT "schemes_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schemes" ADD CONSTRAINT "schemes_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schemes" ADD CONSTRAINT "schemes_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schemes" ADD CONSTRAINT "schemes_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "document_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "districts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_talukaId_fkey" FOREIGN KEY ("talukaId") REFERENCES "talukas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_attachmentFileId_fkey" FOREIGN KEY ("attachmentFileId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_meetingId_gramPanchayatId_fkey" FOREIGN KEY ("meetingId", "gramPanchayatId") REFERENCES "gram_sabha_meetings"("id", "gramPanchayatId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_scan_events" ADD CONSTRAINT "file_scan_events_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_scan_events" ADD CONSTRAINT "file_scan_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_sources" ADD CONSTRAINT "fund_sources_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_heads" ADD CONSTRAINT "account_heads_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "account_heads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_heads" ADD CONSTRAINT "account_heads_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_supersedesId_gramPanchayatId_fkey" FOREIGN KEY ("supersedesId", "gramPanchayatId") REFERENCES "budgets"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_resolutionId_gramPanchayatId_fkey" FOREIGN KEY ("resolutionId", "gramPanchayatId") REFERENCES "resolutions"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_accountHeadId_fkey" FOREIGN KEY ("accountHeadId") REFERENCES "account_heads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_documentFileId_fkey" FOREIGN KEY ("documentFileId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_reversalOfId_gramPanchayatId_fkey" FOREIGN KEY ("reversalOfId", "gramPanchayatId") REFERENCES "fund_allocations"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_releases" ADD CONSTRAINT "fund_releases_allocationId_gramPanchayatId_fkey" FOREIGN KEY ("allocationId", "gramPanchayatId") REFERENCES "fund_allocations"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_releases" ADD CONSTRAINT "fund_releases_documentFileId_fkey" FOREIGN KEY ("documentFileId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_releases" ADD CONSTRAINT "fund_releases_reversalOfId_gramPanchayatId_fkey" FOREIGN KEY ("reversalOfId", "gramPanchayatId") REFERENCES "fund_releases"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_releases" ADD CONSTRAINT "fund_releases_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_fundSourceId_fkey" FOREIGN KEY ("fundSourceId") REFERENCES "fund_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_accountHeadId_fkey" FOREIGN KEY ("accountHeadId") REFERENCES "account_heads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_reversalOfId_gramPanchayatId_fkey" FOREIGN KEY ("reversalOfId", "gramPanchayatId") REFERENCES "revenue_receipts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_accountHeadId_fkey" FOREIGN KEY ("accountHeadId") REFERENCES "account_heads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_projectId_gramPanchayatId_fkey" FOREIGN KEY ("projectId", "gramPanchayatId") REFERENCES "projects"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_budgetLineId_fkey" FOREIGN KEY ("budgetLineId") REFERENCES "budget_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_billFileId_fkey" FOREIGN KEY ("billFileId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_reversalOfId_gramPanchayatId_fkey" FOREIGN KEY ("reversalOfId", "gramPanchayatId") REFERENCES "expenses"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "states" ADD CONSTRAINT "states_defaultLanguageCode_fkey" FOREIGN KEY ("defaultLanguageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "talukas" ADD CONSTRAINT "talukas_districtId_stateId_fkey" FOREIGN KEY ("districtId", "stateId") REFERENCES "districts"("id", "stateId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_panchayats" ADD CONSTRAINT "gram_panchayats_talukaId_districtId_stateId_fkey" FOREIGN KEY ("talukaId", "districtId", "stateId") REFERENCES "talukas"("id", "districtId", "stateId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_panchayats" ADD CONSTRAINT "gram_panchayats_coverPhotoId_fkey" FOREIGN KEY ("coverPhotoId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "locality_types" ADD CONSTRAINT "locality_types_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localities" ADD CONSTRAINT "localities_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localities" ADD CONSTRAINT "localities_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localities" ADD CONSTRAINT "localities_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localities" ADD CONSTRAINT "localities_parentId_gramPanchayatId_fkey" FOREIGN KEY ("parentId", "gramPanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localities" ADD CONSTRAINT "localities_typeId_fkey" FOREIGN KEY ("typeId") REFERENCES "locality_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_sabha_meetings" ADD CONSTRAINT "gram_sabha_meetings_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_sabha_meetings" ADD CONSTRAINT "gram_sabha_meetings_minutesFileId_fkey" FOREIGN KEY ("minutesFileId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_sabha_meetings" ADD CONSTRAINT "gram_sabha_meetings_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resolutions" ADD CONSTRAINT "resolutions_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resolutions" ADD CONSTRAINT "resolutions_meetingId_gramPanchayatId_fkey" FOREIGN KEY ("meetingId", "gramPanchayatId") REFERENCES "gram_sabha_meetings"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resolutions" ADD CONSTRAINT "resolutions_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resolutions" ADD CONSTRAINT "resolutions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_categories" ADD CONSTRAINT "grievance_categories_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_issue_templates" ADD CONSTRAINT "grievance_issue_templates_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "grievance_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_localityId_gramPanchayatId_fkey" FOREIGN KEY ("localityId", "gramPanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_projectId_gramPanchayatId_fkey" FOREIGN KEY ("projectId", "gramPanchayatId") REFERENCES "projects"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_issueTemplateId_categoryId_fkey" FOREIGN KEY ("issueTemplateId", "categoryId") REFERENCES "grievance_issue_templates"("id", "categoryId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_assignments" ADD CONSTRAINT "grievance_assignments_grievanceId_fkey" FOREIGN KEY ("grievanceId") REFERENCES "grievances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_assignments" ADD CONSTRAINT "grievance_assignments_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_assignments" ADD CONSTRAINT "grievance_assignments_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_grievanceId_fkey" FOREIGN KEY ("grievanceId") REFERENCES "grievances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_responsibleUserId_fkey" FOREIGN KEY ("responsibleUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_evidenceFileId_fkey" FOREIGN KEY ("evidenceFileId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_attachments" ADD CONSTRAINT "grievance_attachments_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_attachments" ADD CONSTRAINT "grievance_attachments_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_events" ADD CONSTRAINT "grievance_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_preferredLanguageCode_fkey" FOREIGN KEY ("preferredLanguageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_homePanchayatId_fkey" FOREIGN KEY ("homePanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_homeVillageId_homePanchayatId_fkey" FOREIGN KEY ("homeVillageId", "homePanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_homeLocalityId_homePanchayatId_fkey" FOREIGN KEY ("homeLocalityId", "homePanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "districts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_talukaId_fkey" FOREIGN KEY ("talukaId") REFERENCES "talukas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "districts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_talukaId_fkey" FOREIGN KEY ("talukaId") REFERENCES "talukas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "state_languages" ADD CONSTRAINT "state_languages_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "state_languages" ADD CONSTRAINT "state_languages_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localization_rules" ADD CONSTRAINT "localization_rules_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localization_rules" ADD CONSTRAINT "localization_rules_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "localization_rules" ADD CONSTRAINT "localization_rules_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_status" ADD CONSTRAINT "translation_status_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_status" ADD CONSTRAINT "translation_status_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_status" ADD CONSTRAINT "translation_status_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_revisions" ADD CONSTRAINT "translation_revisions_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_revisions" ADD CONSTRAINT "translation_revisions_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_revisions" ADD CONSTRAINT "translation_revisions_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_languageCode_fkey" FOREIGN KEY ("languageCode") REFERENCES "languages"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "districts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_talukaId_fkey" FOREIGN KEY ("talukaId") REFERENCES "talukas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_entries" ADD CONSTRAINT "search_entries_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_categories" ADD CONSTRAINT "media_categories_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_categories" ADD CONSTRAINT "media_categories_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_tags" ADD CONSTRAINT "media_tags_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_tags" ADD CONSTRAINT "media_tags_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_optimizedFileId_fkey" FOREIGN KEY ("optimizedFileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_thumbnailFileId_fkey" FOREIGN KEY ("thumbnailFileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "media_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_asset_tags" ADD CONSTRAINT "media_asset_tags_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "media_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_asset_tags" ADD CONSTRAINT "media_asset_tags_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "media_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "albums" ADD CONSTRAINT "albums_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "albums" ADD CONSTRAINT "albums_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "albums" ADD CONSTRAINT "albums_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "media_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "albums" ADD CONSTRAINT "albums_coverAssetId_fkey" FOREIGN KEY ("coverAssetId") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "albums" ADD CONSTRAINT "albums_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "albums" ADD CONSTRAINT "albums_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "albums"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_localityId_gramPanchayatId_fkey" FOREIGN KEY ("localityId", "gramPanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_meetingId_gramPanchayatId_fkey" FOREIGN KEY ("meetingId", "gramPanchayatId") REFERENCES "gram_sabha_meetings"("id", "gramPanchayatId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "media_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_coverAssetId_fkey" FOREIGN KEY ("coverAssetId") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "media_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_announcementId_fkey" FOREIGN KEY ("announcementId") REFERENCES "announcements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "albums"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banner_images" ADD CONSTRAINT "banner_images_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "banners"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banner_images" ADD CONSTRAINT "banner_images_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "panchayat_functionaries" ADD CONSTRAINT "panchayat_functionaries_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "panchayat_functionaries" ADD CONSTRAINT "panchayat_functionaries_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "panchayat_functionaries" ADD CONSTRAINT "panchayat_functionaries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_villageId_gramPanchayatId_fkey" FOREIGN KEY ("villageId", "gramPanchayatId") REFERENCES "villages"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_wardId_gramPanchayatId_fkey" FOREIGN KEY ("wardId", "gramPanchayatId") REFERENCES "wards"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_localityId_gramPanchayatId_fkey" FOREIGN KEY ("localityId", "gramPanchayatId") REFERENCES "localities"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_resolutionId_gramPanchayatId_fkey" FOREIGN KEY ("resolutionId", "gramPanchayatId") REFERENCES "resolutions"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_progress_updates" ADD CONSTRAINT "project_progress_updates_reportedById_fkey" FOREIGN KEY ("reportedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_photos" ADD CONSTRAINT "project_photos_progressUpdateId_projectId_fkey" FOREIGN KEY ("progressUpdateId", "projectId") REFERENCES "project_progress_updates"("id", "projectId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_photos" ADD CONSTRAINT "project_photos_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_photos" ADD CONSTRAINT "project_photos_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_policies" ADD CONSTRAINT "workflow_policies_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_policies" ADD CONSTRAINT "workflow_policies_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verification_records" ADD CONSTRAINT "verification_records_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verification_records" ADD CONSTRAINT "verification_records_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- -----------------------------------------------------------------------------
-- Part 5. Integrity rules Prisma cannot express (CHECK constraints, triggers, functions).
-- Prisma does not introspect CHECKs, triggers or functions, so they cause no schema drift.
-- -----------------------------------------------------------------------------

-- ===== 5.1 Localized text =====================================================

-- Shape: an object of "<primary language tag>" -> non-blank, NFC-normalised string.
CREATE FUNCTION localized_text_is_valid(j jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT j IS NULL OR (
    jsonb_typeof(j) = 'object' AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(j) e
       WHERE e.key !~ '^[a-z]{2,3}$'
          OR jsonb_typeof(e.value) <> 'string'
          OR btrim(e.value #>> '{}') = ''
          OR NOT ((e.value #>> '{}') IS NFC NORMALIZED)))
$$;

-- Keys must be languages registered in "languages" (a trigger, so adding Hindi needs no migration).
CREATE FUNCTION enforce_registered_languages() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text;
  val jsonb;
  bad text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    val := to_jsonb(NEW) -> col;
    IF val IS NOT NULL AND jsonb_typeof(val) = 'object' THEN
      SELECT k INTO bad FROM jsonb_object_keys(val) AS k
       WHERE NOT EXISTS (SELECT 1 FROM languages l WHERE l.code = k) LIMIT 1;
      IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'Unregistered language "%" in %.%', bad, TG_TABLE_NAME, col USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

-- Temporary: clean existing values before the CHECKs are added (NFC, trim, drop blank keys).
CREATE FUNCTION "_v02_l10n_clean"(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN j IS NULL OR jsonb_typeof(j) <> 'object' THEN j ELSE
    COALESCE((SELECT jsonb_object_agg(lower(e.key),
                       CASE WHEN jsonb_typeof(e.value) = 'string'
                            THEN to_jsonb(btrim(normalize(e.value #>> '{}', NFC))) ELSE e.value END)
                FROM jsonb_each(j) e
               WHERE NOT (jsonb_typeof(e.value) = 'string' AND btrim(e.value #>> '{}') = '')), '{}'::jsonb)
  END
$$;

-- Every translatable column: clean existing data, add shape CHECK, non-empty CHECK for
-- required columns, and the registered-language trigger.
DO $$
DECLARE
  r record;
  c text;
  n bigint;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      -- (table, translatable columns, columns that must contain at least one language)
      ('states',                    ARRAY['name'],                                     ARRAY['name']),
      ('districts',                 ARRAY['name'],                                     ARRAY['name']),
      ('talukas',                   ARRAY['name'],                                     ARRAY['name']),
      ('gram_panchayats',           ARRAY['name','about','address','officeHours'],     ARRAY['name']),
      ('villages',                  ARRAY['name'],                                     ARRAY['name']),
      ('wards',                     ARRAY['name'],                                     ARRAY[]::text[]),
      ('localities',                ARRAY['name'],                                     ARRAY['name']),
      ('panchayat_functionaries',   ARRAY['name','designationTitle'],                  ARRAY['name']),
      ('option_labels',             ARRAY['label','description'],                      ARRAY['label']),
      ('grievance_categories',      ARRAY['name','description'],                       ARRAY['name']),
      ('grievance_issue_templates', ARRAY['title','description'],                      ARRAY['title']),
      ('departments',               ARRAY['name','description'],                       ARRAY['name']),
      ('department_contacts',       ARRAY['designationTitle','name'],                  ARRAY['designationTitle']),
      ('schemes',                   ARRAY['name','summary','description','eligibility','benefits','howToApply','requiredDocuments'], ARRAY['name']),
      ('documents',                 ARRAY['title','description'],                      ARRAY['title']),
      ('document_files',            ARRAY['title'],                                    ARRAY[]::text[]),
      ('announcements',             ARRAY['title','body'],                             ARRAY['title','body']),
      ('fund_sources',              ARRAY['name'],                                     ARRAY['name']),
      ('account_heads',             ARRAY['name'],                                     ARRAY['name']),
      ('budgets',                   ARRAY['notes'],                                    ARRAY[]::text[]),
      ('budget_lines',              ARRAY['head'],                                     ARRAY['head']),
      ('fund_allocations',          ARRAY['purpose'],                                  ARRAY[]::text[]),
      ('revenue_receipts',          ARRAY['description'],                              ARRAY[]::text[]),
      ('expenses',                  ARRAY['description'],                              ARRAY['description']),
      ('projects',                  ARRAY['title','description','locationText'],       ARRAY['title']),
      ('project_progress_updates',  ARRAY['note'],                                     ARRAY[]::text[]),
      ('project_photos',            ARRAY['caption'],                                  ARRAY[]::text[]),
      ('gram_sabha_meetings',       ARRAY['title','agenda','venue','minutes'],         ARRAY['title']),
      ('resolutions',               ARRAY['title','text'],                             ARRAY['title','text']),
      ('notifications',             ARRAY['title','body'],                             ARRAY['title','body']),
      ('locality_types',            ARRAY['name','description'],                       ARRAY['name']),
      ('media_categories',          ARRAY['name','description'],                       ARRAY['name']),
      ('media_tags',                ARRAY['name'],                                     ARRAY['name']),
      ('media_assets',              ARRAY['title','caption','altText'],                ARRAY[]::text[]),
      ('albums',                    ARRAY['title','description'],                      ARRAY['title']),
      ('album_items',               ARRAY['caption'],                                  ARRAY[]::text[]),
      ('events',                    ARRAY['title','description','venue'],             ARRAY['title']),
      ('banners',                   ARRAY['title','subtitle','ctaLabel'],              ARRAY['title'])
    ) AS t(tbl, cols, required)
  LOOP
    FOREACH c IN ARRAY r.cols LOOP
      EXECUTE format('UPDATE %I SET %I = "_v02_l10n_clean"(%I) WHERE %I IS NOT NULL', r.tbl, c, c, c);
      EXECUTE format(
        'SELECT count(*) FROM %I t, jsonb_object_keys(CASE WHEN jsonb_typeof(t.%I) = ''object'' THEN t.%I ELSE ''{}''::jsonb END) k '
        'WHERE NOT EXISTS (SELECT 1 FROM languages l WHERE l.code = k)', r.tbl, c, c) INTO n;
      IF n > 0 THEN
        RAISE EXCEPTION 'v0.2: %.% contains % value(s) in unregistered languages', r.tbl, c, n;
      END IF;
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (localized_text_is_valid(%I))',
                     r.tbl, r.tbl || '_' || c || '_l10n_check', c);
    END LOOP;
    FOREACH c IN ARRAY r.required LOOP
      EXECUTE format('SELECT count(*) FROM %I WHERE %I = ''{}''::jsonb', r.tbl, c) INTO n;
      IF n > 0 THEN
        RAISE EXCEPTION 'v0.2: %.% is blank in % row(s); fill in a name/title in English or Gujarati first', r.tbl, c, n;
      END IF;
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%I <> ''{}''::jsonb)',
                     r.tbl, r.tbl || '_' || c || '_nonempty_check', c);
    END LOOP;
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages(%s)',
                   r.tbl || '_l10n_languages', r.tbl,
                   (SELECT string_agg(quote_literal(x), ', ') FROM unnest(r.cols) AS x));
  END LOOP;
END $$;

DROP FUNCTION "_v02_l10n_clean"(jsonb);

-- Registry formats.
ALTER TABLE "languages" ADD CONSTRAINT "languages_code_check" CHECK ("code" ~ '^[a-z]{2,3}$' AND "code" NOT IN ('und', 'mul'));
ALTER TABLE "state_languages" ADD CONSTRAINT "state_languages_order_check" CHECK ("fallbackOrder" > 0);
ALTER TABLE "localization_rules" ADD CONSTRAINT "localization_rules_key_check"
  CHECK ("contentType" ~ '^[a-z][a-z0-9-]*$' AND "fieldKey" ~ '^[a-z][A-Za-z0-9]*$');
ALTER TABLE "translation_status" ADD CONSTRAINT "translation_status_complete_check"
  CHECK ("isComplete" = (cardinality("missingRequired") = 0));

-- Document file language tags: a registered code, "mul" (bilingual / multilingual) or "und".
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_language_check" CHECK (
  ("languageTag" = 'und' AND cardinality("contentLanguages") = 0) OR
  ("languageTag" = 'mul' AND cardinality("contentLanguages") >= 2) OR
  ("languageTag" ~ '^[a-z]{2,3}$' AND "languageTag" NOT IN ('und', 'mul') AND "contentLanguages" = ARRAY["languageTag"]::text[])
);
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_version_check" CHECK ("version" >= 1);

CREATE FUNCTION document_files_registered_languages() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bad text;
BEGIN
  SELECT x INTO bad FROM unnest(NEW."contentLanguages") AS x
   WHERE NOT EXISTS (SELECT 1 FROM languages l WHERE l.code = x) LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Unregistered language "%" in document_files.contentLanguages', bad USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "document_files_languages" BEFORE INSERT OR UPDATE ON "document_files"
  FOR EACH ROW EXECUTE FUNCTION document_files_registered_languages();

-- Search vector (language-neutral 'simple' configuration; verified for Gujarati).
CREATE FUNCTION search_entries_set_vector() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchVector" := to_tsvector('simple', coalesce(NEW.title, '') || ' ' || coalesce(NEW.body, ''));
  RETURN NEW;
END $$;
CREATE TRIGGER "search_entries_vector" BEFORE INSERT OR UPDATE OF "title", "body" ON "search_entries"
  FOR EACH ROW EXECUTE FUNCTION search_entries_set_vector();

-- ===== 5.2 Identity and scopes ===============================================

-- Active users hold an E.164 number. Erasure replaces it with a per-user tombstone, which frees
-- the number for a new registration while the unique constraint stays a plain one (G6).
ALTER TABLE "users" ADD CONSTRAINT "users_phone_check" CHECK (
  "phone" ~ '^\+[1-9][0-9]{6,14}$' OR
  ("deletedAt" IS NOT NULL AND "phone" = 'erased:' || replace("id"::text, '-', '')));

ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_scope_key_check" CHECK (
  "scopeKey" = "scopeLevel"::text || ':' ||
               COALESCE(COALESCE("stateId", "districtId", "talukaId", "gramPanchayatId")::text, 'ALL'));

ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_scope_check" CHECK (
  ("scopeLevel" = 'NATIONAL'  AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NULL     AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'STATE'     AND "stateId" IS NOT NULL AND "districtId" IS NULL     AND "talukaId" IS NULL     AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'DISTRICT'  AND "stateId" IS NULL     AND "districtId" IS NOT NULL AND "talukaId" IS NULL     AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'TALUKA'    AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NOT NULL AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'PANCHAYAT' AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NULL     AND "gramPanchayatId" IS NOT NULL));
ALTER TABLE "permission_grants" ADD CONSTRAINT "permission_grants_expiry_check"
  CHECK ("expiresAt" IS NULL OR "expiresAt" > "createdAt");

ALTER TABLE "departments" ADD CONSTRAINT "departments_scope_check" CHECK (
  ("level" = 'NATIONAL' AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NULL) OR
  ("level" = 'STATE'    AND "stateId" IS NOT NULL AND "districtId" IS NULL     AND "talukaId" IS NULL) OR
  ("level" = 'DISTRICT' AND "stateId" IS NULL     AND "districtId" IS NOT NULL AND "talukaId" IS NULL) OR
  ("level" = 'TALUKA'   AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NOT NULL));

ALTER TABLE "workflow_policies" ADD CONSTRAINT "workflow_policies_level_check"
  CHECK ("verificationLevel" IS NULL OR "verificationLevel" IN ('TALUKA', 'DISTRICT', 'STATE'));
ALTER TABLE "workflow_policies" ADD CONSTRAINT "workflow_policies_type_check" CHECK ("contentType" ~ '^[a-z][a-z0-9-]*$');

-- Village / ward / locality must describe one place. Composite FKs already keep each inside the
-- row's Panchayat; this keeps them consistent with each other. A ward with no village (single-
-- village Panchayat) combines with any village of its Panchayat.
-- TG_ARGV: village column, ward column, locality column ('' when the table has none).
CREATE FUNCTION enforce_place_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  v_id uuid := NULLIF(rec ->> TG_ARGV[0], '')::uuid;
  w_id uuid := CASE WHEN TG_ARGV[1] = '' THEN NULL ELSE (rec ->> TG_ARGV[1])::uuid END;
  l_id uuid := CASE WHEN TG_ARGV[2] = '' THEN NULL ELSE (rec ->> TG_ARGV[2])::uuid END;
  w_village uuid;
  l_village uuid;
  l_ward uuid;
BEGIN
  IF w_id IS NOT NULL THEN
    SELECT "villageId" INTO w_village FROM wards WHERE id = w_id;
    IF v_id IS NOT NULL AND w_village IS NOT NULL AND w_village <> v_id THEN
      RAISE EXCEPTION '%: ward % belongs to another village', TG_TABLE_NAME, w_id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF l_id IS NOT NULL THEN
    SELECT "villageId", "wardId" INTO l_village, l_ward FROM localities WHERE id = l_id;
    IF v_id IS NULL OR l_village <> v_id THEN
      RAISE EXCEPTION '%: locality % requires its own village to be set', TG_TABLE_NAME, l_id USING ERRCODE = 'check_violation';
    END IF;
    IF w_id IS NOT NULL AND l_ward IS NOT NULL AND l_ward <> w_id THEN
      RAISE EXCEPTION '%: locality % lies in another ward', TG_TABLE_NAME, l_id USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "localities_place" BEFORE INSERT OR UPDATE ON "localities"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('villageId', 'wardId', '');
CREATE TRIGGER "projects_place" BEFORE INSERT OR UPDATE OF "villageId", "wardId", "localityId" ON "projects"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('villageId', 'wardId', 'localityId');
CREATE TRIGGER "grievances_place" BEFORE INSERT OR UPDATE OF "villageId", "wardId", "localityId" ON "grievances"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('villageId', 'wardId', 'localityId');
CREATE TRIGGER "users_place" BEFORE INSERT OR UPDATE OF "homeVillageId", "homeLocalityId" ON "users"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('homeVillageId', '', 'homeLocalityId');
CREATE TRIGGER "events_place" BEFORE INSERT OR UPDATE OF "villageId", "wardId", "localityId" ON "events"
  FOR EACH ROW EXECUTE FUNCTION enforce_place_consistency('villageId', 'wardId', 'localityId');

-- Changing a ward's village must not strand localities, projects or grievances that use it.
CREATE FUNCTION wards_village_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."villageId" IS NOT NULL AND NEW."villageId" IS DISTINCT FROM OLD."villageId" AND (
       EXISTS (SELECT 1 FROM localities WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM projects   WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM grievances WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM events     WHERE "wardId" = NEW.id AND "villageId" <> NEW."villageId")) THEN
    RAISE EXCEPTION 'Ward % is used with another village; move those records first', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "wards_village_change" BEFORE UPDATE OF "villageId" ON "wards"
  FOR EACH ROW EXECUTE FUNCTION wards_village_change_guard();

CREATE FUNCTION localities_place_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."villageId", NEW."wardId") IS DISTINCT FROM (OLD."villageId", OLD."wardId") AND (
       EXISTS (SELECT 1 FROM projects   WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM grievances WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM events     WHERE "localityId" = NEW.id AND ("villageId" <> NEW."villageId" OR "wardId" <> NEW."wardId")) OR
       EXISTS (SELECT 1 FROM localities WHERE "parentId" = NEW.id AND "villageId" <> NEW."villageId") OR
       EXISTS (SELECT 1 FROM users      WHERE "homeLocalityId" = NEW.id AND "homeVillageId" <> NEW."villageId")) THEN
    RAISE EXCEPTION 'Locality % is in use with its current village/ward; move those records first', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "localities_place_change" BEFORE UPDATE OF "villageId", "wardId" ON "localities"
  FOR EACH ROW EXECUTE FUNCTION localities_place_change_guard();

-- ===== 5.3 Complaints ========================================================

ALTER TABLE "grievance_assignments" ADD CONSTRAINT "grievance_assignments_period_check"
  CHECK ("endedAt" IS NULL OR "endedAt" >= "startedAt");
ALTER TABLE "grievance_assignments" ADD CONSTRAINT "grievance_assignments_end_reason_check"
  CHECK (("endedAt" IS NULL) = ("endReason" IS NULL));
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_sequence_check" CHECK ("sequence" > 0);
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_completion_check"
  CHECK (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL));
ALTER TABLE "grievance_actions" ADD CONSTRAINT "grievance_actions_owner_check"
  CHECK ("responsibleUserId" IS NOT NULL OR "responsibleName" IS NOT NULL OR "status" = 'CANCELLED');

-- grievances.assignedToId always mirrors the active assignment.
CREATE FUNCTION grievance_assignment_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE grievances g
     SET "assignedToId" = (SELECT a."assignedToId" FROM grievance_assignments a
                            WHERE a."grievanceId" = NEW."grievanceId" AND a."endedAt" IS NULL),
         "updatedAt" = now()
   WHERE g.id = NEW."grievanceId";
  RETURN NULL;
END $$;
CREATE TRIGGER "grievance_assignments_sync" AFTER INSERT OR UPDATE ON "grievance_assignments"
  FOR EACH ROW EXECUTE FUNCTION grievance_assignment_sync();

-- ===== 5.4 Finance ===========================================================

-- Amounts (v0.1 checks that referenced dropped columns were removed with them; re-added).
ALTER TABLE "budget_lines"     ADD CONSTRAINT "budget_lines_amount_check"     CHECK ("estimatedAmount" >= 0);
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_amount_check" CHECK ("sanctionedAmount" > 0);
ALTER TABLE "fund_releases"    ADD CONSTRAINT "fund_releases_amount_check"    CHECK ("amount" > 0);
ALTER TABLE "fund_releases"    ADD CONSTRAINT "fund_releases_installment_check" CHECK ("installmentNumber" > 0);
ALTER TABLE "fund_releases"    ADD CONSTRAINT "fund_releases_received_check"  CHECK ("receivedOn" IS NULL OR "receivedOn" >= "releasedOn");
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_amount_check" CHECK ("amount" > 0);
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_period_check" CHECK ("periodEnd" >= "periodStart");
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_fy_check"
  CHECK ("financialYear" ~ '^\d{4}-\d{2}$' AND right("financialYear", 2)::int = (left("financialYear", 4)::int + 1) % 100);

-- Budget versions.
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_version_check"
  CHECK ("version" >= 1 AND (("kind" = 'ORIGINAL') = ("supersedesId" IS NULL)));

-- Reversal shape: REVERSAL <=> reversalOfId, and a reason is mandatory.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (("entryType" = ''REVERSAL'') = ("reversalOfId" IS NOT NULL))',
                   t, t || '_reversal_link_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("entryType" = ''ORIGINAL'' OR "correctionReason" IS NOT NULL)',
                   t, t || '_reversal_reason_check');
  END LOOP;
END $$;

-- A reversal must mirror a PUBLISHED original exactly (same amount and financial year).
-- TG_ARGV[0] = amount column.
CREATE FUNCTION finance_check_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orig jsonb;
  cur jsonb := to_jsonb(NEW);
  amount_col text := TG_ARGV[0];
BEGIN
  IF NEW."entryType" <> 'REVERSAL' THEN
    RETURN NEW;
  END IF;
  EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE t.id = $1', TG_TABLE_NAME) INTO orig USING NEW."reversalOfId";
  IF orig IS NULL OR orig ->> 'entryType' <> 'ORIGINAL' THEN
    RAISE EXCEPTION 'A reversal must reference an ORIGINAL % entry', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  IF orig ->> 'contentStatus' <> 'PUBLISHED' THEN
    RAISE EXCEPTION 'Only a PUBLISHED % entry can be reversed; edit or delete the draft instead', TG_TABLE_NAME
      USING ERRCODE = 'check_violation';
  END IF;
  IF (orig ->> amount_col)::numeric <> (cur ->> amount_col)::numeric
     OR (orig ->> 'financialYear') IS DISTINCT FROM (cur ->> 'financialYear') THEN
    RAISE EXCEPTION 'A reversal must have the same amount and financial year as the original %', TG_TABLE_NAME
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "fund_allocations_reversal" BEFORE INSERT OR UPDATE ON "fund_allocations"
  FOR EACH ROW EXECUTE FUNCTION finance_check_reversal('sanctionedAmount');
CREATE TRIGGER "fund_releases_reversal" BEFORE INSERT OR UPDATE ON "fund_releases"
  FOR EACH ROW EXECUTE FUNCTION finance_check_reversal('amount');
CREATE TRIGGER "revenue_receipts_reversal" BEFORE INSERT OR UPDATE ON "revenue_receipts"
  FOR EACH ROW EXECUTE FUNCTION finance_check_reversal('amount');
CREATE TRIGGER "expenses_reversal" BEFORE INSERT OR UPDATE ON "expenses"
  FOR EACH ROW EXECUTE FUNCTION finance_check_reversal('amount');

-- Published financial records are immutable: no UPDATE, no DELETE.
CREATE FUNCTION finance_block_published_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."contentStatus" = 'PUBLISHED' THEN
    RAISE EXCEPTION '% % is published and cannot be changed (%); record a reversal instead',
      TG_TABLE_NAME, OLD.id, TG_OP USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['budgets', 'fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION finance_block_published_change()',
                   t || '_published_immutable', t);
  END LOOP;
END $$;

-- Lines of a published budget are immutable too.
CREATE FUNCTION budget_lines_block_published_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE budget_ids uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN budget_ids := ARRAY[NEW."budgetId"];
  ELSIF TG_OP = 'DELETE' THEN budget_ids := ARRAY[OLD."budgetId"];
  ELSE budget_ids := ARRAY[OLD."budgetId", NEW."budgetId"];
  END IF;
  IF EXISTS (SELECT 1 FROM budgets b WHERE b.id = ANY (budget_ids) AND b."contentStatus" = 'PUBLISHED') THEN
    RAISE EXCEPTION 'Lines of a published budget cannot be changed; create a REVISED budget version'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "budget_lines_published_immutable" BEFORE INSERT OR UPDATE OR DELETE ON "budget_lines"
  FOR EACH ROW EXECUTE FUNCTION budget_lines_block_published_change();

-- ===== 5.5 Append-only logs ==================================================

CREATE FUNCTION forbid_modification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['verification_records', 'translation_revisions', 'consents', 'grievance_events',
                           'department_reclassifications', 'file_scan_events'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_modification()',
                   t || '_no_update_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_modification()',
                   t || '_no_truncate', t);
  END LOOP;
END $$;

-- Separation of duties: whoever submitted a record cannot verify or approve it.
CREATE FUNCTION verification_separation_of_duties() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE submitter uuid;
BEGIN
  IF NEW.action IN ('VERIFIED', 'APPROVED') THEN
    SELECT v."actorId" INTO submitter FROM verification_records v
     WHERE v."entityType" = NEW."entityType" AND v."entityId" = NEW."entityId" AND v.action = 'SUBMITTED'
     ORDER BY v.id DESC LIMIT 1;
    IF submitter IS NOT NULL AND submitter = NEW."actorId" THEN
      RAISE EXCEPTION 'Separation of duties: the submitter cannot % their own submission', lower(NEW.action::text)
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "verification_records_separation_of_duties" BEFORE INSERT ON "verification_records"
  FOR EACH ROW EXECUTE FUNCTION verification_separation_of_duties();
ALTER TABLE "verification_records" ADD CONSTRAINT "verification_records_hash_check" CHECK ("snapshotHash" ~ '^[0-9a-f]{64}$');

-- ===== 5.6 Tamper-evident audit chain ========================================

CREATE FUNCTION audit_log_row_hash(prev text, row_id bigint, actor uuid, roles text[], act text, etype text,
                                   eid text, gp uuid, chg jsonb, ip text, ua text, req text, created timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    coalesce(prev, ''), row_id::text, coalesce(actor::text, ''), array_to_string(roles, ','), act, etype,
    coalesce(eid, ''), coalesce(gp::text, ''), coalesce(chg::text, ''), coalesce(ip, ''), coalesce(ua, ''),
    coalesce(req, ''), extract(epoch FROM created)::text), 'UTF8')), 'hex')
$$;

-- New rows: serialise under an advisory lock and take the id inside the lock, so id order is
-- chain order even with concurrent writers.
CREATE FUNCTION audit_logs_chain() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit_logs_chain'));
  NEW.id := nextval(pg_get_serial_sequence('audit_logs', 'id'));
  SELECT a.hash INTO NEW."prevHash" FROM audit_logs a ORDER BY a.id DESC LIMIT 1;
  NEW.hash := audit_log_row_hash(NEW."prevHash", NEW.id, NEW."actorId", NEW."actorRoles", NEW.action, NEW."entityType",
                                 NEW."entityId", NEW."gramPanchayatId", NEW.changes, NEW."ipAddress", NEW."userAgent",
                                 NEW."requestId", NEW."createdAt");
  RETURN NEW;
END $$;

-- Chain existing rows once (append-only trigger briefly disabled inside this transaction).
ALTER TABLE "audit_logs" DISABLE TRIGGER "audit_logs_no_update_delete";
DO $$
DECLARE
  r record;
  prev text := NULL;
BEGIN
  FOR r IN SELECT * FROM audit_logs ORDER BY id LOOP
    UPDATE audit_logs SET "prevHash" = prev,
           hash = audit_log_row_hash(prev, r.id, r."actorId", r."actorRoles", r.action, r."entityType", r."entityId",
                                     r."gramPanchayatId", r.changes, r."ipAddress", r."userAgent", r."requestId", r."createdAt")
     WHERE id = r.id
    RETURNING hash INTO prev;
  END LOOP;
END $$;
ALTER TABLE "audit_logs" ENABLE TRIGGER "audit_logs_no_update_delete";

CREATE TRIGGER "audit_logs_hash_chain" BEFORE INSERT ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_chain();
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_hash_check" CHECK ("hash" ~ '^[0-9a-f]{64}$');

-- Verification: returns the id of the first row whose hash does not match, or NULL if intact.
CREATE FUNCTION audit_logs_verify_chain() RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE
  r record;
  prev text := NULL;
BEGIN
  FOR r IN SELECT * FROM audit_logs ORDER BY id LOOP
    IF r."prevHash" IS DISTINCT FROM prev
       OR r.hash <> audit_log_row_hash(prev, r.id, r."actorId", r."actorRoles", r.action, r."entityType", r."entityId",
                                       r."gramPanchayatId", r.changes, r."ipAddress", r."userAgent", r."requestId", r."createdAt") THEN
      RETURN r.id;
    END IF;
    prev := r.hash;
  END LOOP;
  RETURN NULL;
END $$;

-- ===== 5.7 Roles =============================================================

-- Every role is granted explicitly by an administrator (recorded in grantedById); only the
-- bootstrap SUPER_ADMIN has no grantor. Rows from before v0.2 are left as they are.
CREATE FUNCTION role_assignments_require_grantor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role::text <> 'SUPER_ADMIN' AND NEW."grantedById" IS NULL THEN
    RAISE EXCEPTION 'Role % must be granted by an administrator (grantedById)', NEW.role USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."grantedById" = NEW."userId" THEN
    RAISE EXCEPTION 'Users cannot grant roles to themselves' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "role_assignments_grantor" BEFORE INSERT ON "role_assignments"
  FOR EACH ROW EXECUTE FUNCTION role_assignments_require_grantor();
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_panchayat_admin_scope_check"
  CHECK ("role"::text NOT IN ('PANCHAYAT_ADMIN', 'SARPANCH', 'UP_SARPANCH', 'TALATI', 'WARD_MEMBER', 'OPERATOR') OR "scopeLevel" = 'PANCHAYAT');

-- ===== 5.8 Locality types and locality tree ==================================

ALTER TABLE "locality_types" ADD CONSTRAINT "locality_types_code_check" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,31}$');

CREATE FUNCTION localities_tree_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
  p record;
  gp_state uuid;
  cur uuid;
  depth int := 1;
BEGIN
  SELECT * INTO t FROM locality_types WHERE id = NEW."typeId";
  SELECT "stateId" INTO gp_state FROM gram_panchayats WHERE id = NEW."gramPanchayatId";
  IF t."stateId" IS NOT NULL AND t."stateId" <> gp_state THEN
    RAISE EXCEPTION 'Locality type % belongs to another state', t.code USING ERRCODE = 'check_violation';
  END IF;
  IF NOT t."isActive" AND (TG_OP = 'INSERT' OR NEW."typeId" <> OLD."typeId") THEN
    RAISE EXCEPTION 'Locality type % is inactive', t.code USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."parentId" IS NOT NULL THEN
    SELECT l."villageId", lt."allowsChildren", lt.code INTO p
      FROM localities l JOIN locality_types lt ON lt.id = l."typeId" WHERE l.id = NEW."parentId";
    IF p."villageId" <> NEW."villageId" THEN
      RAISE EXCEPTION 'Parent locality is in another village' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT p."allowsChildren" THEN
      RAISE EXCEPTION 'Localities of type % cannot contain sub-localities', p.code USING ERRCODE = 'check_violation';
    END IF;
    cur := NEW."parentId";
    WHILE cur IS NOT NULL LOOP
      IF cur = NEW.id THEN
        RAISE EXCEPTION 'Locality hierarchy cannot contain a cycle' USING ERRCODE = 'check_violation';
      END IF;
      depth := depth + 1;
      IF depth > 4 THEN
        RAISE EXCEPTION 'Locality hierarchy is limited to 4 levels' USING ERRCODE = 'check_violation';
      END IF;
      SELECT "parentId" INTO cur FROM localities WHERE id = cur;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "localities_tree" BEFORE INSERT OR UPDATE OF "parentId", "typeId", "villageId" ON "localities"
  FOR EACH ROW EXECUTE FUNCTION localities_tree_check();

-- A type that forbids children cannot be applied to a locality that already has some.
CREATE FUNCTION locality_types_children_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."allowsChildren" AND NOT NEW."allowsChildren" AND EXISTS (
       SELECT 1 FROM localities c JOIN localities p ON p.id = c."parentId" WHERE p."typeId" = NEW.id) THEN
    RAISE EXCEPTION 'Localities of type % already have sub-localities', NEW.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "locality_types_children" BEFORE UPDATE OF "allowsChildren" ON "locality_types"
  FOR EACH ROW EXECUTE FUNCTION locality_types_children_guard();

-- ===== 5.9 Departments: legacy preservation and reclassification history ======

ALTER TABLE "departments" ADD CONSTRAINT "departments_merge_check"
  CHECK ((("reviewStatus" = 'MERGED') = ("mergedIntoId" IS NOT NULL)) AND "mergedIntoId" IS DISTINCT FROM "id");

CREATE FUNCTION departments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."legacyName" IS NOT NULL THEN
      RAISE EXCEPTION 'Legacy department % cannot be deleted; merge or reclassify it', OLD.code USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."legacyName" IS DISTINCT FROM OLD."legacyName" THEN
    RAISE EXCEPTION 'departments.legacyName preserves the original record and cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."mergedIntoId" IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM departments WHERE id = NEW."mergedIntoId" AND "reviewStatus" = 'MERGED') THEN
      RAISE EXCEPTION 'Cannot merge into a department that is itself merged' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM departments WHERE "mergedIntoId" = NEW.id) THEN
      RAISE EXCEPTION 'Other departments are merged into %; re-point them first', NEW.code USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "departments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "departments"
  FOR EACH ROW EXECUTE FUNCTION departments_guard();

-- History: the application sets SET LOCAL app.actor_id = '<user uuid>' and
-- SET LOCAL app.change_reason = '<text>' in the transaction; without them the change is refused.
CREATE FUNCTION departments_record_reclassification() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  why text := NULLIF(btrim(current_setting('app.change_reason', true)), '');
  act "DepartmentChangeAction";
BEGIN
  IF (NEW.level, NEW."stateId", NEW."districtId", NEW."talukaId", NEW."reviewStatus", NEW."mergedIntoId")
     IS NOT DISTINCT FROM (OLD.level, OLD."stateId", OLD."districtId", OLD."talukaId", OLD."reviewStatus", OLD."mergedIntoId") THEN
    RETURN NEW;
  END IF;
  IF actor IS NULL OR why IS NULL THEN
    RAISE EXCEPTION 'Reclassifying a department needs app.actor_id and app.change_reason' USING ERRCODE = 'check_violation';
  END IF;
  act := CASE
    WHEN NEW."reviewStatus" = 'MERGED' THEN 'MERGED'
    WHEN NEW."reviewStatus" = 'PENDING_REVIEW' AND OLD."reviewStatus" <> 'PENDING_REVIEW' THEN 'REOPENED'
    WHEN NEW."reviewStatus" = 'CONFIRMED' AND OLD."reviewStatus" <> 'CONFIRMED'
         AND (NEW.level, NEW."stateId", NEW."districtId", NEW."talukaId") IS NOT DISTINCT FROM
             (OLD.level, OLD."stateId", OLD."districtId", OLD."talukaId") THEN 'CONFIRMED'
    ELSE 'RECLASSIFIED' END;
  INSERT INTO department_reclassifications ("departmentId", action, before, after, "mergedIntoId", reason, "actorId")
  VALUES (NEW.id, act,
          jsonb_build_object('level', OLD.level, 'stateId', OLD."stateId", 'districtId', OLD."districtId", 'talukaId', OLD."talukaId",
                             'reviewStatus', OLD."reviewStatus", 'mergedIntoId', OLD."mergedIntoId", 'name', OLD.name),
          jsonb_build_object('level', NEW.level, 'stateId', NEW."stateId", 'districtId', NEW."districtId", 'talukaId', NEW."talukaId",
                             'reviewStatus', NEW."reviewStatus", 'mergedIntoId', NEW."mergedIntoId", 'name', NEW.name),
          NEW."mergedIntoId", why, actor);
  RETURN NEW;
END $$;
CREATE TRIGGER "departments_reclassification_history" AFTER UPDATE ON "departments"
  FOR EACH ROW EXECUTE FUNCTION departments_record_reclassification();
ALTER TABLE "department_reclassifications" ADD CONSTRAINT "department_reclassifications_reason_check" CHECK (btrim("reason") <> '');

-- ===== 5.10 File security scanning ==========================================

ALTER TABLE "files" ADD CONSTRAINT "files_quarantine_private_check"
  CHECK ("scanStatus" <> 'QUARANTINED' OR "visibility" = 'PRIVATE');

CREATE FUNCTION files_scan_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."scanStatus" IS DISTINCT FROM OLD."scanStatus" AND NEW."scanStatus" <> 'PENDING_SCAN' THEN
    NEW."scannedAt" := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "files_scan_stamp" BEFORE UPDATE OF "scanStatus" ON "files"
  FOR EACH ROW EXECUTE FUNCTION files_scan_stamp();

CREATE FUNCTION files_scan_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."scanStatus" IS NOT DISTINCT FROM OLD."scanStatus" THEN
    RETURN NULL;
  END IF;
  INSERT INTO file_scan_events ("fileId", "fromStatus", "toStatus", engine, detail, "actorId")
  VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD."scanStatus" END, NEW."scanStatus",
          left(NULLIF(current_setting('app.scan_engine', true), ''), 64),
          left(NULLIF(current_setting('app.scan_detail', true), ''), 500),
          NULLIF(current_setting('app.actor_id', true), '')::uuid);
  RETURN NULL;
END $$;
CREATE TRIGGER "files_scan_history" AFTER INSERT OR UPDATE OF "scanStatus" ON "files"
  FOR EACH ROW EXECUTE FUNCTION files_scan_history();

-- Public content can only be published with files that passed scanning (TG_ARGV: file columns).
-- Checked when the row is inserted, changes status, or changes a file; untouched legacy rows
-- keep working and are covered by the "serve only CLEAN files" rule in the file service.
CREATE FUNCTION require_clean_files_when_published() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  old_rec jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  col text;
  fid uuid;
  st "FileScanStatus";
  changed boolean := TG_OP = 'INSERT' OR (old_rec ->> 'contentStatus') IS DISTINCT FROM (rec ->> 'contentStatus');
BEGIN
  IF rec ->> 'contentStatus' <> 'PUBLISHED' THEN RETURN NEW; END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    changed := changed OR (old_rec ->> col) IS DISTINCT FROM (rec ->> col);
  END LOOP;
  IF NOT changed THEN RETURN NEW; END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    fid := (rec ->> col)::uuid;
    CONTINUE WHEN fid IS NULL;
    SELECT "scanStatus" INTO st FROM files WHERE id = fid AND "deletedAt" IS NULL;
    IF st IS DISTINCT FROM 'CLEAN' THEN
      RAISE EXCEPTION '%: file % is % and cannot be published', TG_TABLE_NAME, fid, coalesce(st::text, 'deleted')
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER "media_assets_clean_files" BEFORE INSERT OR UPDATE ON "media_assets"
  FOR EACH ROW EXECUTE FUNCTION require_clean_files_when_published('fileId', 'optimizedFileId', 'thumbnailFileId');
CREATE TRIGGER "project_photos_clean_files" BEFORE INSERT OR UPDATE ON "project_photos"
  FOR EACH ROW EXECUTE FUNCTION require_clean_files_when_published('fileId');

-- ===== 5.11 Media =============================================================

-- Scope: platform (NATIONAL), one state, or one Panchayat.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['media_categories', 'media_tags', 'media_assets', 'albums', 'events', 'banners'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (
      ("scopeLevel" = ''NATIONAL''  AND "stateId" IS NULL     AND "gramPanchayatId" IS NULL) OR
      ("scopeLevel" = ''STATE''     AND "stateId" IS NOT NULL AND "gramPanchayatId" IS NULL) OR
      ("scopeLevel" = ''PANCHAYAT'' AND "stateId" IS NULL     AND "gramPanchayatId" IS NOT NULL))', t, t || '_scope_check');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['media_categories', 'media_tags'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("scopeKey" = "scopeLevel"::text || '':'' || COALESCE(COALESCE("stateId", "gramPanchayatId")::text, ''ALL''))',
                   t, t || '_scope_key_check');
  END LOOP;
  -- Scheduling: expiry after publication (announcements from v0.1 included).
  FOREACH t IN ARRAY ARRAY['media_assets', 'albums', 'events', 'banners', 'announcements'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("expiresAt" IS NULL OR "publishAt" IS NULL OR "expiresAt" > "publishAt")',
                   t, t || '_schedule_check');
  END LOOP;
END $$;

ALTER TABLE "media_categories" ADD CONSTRAINT "media_categories_code_check" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,63}$');
ALTER TABLE "media_tags" ADD CONSTRAINT "media_tags_slug_check" CHECK ("slug" ~ '^[a-z0-9઀-૿][a-z0-9઀-૿-]{0,63}$');

ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_source_check" CHECK (
  ("source" = 'UPLOAD' AND "fileId" IS NOT NULL AND "externalUrl" IS NULL AND "videoProvider" IS NULL AND "externalVideoId" IS NULL) OR
  ("source" = 'EXTERNAL' AND "kind" = 'VIDEO' AND "fileId" IS NULL AND "externalUrl" ~ '^https://[^\s]+$' AND "videoProvider" IS NOT NULL));
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_dimensions_check" CHECK (
  ("width" IS NULL OR "width" > 0) AND ("height" IS NULL OR "height" > 0) AND
  ("durationSeconds" IS NULL OR ("durationSeconds" > 0 AND "kind" = 'VIDEO')));

ALTER TABLE "events" ADD CONSTRAINT "events_period_check" CHECK ("endsAt" IS NULL OR "endsAt" >= "startsAt");
ALTER TABLE "events" ADD CONSTRAINT "events_place_scope_check" CHECK (
  "scopeLevel" = 'PANCHAYAT' OR ("villageId" IS NULL AND "wardId" IS NULL AND "localityId" IS NULL AND "meetingId" IS NULL));

ALTER TABLE "banners" ADD CONSTRAINT "banners_link_check" CHECK (
  num_nonnulls("linkUrl", "announcementId", "projectId", "schemeId", "eventId", "albumId", "documentId") <= 1 AND
  ("linkUrl" IS NULL OR "linkUrl" ~ '^https://[^\s]+$'));
ALTER TABLE "banner_images" ADD CONSTRAINT "banner_images_language_check" CHECK ("languageTag" ~ '^[a-z]{2,3}$' AND "languageTag" <> 'mul');
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_language_check" CHECK ("languageTag" ~ '^[a-z]{2,3}$');

-- Language tags: a registered language, or "und" / "mul". TG_ARGV: column.
CREATE FUNCTION enforce_registered_language_tag() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tag text := to_jsonb(NEW) ->> TG_ARGV[0];
BEGIN
  IF tag NOT IN ('und', 'mul') AND NOT EXISTS (SELECT 1 FROM languages WHERE code = tag) THEN
    RAISE EXCEPTION 'Unregistered language "%" in %.%', tag, TG_TABLE_NAME, TG_ARGV[0] USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "media_assets_language_tag" BEFORE INSERT OR UPDATE OF "languageTag" ON "media_assets"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_language_tag('languageTag');
CREATE TRIGGER "banner_images_language_tag" BEFORE INSERT OR UPDATE OF "languageTag" ON "banner_images"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_language_tag('languageTag');

-- Published media is never silently replaced: the original, its source and kind are frozen,
-- and a published asset can only be withdrawn (status / deletedAt), not hard-deleted.
CREATE FUNCTION media_assets_freeze_published() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."publishedAt" IS NULL AND OLD."contentStatus" <> 'PUBLISHED' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Published media asset % cannot be deleted; archive it instead', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."fileId", NEW."externalUrl", NEW.source, NEW.kind, NEW."gramPanchayatId", NEW."stateId")
     IS DISTINCT FROM (OLD."fileId", OLD."externalUrl", OLD.source, OLD.kind, OLD."gramPanchayatId", OLD."stateId") THEN
    RAISE EXCEPTION 'The media of a published asset cannot be replaced; upload a new asset' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "media_assets_freeze_published" BEFORE UPDATE OR DELETE ON "media_assets"
  FOR EACH ROW EXECUTE FUNCTION media_assets_freeze_published();

-- Uploaded files must belong to the asset's Panchayat (or be unowned platform/state files).
CREATE FUNCTION media_assets_file_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM files f
              WHERE f.id IN (NEW."fileId", NEW."optimizedFileId", NEW."thumbnailFileId")
                AND f."gramPanchayatId" IS NOT NULL AND f."gramPanchayatId" IS DISTINCT FROM NEW."gramPanchayatId") THEN
    RAISE EXCEPTION 'Media asset uses a file of another Panchayat' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "media_assets_file_owner" BEFORE INSERT OR UPDATE OF "fileId", "optimizedFileId", "thumbnailFileId", "gramPanchayatId" ON "media_assets"
  FOR EACH ROW EXECUTE FUNCTION media_assets_file_owner();

-- Scope covering: a referenced row (asset, category, tag, event, album) must belong to the
-- container's Panchayat, its state, or the platform.
CREATE FUNCTION media_scope_covers(ref_level "ScopeLevel", ref_state uuid, ref_gp uuid,
                                   c_level "ScopeLevel", c_state uuid, c_gp uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE ref_level
    WHEN 'NATIONAL' THEN true
    WHEN 'STATE' THEN ref_state = COALESCE(c_state, (SELECT g."stateId" FROM gram_panchayats g WHERE g.id = c_gp))
    WHEN 'PANCHAYAT' THEN c_level = 'PANCHAYAT' AND ref_gp = c_gp
    ELSE false END
$$;

-- TG_ARGV[0]: container: 'self' or '<table>.<fk column>' (the row the scope comes from).
-- TG_ARGV[1..]: '<column>:<table>' or '<column>:<table>:IMAGE' (asset must be an image).
CREATE FUNCTION media_check_refs() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  container jsonb;
  spec text;
  parts text[];
  ref jsonb;
  i int;
BEGIN
  IF TG_ARGV[0] = 'self' THEN
    container := rec;
  ELSE
    parts := string_to_array(TG_ARGV[0], '.');
    EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE t.id = $1', parts[1]) INTO container USING (rec ->> parts[2])::uuid;
  END IF;
  FOR i IN 1 .. TG_NARGS - 1 LOOP
    parts := string_to_array(TG_ARGV[i], ':');
    CONTINUE WHEN rec ->> parts[1] IS NULL;
    EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE t.id = $1', parts[2]) INTO ref USING (rec ->> parts[1])::uuid;
    CONTINUE WHEN ref IS NULL; -- the foreign key reports a missing row
    IF NOT media_scope_covers((ref ->> 'scopeLevel')::"ScopeLevel", (ref ->> 'stateId')::uuid, (ref ->> 'gramPanchayatId')::uuid,
                              (container ->> 'scopeLevel')::"ScopeLevel", (container ->> 'stateId')::uuid, (container ->> 'gramPanchayatId')::uuid) THEN
      RAISE EXCEPTION '%.%: % belongs to another scope (Panchayat or state)', TG_TABLE_NAME, parts[1], parts[2]
        USING ERRCODE = 'check_violation';
    END IF;
    IF parts[3] = 'IMAGE' AND ref ->> 'kind' <> 'IMAGE' THEN
      RAISE EXCEPTION '%.% must be an image', TG_TABLE_NAME, parts[1] USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER "media_assets_refs" BEFORE INSERT OR UPDATE ON "media_assets"
  FOR EACH ROW EXECUTE FUNCTION media_check_refs('self', 'categoryId:media_categories');
CREATE TRIGGER "media_asset_tags_refs" BEFORE INSERT OR UPDATE ON "media_asset_tags"
  FOR EACH ROW EXECUTE FUNCTION media_check_refs('media_assets.assetId', 'tagId:media_tags');
CREATE TRIGGER "albums_refs" BEFORE INSERT OR UPDATE ON "albums"
  FOR EACH ROW EXECUTE FUNCTION media_check_refs('self', 'categoryId:media_categories', 'coverAssetId:media_assets:IMAGE', 'eventId:events');
CREATE TRIGGER "album_items_refs" BEFORE INSERT OR UPDATE ON "album_items"
  FOR EACH ROW EXECUTE FUNCTION media_check_refs('albums.albumId', 'assetId:media_assets');
CREATE TRIGGER "events_refs" BEFORE INSERT OR UPDATE ON "events"
  FOR EACH ROW EXECUTE FUNCTION media_check_refs('self', 'categoryId:media_categories', 'coverAssetId:media_assets:IMAGE');
CREATE TRIGGER "banners_refs" BEFORE INSERT OR UPDATE ON "banners"
  FOR EACH ROW EXECUTE FUNCTION media_check_refs('self', 'categoryId:media_categories', 'eventId:events', 'albumId:albums');
CREATE TRIGGER "banner_images_refs" BEFORE INSERT OR UPDATE ON "banner_images"
  FOR EACH ROW EXECUTE FUNCTION media_check_refs('banners.bannerId', 'assetId:media_assets:IMAGE');
