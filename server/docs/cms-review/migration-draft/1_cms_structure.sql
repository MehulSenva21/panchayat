-- DRAFT for review: NOT applied, NOT in prisma/migrations. Target: 20261220000000_cms_structure/migration.sql
-- =============================================================================
-- v0.5 public website CMS, part 1 of 2: structure and data backfill.
--
-- Purely additive: new enums, columns, tables, indexes and foreign keys (identical to the Prisma diff in
-- prisma-generated-ddl.sql), followed by the backfill that part 2's CHECKs need:
--   * slugs for existing Panchayat notices, events, albums and works (the row id: unique and valid);
--   * announcement_attachments rows for the existing announcements.attachmentFileId values.
-- Rules (CHECKs, triggers, permissions, workflow defaults, audit) are in part 2. The two parts are
-- separate migrations so a failure in the rules leaves the structure reviewable; neither uses
-- ALTER TYPE ... ADD VALUE, so they could also be merged into one.
-- =============================================================================

-- CreateEnum
CREATE TYPE "BannerImageVariant" AS ENUM ('DESKTOP', 'MOBILE');

-- CreateEnum
CREATE TYPE "SiteDocumentKind" AS ENUM ('SETTINGS', 'NAVIGATION', 'HOMEPAGE', 'FOOTER', 'IMPORTANT_LINKS', 'SEO_DEFAULTS');

-- CreateEnum
CREATE TYPE "WebPageSection" AS ENUM ('ABOUT', 'SERVICES', 'INFORMATION', 'CONTACT');

-- DropIndex
DROP INDEX "banner_images_bannerId_languageTag_key";

-- AlterTable
ALTER TABLE "announcements" ADD COLUMN     "bodyRich" JSONB,
ADD COLUMN     "coverAssetId" UUID,
ADD COLUMN     "isPinned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "seo" JSONB,
ADD COLUMN     "slug" VARCHAR(120);

-- AlterTable
ALTER TABLE "albums" ADD COLUMN     "seo" JSONB,
ADD COLUMN     "slug" VARCHAR(120);

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "descriptionRich" JSONB,
ADD COLUMN     "isFeatured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "registrationUrl" VARCHAR(1000),
ADD COLUMN     "seo" JSONB,
ADD COLUMN     "slug" VARCHAR(120);

-- AlterTable
ALTER TABLE "banners" ADD COLUMN     "overlayOpacity" SMALLINT NOT NULL DEFAULT 40,
ADD COLUMN     "webPageId" UUID;

-- AlterTable
ALTER TABLE "banner_images" ADD COLUMN     "focalX" SMALLINT NOT NULL DEFAULT 50,
ADD COLUMN     "focalY" SMALLINT NOT NULL DEFAULT 50,
ADD COLUMN     "variant" "BannerImageVariant" NOT NULL DEFAULT 'DESKTOP';

-- AlterTable
ALTER TABLE "panchayat_functionaries" ADD COLUMN     "bio" JSONB,
ADD COLUMN     "isEmailPublic" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "descriptionRich" JSONB,
ADD COLUMN     "isContractorPublic" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isExpenditurePublic" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "seo" JSONB,
ADD COLUMN     "slug" VARCHAR(120);

