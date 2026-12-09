-- CreateEnum
CREATE TYPE "ExpenseCategoryLegacy" AS ENUM ('CIVIL_WORKS', 'WATER_SUPPLY', 'SANITATION', 'STREET_LIGHTING', 'EDUCATION', 'HEALTH', 'SOCIAL_WELFARE', 'MAINTENANCE', 'SALARIES_AND_HONORARIUM', 'ADMINISTRATION', 'OTHER');

-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('UNPUBLISHED', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "FundAccountKind" AS ENUM ('BANK', 'PFMS', 'TREASURY', 'CASH', 'LEGACY');

-- CreateEnum
CREATE TYPE "FundAccountStatus" AS ENUM ('ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "OpeningBalanceKind" AS ENUM ('INITIAL', 'CARRY_FORWARD');

-- CreateEnum
CREATE TYPE "LedgerDirection" AS ENUM ('INCOME', 'EXPENSE', 'TRANSFER_IN', 'TRANSFER_OUT');

-- CreateEnum
CREATE TYPE "LedgerSourceKind" AS ENUM ('GRANT_RELEASE', 'OWN_REVENUE', 'EXPENSE', 'FUND_TRANSFER');

-- AlterEnum
ALTER TYPE "ContentStatus" ADD VALUE 'POSTED';

-- AlterEnum
ALTER TYPE "FinancialEntryType" ADD VALUE 'ADJUSTMENT';

-- AlterEnum
ALTER TYPE "VerificationAction" ADD VALUE 'POSTED';

-- DropIndex
DROP INDEX "fund_allocations_gramPanchayatId_financialYear_contentStatu_idx";

-- DropIndex
DROP INDEX "fund_releases_gramPanchayatId_releasedOn_idx";

-- DropIndex
DROP INDEX "revenue_receipts_gramPanchayatId_financialYear_contentStatu_idx";

-- DropIndex
DROP INDEX "expenses_gramPanchayatId_financialYear_contentStatus_idx";

-- AlterTable
ALTER TABLE "fund_allocations" DROP COLUMN "contentStatus",
ADD COLUMN     "postedAt" TIMESTAMPTZ(3),
ADD COLUMN     "postedById" UUID,
ADD COLUMN     "postingStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'UNPUBLISHED',
ADD COLUMN     "schemeId" UUID;

-- AlterTable
ALTER TABLE "fund_releases" DROP COLUMN "contentStatus",
ADD COLUMN     "fundAccountId" UUID NOT NULL,
ADD COLUMN     "postedAt" TIMESTAMPTZ(3),
ADD COLUMN     "postedById" UUID,
ADD COLUMN     "postingStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'UNPUBLISHED',
ADD COLUMN     "receivedOnEstimated" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "revenue_receipts" DROP COLUMN "contentStatus",
ADD COLUMN     "documentFileId" UUID,
ADD COLUMN     "fundAccountId" UUID NOT NULL,
ADD COLUMN     "postedAt" TIMESTAMPTZ(3),
ADD COLUMN     "postedById" UUID,
ADD COLUMN     "postingStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'UNPUBLISHED',
ADD COLUMN     "receivedOn" DATE NOT NULL,
ADD COLUMN     "receivedOnEstimated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "schemeId" UUID;

-- AlterTable
ALTER TABLE "expenses" DROP COLUMN "category",
DROP COLUMN "contentStatus",
ADD COLUMN     "categoryId" UUID NOT NULL,
ADD COLUMN     "fundAccountId" UUID NOT NULL,
ADD COLUMN     "invoiceDate" DATE,
ADD COLUMN     "invoiceNumber" VARCHAR(64),
ADD COLUMN     "legacyCategory" "ExpenseCategoryLegacy",
ADD COLUMN     "postedAt" TIMESTAMPTZ(3),
ADD COLUMN     "postedById" UUID,
ADD COLUMN     "postingStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'UNPUBLISHED',
ADD COLUMN     "schemeId" UUID;

-- DropEnum
DROP TYPE "ExpenseCategory";

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" UUID NOT NULL,
    "code" VARCHAR(48) NOT NULL,
    "stateId" UUID,
    "name" JSONB NOT NULL,
    "description" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "deactivatedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_accounts" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" JSONB NOT NULL,
    "kind" "FundAccountKind" NOT NULL,
    "bankName" VARCHAR(120),
    "accountNumberLast4" CHAR(4),
    "fundSourceId" UUID,
    "schemeId" UUID,
    "firstFinancialYear" VARCHAR(7) NOT NULL,
    "status" "FundAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "openedOn" DATE,
    "closedOn" DATE,
    "closeReason" VARCHAR(500),
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fund_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_account_opening_balances" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "fundAccountId" UUID NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "kind" "OpeningBalanceKind" NOT NULL,
    "version" SMALLINT NOT NULL DEFAULT 1,
    "supersedesId" UUID,
    "closingId" UUID,
    "amount" DECIMAL(15,2) NOT NULL,
    "reason" VARCHAR(1000),
    "evidenceFileId" UUID,
    "postingStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "postedAt" TIMESTAMPTZ(3),
    "postedById" UUID,
    "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'UNPUBLISHED',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fund_account_opening_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_year_closings" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "version" SMALLINT NOT NULL DEFAULT 1,
    "supersedesId" UUID,
    "reason" VARCHAR(1000),
    "openingTotal" DECIMAL(15,2) NOT NULL,
    "incomeTotal" DECIMAL(15,2) NOT NULL,
    "expenseTotal" DECIMAL(15,2) NOT NULL,
    "closingTotal" DECIMAL(15,2) NOT NULL,
    "postingStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "postedAt" TIMESTAMPTZ(3),
    "postedById" UUID,
    "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'UNPUBLISHED',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "financial_year_closings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_transfers" (
    "id" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "fromFundAccountId" UUID NOT NULL,
    "toFundAccountId" UUID NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "transferredOn" DATE NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "transactionReference" VARCHAR(120),
    "description" JSONB,
    "documentFileId" UUID,
    "entryType" "FinancialEntryType" NOT NULL DEFAULT 'ORIGINAL',
    "reversalOfId" UUID,
    "correctionReason" VARCHAR(1000),
    "postingStatus" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "postedAt" TIMESTAMPTZ(3),
    "postedById" UUID,
    "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'UNPUBLISHED',
    "publishedAt" TIMESTAMPTZ(3),
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "fund_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_assignment_fund_accounts" (
    "roleAssignmentId" UUID NOT NULL,
    "fundAccountId" UUID NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_assignment_fund_accounts_pkey" PRIMARY KEY ("roleAssignmentId","fundAccountId")
);

-- CreateTable
CREATE TABLE "finance_daily_totals" (
    "id" BIGSERIAL NOT NULL,
    "gramPanchayatId" UUID NOT NULL,
    "entryDate" DATE NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "direction" "LedgerDirection" NOT NULL,
    "sourceKind" "LedgerSourceKind" NOT NULL,
    "fundAccountId" UUID NOT NULL,
    "fundSourceId" UUID,
    "schemeId" UUID,
    "categoryId" UUID,
    "projectId" UUID,
    "dimensionKey" CHAR(32) NOT NULL,
    "postedAmount" DECIMAL(17,2) NOT NULL DEFAULT 0,
    "postedEntryCount" INTEGER NOT NULL DEFAULT 0,
    "postedReversalCount" INTEGER NOT NULL DEFAULT 0,
    "publishedAmount" DECIMAL(17,2) NOT NULL DEFAULT 0,
    "publishedEntryCount" INTEGER NOT NULL DEFAULT 0,
    "publishedReversalCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_daily_totals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expense_categories_stateId_isActive_sortOrder_idx" ON "expense_categories"("stateId", "isActive", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_platform_key" ON "expense_categories"("code") WHERE ("stateId" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_state_key" ON "expense_categories"("code", "stateId") WHERE ("stateId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "fund_accounts_fundSourceId_idx" ON "fund_accounts"("fundSourceId");

-- CreateIndex
CREATE INDEX "fund_accounts_schemeId_idx" ON "fund_accounts"("schemeId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_accounts_gramPanchayatId_code_key" ON "fund_accounts"("gramPanchayatId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "fund_accounts_id_gramPanchayatId_key" ON "fund_accounts"("id", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "fund_account_opening_balances_gramPanchayatId_financialYear_idx" ON "fund_account_opening_balances"("gramPanchayatId", "financialYear");

-- CreateIndex
CREATE UNIQUE INDEX "fund_account_opening_balances_fundAccountId_financialYear_v_key" ON "fund_account_opening_balances"("fundAccountId", "financialYear", "version");

-- CreateIndex
CREATE UNIQUE INDEX "fund_account_opening_balances_id_gramPanchayatId_key" ON "fund_account_opening_balances"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_account_opening_balances_supersedesId_gramPanchayatId_key" ON "fund_account_opening_balances"("supersedesId", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_account_opening_balances_closingId_fundAccountId_key" ON "fund_account_opening_balances"("closingId", "fundAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "financial_year_closings_gramPanchayatId_financialYear_versi_key" ON "financial_year_closings"("gramPanchayatId", "financialYear", "version");

-- CreateIndex
CREATE UNIQUE INDEX "financial_year_closings_id_gramPanchayatId_key" ON "financial_year_closings"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "financial_year_closings_supersedesId_gramPanchayatId_key" ON "financial_year_closings"("supersedesId", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "fund_transfers_gramPanchayatId_postingStatus_transferredOn_idx" ON "fund_transfers"("gramPanchayatId", "postingStatus", "transferredOn");

-- CreateIndex
CREATE INDEX "fund_transfers_fromFundAccountId_postingStatus_idx" ON "fund_transfers"("fromFundAccountId", "postingStatus");

-- CreateIndex
CREATE INDEX "fund_transfers_toFundAccountId_postingStatus_idx" ON "fund_transfers"("toFundAccountId", "postingStatus");

-- CreateIndex
CREATE UNIQUE INDEX "fund_transfers_id_gramPanchayatId_key" ON "fund_transfers"("id", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_transfers_reversalOfId_gramPanchayatId_key" ON "fund_transfers"("reversalOfId", "gramPanchayatId");

-- CreateIndex
CREATE INDEX "role_assignment_fund_accounts_fundAccountId_idx" ON "role_assignment_fund_accounts"("fundAccountId");

-- CreateIndex
CREATE INDEX "finance_daily_totals_gramPanchayatId_financialYear_idx" ON "finance_daily_totals"("gramPanchayatId", "financialYear");

-- CreateIndex
CREATE INDEX "finance_daily_totals_entryDate_gramPanchayatId_idx" ON "finance_daily_totals"("entryDate", "gramPanchayatId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_daily_totals_gramPanchayatId_entryDate_dimensionKey_key" ON "finance_daily_totals"("gramPanchayatId", "entryDate", "dimensionKey");

-- CreateIndex
CREATE INDEX "fund_allocations_gramPanchayatId_financialYear_postingStatu_idx" ON "fund_allocations"("gramPanchayatId", "financialYear", "postingStatus");

-- CreateIndex
CREATE INDEX "fund_allocations_schemeId_idx" ON "fund_allocations"("schemeId");

-- CreateIndex
CREATE INDEX "fund_releases_gramPanchayatId_postingStatus_receivedOn_idx" ON "fund_releases"("gramPanchayatId", "postingStatus", "receivedOn");

-- CreateIndex
CREATE INDEX "fund_releases_fundAccountId_postingStatus_idx" ON "fund_releases"("fundAccountId", "postingStatus");

-- CreateIndex
CREATE INDEX "revenue_receipts_gramPanchayatId_postingStatus_receivedOn_idx" ON "revenue_receipts"("gramPanchayatId", "postingStatus", "receivedOn");

-- CreateIndex
CREATE INDEX "revenue_receipts_fundAccountId_postingStatus_idx" ON "revenue_receipts"("fundAccountId", "postingStatus");

-- CreateIndex
CREATE INDEX "revenue_receipts_schemeId_idx" ON "revenue_receipts"("schemeId");

-- CreateIndex
CREATE INDEX "expenses_gramPanchayatId_postingStatus_paymentDate_idx" ON "expenses"("gramPanchayatId", "postingStatus", "paymentDate");

-- CreateIndex
CREATE INDEX "expenses_fundAccountId_postingStatus_idx" ON "expenses"("fundAccountId", "postingStatus");

-- CreateIndex
CREATE INDEX "expenses_schemeId_idx" ON "expenses"("schemeId");

-- CreateIndex
CREATE INDEX "expenses_categoryId_idx" ON "expenses"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "role_assignments_id_gramPanchayatId_key" ON "role_assignments"("id", "gramPanchayatId");

-- AddForeignKey
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_releases" ADD CONSTRAINT "fund_releases_fundAccountId_gramPanchayatId_fkey" FOREIGN KEY ("fundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_releases" ADD CONSTRAINT "fund_releases_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_fundAccountId_gramPanchayatId_fkey" FOREIGN KEY ("fundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_documentFileId_fkey" FOREIGN KEY ("documentFileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expense_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_fundAccountId_gramPanchayatId_fkey" FOREIGN KEY ("fundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_stateId_fkey" FOREIGN KEY ("stateId") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_fundSourceId_fkey" FOREIGN KEY ("fundSourceId") REFERENCES "fund_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "fund_account_opening_balances_fundAccountId_gramPanchayatI_fkey" FOREIGN KEY ("fundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "fund_account_opening_balances_supersedesId_gramPanchayatId_fkey" FOREIGN KEY ("supersedesId", "gramPanchayatId") REFERENCES "fund_account_opening_balances"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "fund_account_opening_balances_closingId_gramPanchayatId_fkey" FOREIGN KEY ("closingId", "gramPanchayatId") REFERENCES "financial_year_closings"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "fund_account_opening_balances_evidenceFileId_fkey" FOREIGN KEY ("evidenceFileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "fund_account_opening_balances_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "fund_account_opening_balances_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_year_closings" ADD CONSTRAINT "financial_year_closings_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_year_closings" ADD CONSTRAINT "financial_year_closings_supersedesId_gramPanchayatId_fkey" FOREIGN KEY ("supersedesId", "gramPanchayatId") REFERENCES "financial_year_closings"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_year_closings" ADD CONSTRAINT "financial_year_closings_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_year_closings" ADD CONSTRAINT "financial_year_closings_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_fromFundAccountId_gramPanchayatId_fkey" FOREIGN KEY ("fromFundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_toFundAccountId_gramPanchayatId_fkey" FOREIGN KEY ("toFundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_documentFileId_fkey" FOREIGN KEY ("documentFileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_reversalOfId_gramPanchayatId_fkey" FOREIGN KEY ("reversalOfId", "gramPanchayatId") REFERENCES "fund_transfers"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignment_fund_accounts" ADD CONSTRAINT "role_assignment_fund_accounts_roleAssignmentId_gramPanchay_fkey" FOREIGN KEY ("roleAssignmentId", "gramPanchayatId") REFERENCES "role_assignments"("id", "gramPanchayatId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignment_fund_accounts" ADD CONSTRAINT "role_assignment_fund_accounts_fundAccountId_gramPanchayatI_fkey" FOREIGN KEY ("fundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignment_fund_accounts" ADD CONSTRAINT "role_assignment_fund_accounts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_daily_totals" ADD CONSTRAINT "finance_daily_totals_gramPanchayatId_fkey" FOREIGN KEY ("gramPanchayatId") REFERENCES "gram_panchayats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_daily_totals" ADD CONSTRAINT "finance_daily_totals_fundAccountId_gramPanchayatId_fkey" FOREIGN KEY ("fundAccountId", "gramPanchayatId") REFERENCES "fund_accounts"("id", "gramPanchayatId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_daily_totals" ADD CONSTRAINT "finance_daily_totals_fundSourceId_fkey" FOREIGN KEY ("fundSourceId") REFERENCES "fund_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_daily_totals" ADD CONSTRAINT "finance_daily_totals_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_daily_totals" ADD CONSTRAINT "finance_daily_totals_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expense_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_daily_totals" ADD CONSTRAINT "finance_daily_totals_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

