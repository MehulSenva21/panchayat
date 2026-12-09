-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Language" AS ENUM ('EN', 'GU');

-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ScopeLevel" AS ENUM ('NATIONAL', 'STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED');

-- CreateEnum
CREATE TYPE "SchemeLevel" AS ENUM ('CENTRAL', 'STATE', 'DISTRICT', 'PANCHAYAT');

-- CreateEnum
CREATE TYPE "SchemeSector" AS ENUM ('AGRICULTURE', 'EDUCATION', 'EMPLOYMENT', 'HEALTH', 'HOUSING', 'INFRASTRUCTURE', 'RURAL_DEVELOPMENT', 'SANITATION', 'SOCIAL_WELFARE', 'WATER', 'WOMEN_AND_CHILD', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentCategory" AS ENUM ('GOVERNMENT_RESOLUTION', 'CIRCULAR', 'NOTIFICATION', 'FORM', 'BUDGET', 'AUDIT_REPORT', 'MEETING_MINUTES', 'CITIZEN_CHARTER', 'RTI_DISCLOSURE', 'TENDER', 'REPORT', 'OTHER');

-- CreateEnum
CREATE TYPE "AnnouncementCategory" AS ENUM ('GENERAL', 'MEETING', 'SCHEME', 'TAX', 'HEALTH', 'WATER_AND_ELECTRICITY', 'EVENT', 'EMERGENCY', 'OTHER');

-- CreateEnum
CREATE TYPE "AnnouncementPriority" AS ENUM ('NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "FileVisibility" AS ENUM ('PUBLIC', 'PRIVATE');

-- CreateEnum
CREATE TYPE "FundSourceType" AS ENUM ('CENTRAL_FINANCE_COMMISSION', 'STATE_FINANCE_COMMISSION', 'CENTRAL_SCHEME', 'STATE_SCHEME', 'OWN_SOURCE_REVENUE', 'DONATION', 'OTHER');

-- CreateEnum
CREATE TYPE "BudgetLineType" AS ENUM ('RECEIPT', 'EXPENDITURE');

-- CreateEnum
CREATE TYPE "ExpenseCategory" AS ENUM ('CIVIL_WORKS', 'WATER_SUPPLY', 'SANITATION', 'STREET_LIGHTING', 'EDUCATION', 'HEALTH', 'SOCIAL_WELFARE', 'MAINTENANCE', 'SALARIES_AND_HONORARIUM', 'ADMINISTRATION', 'OTHER');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('PFMS', 'BANK_TRANSFER', 'CHEQUE', 'CASH', 'OTHER');

-- CreateEnum
CREATE TYPE "MeetingType" AS ENUM ('ORDINARY', 'SPECIAL', 'WARD_SABHA', 'MAHILA_SABHA');

-- CreateEnum
CREATE TYPE "MeetingStatus" AS ENUM ('SCHEDULED', 'HELD', 'POSTPONED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ResolutionStatus" AS ENUM ('PROPOSED', 'PASSED', 'REJECTED', 'DEFERRED');

-- CreateEnum
CREATE TYPE "GrievanceStatus" AS ENUM ('SUBMITTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'REJECTED', 'REOPENED');

-- CreateEnum
CREATE TYPE "GrievancePriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "EscalationLevel" AS ENUM ('PANCHAYAT', 'TALUKA', 'DISTRICT', 'STATE');

-- CreateEnum
CREATE TYPE "GrievanceEventType" AS ENUM ('CREATED', 'ACKNOWLEDGED', 'STATUS_CHANGED', 'ASSIGNED', 'COMMENT', 'ESCALATED', 'REOPENED', 'RATED');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DELETED');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('SUPER_ADMIN', 'STATE_ADMIN', 'DISTRICT_ADMIN', 'TALUKA_ADMIN', 'SARPANCH', 'UP_SARPANCH', 'TALATI', 'WARD_MEMBER', 'OPERATOR');

-- CreateEnum
CREATE TYPE "DevicePlatform" AS ENUM ('ANDROID', 'IOS', 'WEB');

-- CreateEnum
CREATE TYPE "ConsentPurpose" AS ENUM ('TERMS_OF_SERVICE', 'PRIVACY_POLICY', 'PUSH_NOTIFICATIONS');

-- CreateEnum
CREATE TYPE "FunctionaryKind" AS ENUM ('ELECTED', 'STAFF');

-- CreateEnum
CREATE TYPE "Designation" AS ENUM ('SARPANCH', 'UP_SARPANCH', 'WARD_MEMBER', 'TALATI_CUM_MANTRI', 'VCE', 'CLERK', 'OTHER');

-- CreateEnum
CREATE TYPE "ReservationCategory" AS ENUM ('GENERAL', 'WOMEN', 'SC', 'SC_WOMEN', 'ST', 'ST_WOMEN', 'OBC', 'OBC_WOMEN');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('GRIEVANCE_UPDATE', 'ANNOUNCEMENT', 'MEETING', 'PROJECT_UPDATE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('PROPOSED', 'SANCTIONED', 'IN_PROGRESS', 'COMPLETED', 'ON_HOLD', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ProjectCategory" AS ENUM ('ROADS', 'WATER_SUPPLY', 'SANITATION', 'DRAINAGE', 'STREET_LIGHTING', 'BUILDINGS', 'EDUCATION', 'HEALTH', 'AGRICULTURE', 'ENVIRONMENT', 'HOUSING', 'COMMUNITY_ASSETS', 'OTHER');

-- CreateEnum
CREATE TYPE "PhotoStage" AS ENUM ('BEFORE', 'IN_PROGRESS', 'AFTER');

-- CreateTable
CREATE TABLE "schemes" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "level" "SchemeLevel" NOT NULL,
    "sector" "SchemeSector" NOT NULL,
    "stateId" UUID,
    "gramPanchayatId" UUID,
    "name" JSONB NOT NULL,
    "summary" JSONB,
    "description" JSONB,
    "eligibility" JSONB,
    "benefits" JSONB,
    "howToApply" JSONB,
    "requiredDocuments" JSONB,
    "department" VARCHAR(200),
    "officialUrl" VARCHAR(500),
    "startDate" DATE,
    "endDate" DATE,
    "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "schemes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "category" "DocumentCategory" NOT NULL,
    "gramPanchayatId" UUID,
    "stateId" UUID,
    "schemeId" UUID,
    "title" JSONB NOT NULL,
    "description" JSONB,
    "fileId" UUID NOT NULL,
    "referenceNumber" VARCHAR(120),
    "issuedOn" DATE,
    "language" "Language",
    "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "districtId" UUID,
    "talukaId" UUID,
    "gramPanchayatId" UUID,
    "category" "AnnouncementCategory" NOT NULL,
    "priority" "AnnouncementPriority" NOT NULL DEFAULT 'NORMAL',
    "title" JSONB NOT NULL,
    "body" JSONB NOT NULL,
    "attachmentFileId" UUID,
    "meetingId" UUID,
    "publishAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "sendPush" BOOLEAN NOT NULL DEFAULT false,
    "pushSentAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "files" (
    "id" UUID NOT NULL,
    "storageKey" VARCHAR(512) NOT NULL,
    "originalName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(127) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "visibility" "FileVisibility" NOT NULL DEFAULT 'PRIVATE',
    "gramPanchayatId" UUID,
    "uploadedById" UUID,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_sources" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "type" "FundSourceType" NOT NULL,
    "name" JSONB NOT NULL,
    "stateId" UUID,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fund_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budgets" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "totalEstimatedReceipts" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "totalEstimatedExpenditure" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "approvedOn" DATE,
    "resolutionId" UUID,
    "notes" JSONB,
    "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budget_lines" (
    "id" UUID NOT NULL,
    "budgetId" UUID NOT NULL,
    "type" "BudgetLineType" NOT NULL,
    "headCode" VARCHAR(32),
    "head" JSONB NOT NULL,
    "fundSourceId" UUID,
    "estimatedAmount" DECIMAL(15,2) NOT NULL,
    "revisedAmount" DECIMAL(15,2),
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "budget_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_allocations" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "fundSourceId" UUID NOT NULL,
    "sanctionedAmount" DECIMAL(15,2) NOT NULL,
    "releasedAmount" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "orderNumber" VARCHAR(120),
    "orderDate" DATE,
    "releasedOn" DATE,
    "purpose" JSONB,
    "documentFileId" UUID,
    "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "fund_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "category" "ExpenseCategory" NOT NULL,
    "fundSourceId" UUID,
    "projectId" UUID,
    "budgetLineId" UUID,
    "description" JSONB NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "paymentDate" DATE NOT NULL,
    "paymentMode" "PaymentMode" NOT NULL DEFAULT 'PFMS',
    "voucherNumber" VARCHAR(64),
    "payeeName" VARCHAR(200),
    "billFileId" UUID,
    "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "states" (
    "id" UUID NOT NULL,
    "lgdCode" INTEGER,
    "code" VARCHAR(8) NOT NULL,
    "nameEn" VARCHAR(150) NOT NULL,
    "nameLocal" VARCHAR(150),
    "defaultLanguage" "Language" NOT NULL DEFAULT 'EN',
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "districts" (
    "id" UUID NOT NULL,
    "lgdCode" INTEGER,
    "stateId" UUID NOT NULL,
    "nameEn" VARCHAR(150) NOT NULL,
    "nameLocal" VARCHAR(150),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "districts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "talukas" (
    "id" UUID NOT NULL,
    "lgdCode" INTEGER,
    "districtId" UUID NOT NULL,
    "stateId" UUID NOT NULL,
    "nameEn" VARCHAR(150) NOT NULL,
    "nameLocal" VARCHAR(150),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "talukas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gram_panchayats" (
    "id" UUID NOT NULL,
    "lgdCode" INTEGER,
    "talukaId" UUID NOT NULL,
    "districtId" UUID NOT NULL,
    "stateId" UUID NOT NULL,
    "nameEn" VARCHAR(150) NOT NULL,
    "nameLocal" VARCHAR(150),
    "slug" VARCHAR(180) NOT NULL,
    "isGroupPanchayat" BOOLEAN NOT NULL DEFAULT false,
    "isSamras" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "about" JSONB,
    "address" JSONB,
    "pincode" VARCHAR(6),
    "officePhone" VARCHAR(20),
    "officeEmail" VARCHAR(254),
    "officeHours" JSONB,
    "establishedYear" SMALLINT,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "areaSqKm" DECIMAL(10,2),
    "coverPhotoId" UUID,
    "censusYear" SMALLINT,
    "totalPopulation" INTEGER,
    "malePopulation" INTEGER,
    "femalePopulation" INTEGER,
    "scPopulation" INTEGER,
    "stPopulation" INTEGER,
    "households" INTEGER,
    "lastElectionDate" DATE,
    "termEndsOn" DATE,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gram_panchayats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "villages" (
    "id" UUID NOT NULL,
    "lgdCode" INTEGER,
    "gramPanchayatId" UUID NOT NULL,
    "nameEn" VARCHAR(150) NOT NULL,
    "nameLocal" VARCHAR(150),
    "population" INTEGER,
    "households" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "villages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wards" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "villageId" UUID,
    "number" SMALLINT NOT NULL,
    "name" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "wards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gram_sabha_meetings" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "type" "MeetingType" NOT NULL DEFAULT 'ORDINARY',
    "title" JSONB NOT NULL,
    "agenda" JSONB,
    "venue" JSONB,
    "scheduledAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "MeetingStatus" NOT NULL DEFAULT 'SCHEDULED',
    "heldAt" TIMESTAMPTZ(3),
    "totalAttendance" INTEGER,
    "maleAttendance" INTEGER,
    "femaleAttendance" INTEGER,
    "scAttendance" INTEGER,
    "stAttendance" INTEGER,
    "quorumMet" BOOLEAN,
    "minutes" JSONB,
    "minutesFileId" UUID,
    "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "gram_sabha_meetings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resolutions" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "meetingId" UUID,
    "resolutionNumber" VARCHAR(64) NOT NULL,
    "title" JSONB NOT NULL,
    "text" JSONB NOT NULL,
    "status" "ResolutionStatus" NOT NULL DEFAULT 'PROPOSED',
    "passedOn" DATE,
    "votesFor" INTEGER,
    "votesAgainst" INTEGER,
    "abstentions" INTEGER,
    "fileId" UUID,
    "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "resolutions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievance_categories" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" JSONB NOT NULL,
    "description" JSONB,
    "slaDays" SMALLINT NOT NULL DEFAULT 7,
    "stateId" UUID,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "grievance_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievances" (
    "id" UUID NOT NULL,
    "ticketNumber" VARCHAR(32) NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "villageId" UUID,
    "wardId" UUID,
    "citizenId" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "subject" VARCHAR(200) NOT NULL,
    "description" TEXT NOT NULL,
    "language" "Language" NOT NULL DEFAULT 'GU',
    "status" "GrievanceStatus" NOT NULL DEFAULT 'SUBMITTED',
    "priority" "GrievancePriority" NOT NULL DEFAULT 'NORMAL',
    "escalationLevel" "EscalationLevel" NOT NULL DEFAULT 'PANCHAYAT',
    "assignedToId" UUID,
    "slaDueAt" TIMESTAMPTZ(3) NOT NULL,
    "acknowledgedAt" TIMESTAMPTZ(3),
    "resolvedAt" TIMESTAMPTZ(3),
    "closedAt" TIMESTAMPTZ(3),
    "resolutionNote" TEXT,
    "citizenRating" SMALLINT,
    "citizenFeedback" VARCHAR(1000),
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "locationText" VARCHAR(300),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "grievances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievance_attachments" (
    "id" UUID NOT NULL,
    "grievanceId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "uploadedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grievance_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grievance_events" (
    "id" UUID NOT NULL,
    "grievanceId" UUID NOT NULL,
    "actorId" UUID,
    "type" "GrievanceEventType" NOT NULL,
    "fromStatus" "GrievanceStatus",
    "toStatus" "GrievanceStatus",
    "note" TEXT,
    "isInternal" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grievance_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "phone" VARCHAR(16) NOT NULL,
    "phoneVerifiedAt" TIMESTAMPTZ(3),
    "fullName" VARCHAR(150),
    "email" VARCHAR(254),
    "gender" "Gender",
    "preferredLanguage" "Language" NOT NULL DEFAULT 'GU',
    "homePanchayatId" UUID,
    "homeVillageId" UUID,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastLoginAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_assignments" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "scopeLevel" "ScopeLevel" NOT NULL,
    "stateId" UUID,
    "districtId" UUID,
    "talukaId" UUID,
    "gramPanchayatId" UUID,
    "grantedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "role_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "familyId" UUID NOT NULL,
    "refreshTokenHash" VARCHAR(64) NOT NULL,
    "deviceId" VARCHAR(128),
    "platform" "DevicePlatform",
    "userAgent" VARCHAR(512),
    "ipAddress" VARCHAR(64),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "lastUsedAt" TIMESTAMPTZ(3),
    "rotatedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "revokedReason" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_tokens" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "token" VARCHAR(512) NOT NULL,
    "platform" "DevicePlatform" NOT NULL,
    "appVersion" VARCHAR(32),
    "language" "Language" NOT NULL DEFAULT 'GU',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consents" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "purpose" "ConsentPurpose" NOT NULL,
    "version" VARCHAR(32) NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "ipAddress" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "panchayat_functionaries" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "kind" "FunctionaryKind" NOT NULL,
    "designation" "Designation" NOT NULL,
    "nameEn" VARCHAR(150) NOT NULL,
    "nameLocal" VARCHAR(150),
    "wardId" UUID,
    "gender" "Gender",
    "reservationCategory" "ReservationCategory",
    "phone" VARCHAR(16),
    "isPhonePublic" BOOLEAN NOT NULL DEFAULT false,
    "email" VARCHAR(254),
    "photoId" UUID,
    "termStart" DATE,
    "termEnd" DATE,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "userId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "panchayat_functionaries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" JSONB NOT NULL,
    "body" JSONB NOT NULL,
    "data" JSONB,
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "actorId" UUID,
    "actorRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "action" VARCHAR(64) NOT NULL,
    "entityType" VARCHAR(64) NOT NULL,
    "entityId" VARCHAR(64),
    "gramPanchayatId" UUID,
    "changes" JSONB,
    "ipAddress" VARCHAR(64),
    "userAgent" VARCHAR(512),
    "requestId" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "villageId" UUID,
    "wardId" UUID,
    "workCode" VARCHAR(64),
    "title" JSONB NOT NULL,
    "description" JSONB,
    "category" "ProjectCategory" NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'PROPOSED',
    "financialYear" VARCHAR(7) NOT NULL,
    "fundSourceId" UUID,
    "schemeId" UUID,
    "resolutionId" UUID,
    "estimatedCost" DECIMAL(15,2) NOT NULL,
    "sanctionedAmount" DECIMAL(15,2),
    "sanctionOrderNumber" VARCHAR(120),
    "sanctionDate" DATE,
    "implementingAgency" VARCHAR(200),
    "contractorName" VARCHAR(200),
    "startDate" DATE,
    "expectedCompletionDate" DATE,
    "actualCompletionDate" DATE,
    "physicalProgress" SMALLINT NOT NULL DEFAULT 0,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "locationText" JSONB,
    "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_progress_updates" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "physicalProgress" SMALLINT NOT NULL,
    "status" "ProjectStatus",
    "note" JSONB,
    "reportedById" UUID,
    "reportedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_progress_updates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_photos" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "stage" "PhotoStage" NOT NULL,
    "fileId" UUID NOT NULL,
    "caption" JSONB,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "takenAt" TIMESTAMPTZ(3),
    "uploadedById" UUID,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_photos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "schemes_code_key" ON "schemes"("code");

-- CreateIndex
CREATE INDEX "schemes_status_level_sector_idx" ON "schemes"("status", "level", "sector");

-- CreateIndex
CREATE INDEX "schemes_stateId_idx" ON "schemes"("stateId");

-- CreateIndex
CREATE INDEX "schemes_gramPanchayatId_idx" ON "schemes"("gramPanchayatId");

-- CreateIndex
CREATE INDEX "documents_gramPanchayatId_status_category_idx" ON "documents"("gramPanchayatId", "status", "category");

-- CreateIndex
CREATE INDEX "documents_stateId_status_idx" ON "documents"("stateId", "status");

-- CreateIndex
CREATE INDEX "announcements_gramPanchayatId_status_publishedAt_idx" ON "announcements"("gramPanchayatId", "status", "publishedAt");

-- CreateIndex
CREATE INDEX "announcements_talukaId_status_idx" ON "announcements"("talukaId", "status");

-- CreateIndex
CREATE INDEX "announcements_districtId_status_idx" ON "announcements"("districtId", "status");

-- CreateIndex
CREATE INDEX "announcements_stateId_status_idx" ON "announcements"("stateId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "files_storageKey_key" ON "files"("storageKey");

-- CreateIndex
CREATE INDEX "files_gramPanchayatId_idx" ON "files"("gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_sources_code_key" ON "fund_sources"("code");

-- CreateIndex
CREATE UNIQUE INDEX "budgets_gramPanchayatId_financialYear_key" ON "budgets"("gramPanchayatId", "financialYear");

-- CreateIndex
CREATE INDEX "budget_lines_budgetId_type_idx" ON "budget_lines"("budgetId", "type");

-- CreateIndex
CREATE INDEX "fund_allocations_gramPanchayatId_financialYear_status_idx" ON "fund_allocations"("gramPanchayatId", "financialYear", "status");

-- CreateIndex
CREATE INDEX "expenses_gramPanchayatId_financialYear_status_idx" ON "expenses"("gramPanchayatId", "financialYear", "status");

-- CreateIndex
CREATE INDEX "expenses_projectId_idx" ON "expenses"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "states_lgdCode_key" ON "states"("lgdCode");

-- CreateIndex
CREATE UNIQUE INDEX "states_code_key" ON "states"("code");

-- CreateIndex
CREATE UNIQUE INDEX "districts_lgdCode_key" ON "districts"("lgdCode");

-- CreateIndex
CREATE UNIQUE INDEX "districts_stateId_nameEn_key" ON "districts"("stateId", "nameEn");

-- CreateIndex
CREATE UNIQUE INDEX "talukas_lgdCode_key" ON "talukas"("lgdCode");

-- CreateIndex
CREATE INDEX "talukas_stateId_idx" ON "talukas"("stateId");

-- CreateIndex
CREATE UNIQUE INDEX "talukas_districtId_nameEn_key" ON "talukas"("districtId", "nameEn");

-- CreateIndex
CREATE UNIQUE INDEX "gram_panchayats_lgdCode_key" ON "gram_panchayats"("lgdCode");

-- CreateIndex
CREATE UNIQUE INDEX "gram_panchayats_slug_key" ON "gram_panchayats"("slug");

-- CreateIndex
CREATE INDEX "gram_panchayats_talukaId_idx" ON "gram_panchayats"("talukaId");

-- CreateIndex
CREATE INDEX "gram_panchayats_districtId_idx" ON "gram_panchayats"("districtId");

-- CreateIndex
CREATE INDEX "gram_panchayats_stateId_isActive_idx" ON "gram_panchayats"("stateId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "villages_lgdCode_key" ON "villages"("lgdCode");

-- CreateIndex
CREATE UNIQUE INDEX "villages_gramPanchayatId_nameEn_key" ON "villages"("gramPanchayatId", "nameEn");

-- CreateIndex
CREATE UNIQUE INDEX "wards_gramPanchayatId_number_key" ON "wards"("gramPanchayatId", "number");

-- CreateIndex
CREATE INDEX "gram_sabha_meetings_gramPanchayatId_scheduledAt_idx" ON "gram_sabha_meetings"("gramPanchayatId", "scheduledAt");

-- CreateIndex
CREATE INDEX "gram_sabha_meetings_gramPanchayatId_publicationStatus_idx" ON "gram_sabha_meetings"("gramPanchayatId", "publicationStatus");

-- CreateIndex
CREATE INDEX "resolutions_meetingId_idx" ON "resolutions"("meetingId");

-- CreateIndex
CREATE UNIQUE INDEX "resolutions_gramPanchayatId_resolutionNumber_key" ON "resolutions"("gramPanchayatId", "resolutionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "grievance_categories_code_key" ON "grievance_categories"("code");

-- CreateIndex
CREATE UNIQUE INDEX "grievances_ticketNumber_key" ON "grievances"("ticketNumber");

-- CreateIndex
CREATE INDEX "grievances_gramPanchayatId_status_createdAt_idx" ON "grievances"("gramPanchayatId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "grievances_citizenId_createdAt_idx" ON "grievances"("citizenId", "createdAt");

-- CreateIndex
CREATE INDEX "grievances_status_slaDueAt_idx" ON "grievances"("status", "slaDueAt");

-- CreateIndex
CREATE INDEX "grievances_assignedToId_status_idx" ON "grievances"("assignedToId", "status");

-- CreateIndex
CREATE INDEX "grievance_attachments_grievanceId_idx" ON "grievance_attachments"("grievanceId");

-- CreateIndex
CREATE INDEX "grievance_events_grievanceId_createdAt_idx" ON "grievance_events"("grievanceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE INDEX "users_homePanchayatId_idx" ON "users"("homePanchayatId");

-- CreateIndex
CREATE INDEX "role_assignments_userId_revokedAt_idx" ON "role_assignments"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "role_assignments_gramPanchayatId_idx" ON "role_assignments"("gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_refreshTokenHash_key" ON "sessions"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_revokedAt_idx" ON "sessions"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "sessions_familyId_idx" ON "sessions"("familyId");

-- CreateIndex
CREATE UNIQUE INDEX "device_tokens_token_key" ON "device_tokens"("token");

-- CreateIndex
CREATE INDEX "device_tokens_userId_idx" ON "device_tokens"("userId");

-- CreateIndex
CREATE INDEX "consents_userId_purpose_createdAt_idx" ON "consents"("userId", "purpose", "createdAt");

-- CreateIndex
CREATE INDEX "panchayat_functionaries_gramPanchayatId_isActive_idx" ON "panchayat_functionaries"("gramPanchayatId", "isActive");

-- CreateIndex
CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "notifications_userId_readAt_idx" ON "notifications"("userId", "readAt");

-- CreateIndex
CREATE INDEX "audit_logs_entityType_entityId_idx" ON "audit_logs"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "audit_logs_actorId_createdAt_idx" ON "audit_logs"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_gramPanchayatId_createdAt_idx" ON "audit_logs"("gramPanchayatId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_createdAt_idx" ON "audit_logs"("createdAt");

-- CreateIndex
CREATE INDEX "projects_gramPanchayatId_publicationStatus_status_idx" ON "projects"("gramPanchayatId", "publicationStatus", "status");

-- CreateIndex
CREATE INDEX "projects_gramPanchayatId_financialYear_idx" ON "projects"("gramPanchayatId", "financialYear");

-- CreateIndex
CREATE UNIQUE INDEX "projects_gramPanchayatId_workCode_key" ON "projects"("gramPanchayatId", "workCode");

-- CreateIndex
CREATE INDEX "project_progress_updates_projectId_reportedAt_idx" ON "project_progress_updates"("projectId", "reportedAt");

-- CreateIndex
CREATE INDEX "project_photos_projectId_stage_idx" ON "project_photos"("projectId", "stage");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_budgetId_fkey" FOREIGN KEY ("budgetId") REFERENCES "budgets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_fundSourceId_fkey" FOREIGN KEY ("fundSourceId") REFERENCES "fund_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_fundSourceId_fkey" FOREIGN KEY ("fundSourceId") REFERENCES "fund_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_fundSourceId_fkey" FOREIGN KEY ("fundSourceId") REFERENCES "fund_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "districts" ADD CONSTRAINT "districts_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "talukas" ADD CONSTRAINT "talukas_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "districts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "talukas" ADD CONSTRAINT "talukas_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_panchayats" ADD CONSTRAINT "gram_panchayats_talukaId_fkey" FOREIGN KEY ("talukaId") REFERENCES "talukas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_panchayats" ADD CONSTRAINT "gram_panchayats_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "districts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gram_panchayats" ADD CONSTRAINT "gram_panchayats_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "villages" ADD CONSTRAINT "villages_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_villageId_fkey" FOREIGN KEY ("villageId") REFERENCES "villages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resolutions" ADD CONSTRAINT "resolutions_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "gram_sabha_meetings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_citizenId_fkey" FOREIGN KEY ("citizenId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "grievance_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_attachments" ADD CONSTRAINT "grievance_attachments_grievanceId_fkey" FOREIGN KEY ("grievanceId") REFERENCES "grievances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grievance_events" ADD CONSTRAINT "grievance_events_grievanceId_fkey" FOREIGN KEY ("grievanceId") REFERENCES "grievances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "panchayat_functionaries" ADD CONSTRAINT "panchayat_functionaries_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "panchayat_functionaries" ADD CONSTRAINT "panchayat_functionaries_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_fundSourceId_fkey" FOREIGN KEY ("fundSourceId") REFERENCES "fund_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_progress_updates" ADD CONSTRAINT "project_progress_updates_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_photos" ADD CONSTRAINT "project_photos_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- Hand-written constraints (not expressible in the Prisma schema).
-- See docs/DATABASE.md "Constraints added in raw SQL migrations".
-- ============================================================================

-- Role assignment: exactly the id that matches scopeLevel is set.
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_scope_check" CHECK (
  ("scopeLevel" = 'NATIONAL'  AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NULL     AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'STATE'     AND "stateId" IS NOT NULL AND "districtId" IS NULL     AND "talukaId" IS NULL     AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'DISTRICT'  AND "stateId" IS NULL     AND "districtId" IS NOT NULL AND "talukaId" IS NULL     AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'TALUKA'    AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NOT NULL AND "gramPanchayatId" IS NULL) OR
  ("scopeLevel" = 'PANCHAYAT' AND "stateId" IS NULL     AND "districtId" IS NULL     AND "talukaId" IS NULL     AND "gramPanchayatId" IS NOT NULL)
);

-- Announcement: the id matching scopeLevel must be set.
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_scope_check" CHECK (
  ("scopeLevel" = 'NATIONAL') OR
  ("scopeLevel" = 'STATE'     AND "stateId" IS NOT NULL) OR
  ("scopeLevel" = 'DISTRICT'  AND "districtId" IS NOT NULL) OR
  ("scopeLevel" = 'TALUKA'    AND "talukaId" IS NOT NULL) OR
  ("scopeLevel" = 'PANCHAYAT' AND "gramPanchayatId" IS NOT NULL)
);

-- Ranges.
ALTER TABLE "grievances" ADD CONSTRAINT "grievances_rating_check" CHECK ("citizenRating" IS NULL OR "citizenRating" BETWEEN 1 AND 5);
ALTER TABLE "grievance_categories" ADD CONSTRAINT "grievance_categories_sla_check" CHECK ("slaDays" > 0);
ALTER TABLE "projects" ADD CONSTRAINT "projects_progress_check" CHECK ("physicalProgress" BETWEEN 0 AND 100);
ALTER TABLE "project_progress_updates" ADD CONSTRAINT "project_progress_updates_progress_check" CHECK ("physicalProgress" BETWEEN 0 AND 100);

-- Money is never negative.
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_amount_check" CHECK ("estimatedAmount" >= 0 AND ("revisedAmount" IS NULL OR "revisedAmount" >= 0));
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_amount_check" CHECK ("sanctionedAmount" >= 0 AND "releasedAmount" >= 0);
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_amount_check" CHECK ("amount" > 0);
ALTER TABLE "projects" ADD CONSTRAINT "projects_amount_check" CHECK ("estimatedCost" >= 0 AND ("sanctionedAmount" IS NULL OR "sanctionedAmount" >= 0));

-- Indian financial year "YYYY-YY" with consecutive years, e.g. 2026-27.
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_fy_check" CHECK ("financialYear" ~ '^\d{4}-\d{2}$' AND right("financialYear", 2)::int = (left("financialYear", 4)::int + 1) % 100);
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_fy_check" CHECK ("financialYear" ~ '^\d{4}-\d{2}$' AND right("financialYear", 2)::int = (left("financialYear", 4)::int + 1) % 100);
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_fy_check" CHECK ("financialYear" ~ '^\d{4}-\d{2}$' AND right("financialYear", 2)::int = (left("financialYear", 4)::int + 1) % 100);
ALTER TABLE "projects" ADD CONSTRAINT "projects_fy_check" CHECK ("financialYear" ~ '^\d{4}-\d{2}$' AND right("financialYear", 2)::int = (left("financialYear", 4)::int + 1) % 100);

-- Audit log is append-only: block UPDATE, DELETE and TRUNCATE.
CREATE OR REPLACE FUNCTION audit_logs_block_modification() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% not allowed)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_no_update_delete
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_modification();

CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_block_modification();