-- CreateTable
CREATE TABLE "announcement_attachments" (
    "id" UUID NOT NULL,
    "announcementId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "title" JSONB,
    "languageTag" VARCHAR(12) NOT NULL DEFAULT 'und',
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "announcement_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_documents" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "kind" "SiteDocumentKind" NOT NULL,
    "version" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "basedOnId" UUID,
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "site_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "web_pages" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "section" "WebPageSection" NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "title" JSONB NOT NULL,
    "summary" JSONB,
    "body" JSONB NOT NULL DEFAULT '{}',
    "coverAssetId" UUID,
    "seo" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "contentStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "web_pages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "announcement_attachments_fileId_idx" ON "announcement_attachments"("fileId");

-- CreateIndex
CREATE INDEX "announcement_attachments_announcementId_displayOrder_idx" ON "announcement_attachments"("announcementId", "displayOrder");

-- CreateIndex
CREATE UNIQUE INDEX "announcement_attachments_announcementId_fileId_key" ON "announcement_attachments"("announcementId", "fileId");

-- CreateIndex
CREATE UNIQUE INDEX "site_documents_gramPanchayatId_kind_version_key" ON "site_documents"("gramPanchayatId", "kind", "version");

-- CreateIndex
CREATE UNIQUE INDEX "site_documents_published_key" ON "site_documents"("gramPanchayatId", "kind") WHERE ("contentStatus" = 'PUBLISHED');

-- CreateIndex
CREATE UNIQUE INDEX "site_documents_open_key" ON "site_documents"("gramPanchayatId", "kind") WHERE ("publishedAt" IS NULL);

-- CreateIndex
CREATE INDEX "web_pages_gramPanchayatId_section_contentStatus_sortOrder_idx" ON "web_pages"("gramPanchayatId", "section", "contentStatus", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "web_pages_slug_key" ON "web_pages"("gramPanchayatId", "slug") WHERE ("deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "announcements_slug_key" ON "announcements"("gramPanchayatId", "slug") WHERE ("slug" IS NOT NULL AND "deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "albums_slug_key" ON "albums"("gramPanchayatId", "slug") WHERE ("slug" IS NOT NULL AND "deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "events_slug_key" ON "events"("gramPanchayatId", "slug") WHERE ("slug" IS NOT NULL AND "deletedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "banner_images_bannerId_languageTag_variant_key" ON "banner_images"("bannerId", "languageTag", "variant");

-- CreateIndex
CREATE UNIQUE INDEX "projects_slug_key" ON "projects"("gramPanchayatId", "slug") WHERE ("slug" IS NOT NULL AND "deletedAt" IS NULL);

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_coverAssetId_fkey" FOREIGN KEY ("coverAssetId") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_attachments" ADD CONSTRAINT "announcement_attachments_announcementId_fkey" FOREIGN KEY ("announcementId") REFERENCES "announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_attachments" ADD CONSTRAINT "announcement_attachments_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "banners" ADD CONSTRAINT "banners_webPageId_fkey" FOREIGN KEY ("webPageId") REFERENCES "web_pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_basedOnId_fkey" FOREIGN KEY ("basedOnId") REFERENCES "site_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_documents" ADD CONSTRAINT "site_documents_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_coverAssetId_fkey" FOREIGN KEY ("coverAssetId") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_pages" ADD CONSTRAINT "web_pages_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ===== Backfill ==============================================================

-- Slugs: published Panchayat rows must have one (part 2 CHECK). Existing rows get their id, which is
-- already lower-case hex and dashes, unique, and keeps old /<id> links working. Editors can change it.
UPDATE "announcements" SET "slug" = "id"::text WHERE "slug" IS NULL AND "gramPanchayatId" IS NOT NULL;
UPDATE "events"        SET "slug" = "id"::text WHERE "slug" IS NULL AND "gramPanchayatId" IS NOT NULL;
UPDATE "albums"        SET "slug" = "id"::text WHERE "slug" IS NULL AND "gramPanchayatId" IS NOT NULL;
UPDATE "projects"      SET "slug" = "id"::text WHERE "slug" IS NULL;

-- The single legacy attachment becomes the first row of the new list. The column itself is left
-- unchanged (deprecated; see DESIGN.md §2.1) so nothing is lost.
INSERT INTO "announcement_attachments" ("id", "announcementId", "fileId", "languageTag", "displayOrder", "createdAt")
SELECT gen_random_uuid(), a."id", a."attachmentFileId", 'und', 0, a."createdAt"
  FROM "announcements" a
 WHERE a."attachmentFileId" IS NOT NULL;
