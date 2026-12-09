-- DRAFT for review: NOT applied, NOT in prisma/migrations. Target: 20261215000001_finance_structure/migration.sql
-- v0.4 Stage 7 finance, part 2 of 3: pre-flight checks, structure, data backfill, catalogue.
-- Built from `prisma migrate diff --from-schema prisma/schema --to-schema docs/stage7-review/schema --script`
-- (file prisma-generated-ddl.sql), with every DROP COLUMN replaced by RENAME + backfill so no data is lost.
-- Parts 2 and 3 run after part 1 has committed (enum values POSTED / ADJUSTMENT exist).

-- ===== 0. Helpers ===========================================================================================

-- Indian financial year of a date: 2026-04-01 .. 2027-03-31 -> '2026-27'.
CREATE FUNCTION indian_fy(d date) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN extract(month FROM d) >= 4
              THEN extract(year FROM d)::int::text || '-' || to_char((extract(year FROM d)::int + 1) % 100, 'FM00')
              ELSE (extract(year FROM d)::int - 1)::text || '-' || to_char(extract(year FROM d)::int % 100, 'FM00')
         END
$$;
CREATE FUNCTION indian_fy_start(fy text) RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT make_date(left(fy, 4)::int, 4, 1)
$$;

-- ===== 1. Pre-flight: refuse to migrate data that would break the new rules ===================================
-- Messages start with 'v0.4:' (bad-data fixtures assert on it). Nothing has changed when one of these raises.
DO $$
DECLARE n bigint;
BEGIN
  SELECT (SELECT count(*) FROM fund_allocations WHERE "contentStatus" = 'ARCHIVED')
       + (SELECT count(*) FROM fund_releases    WHERE "contentStatus" = 'ARCHIVED')
       + (SELECT count(*) FROM revenue_receipts WHERE "contentStatus" = 'ARCHIVED')
       + (SELECT count(*) FROM expenses         WHERE "contentStatus" = 'ARCHIVED') INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.4: % financial rows are ARCHIVED; finance has no archived state. Publish or delete them first', n;
  END IF;

  SELECT count(*) INTO n FROM expenses WHERE "financialYear" <> indian_fy("paymentDate");
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.4: % expenses have a financialYear that differs from the FY of their paymentDate', n;
  END IF;

  -- receivedOn of migrated receipts is taken from periodEnd (D2), so periodEnd must fall in the row's FY.
  SELECT count(*) INTO n FROM revenue_receipts WHERE "financialYear" <> indian_fy("periodEnd");
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.4: % revenue receipts have a financialYear that differs from the FY of their periodEnd', n;
  END IF;

  -- A reversal must fall on the same date as its original (so every daily figure nets exactly).
  SELECT (SELECT count(*) FROM expenses r JOIN expenses o ON o.id = r."reversalOfId" WHERE r."paymentDate" <> o."paymentDate")
       + (SELECT count(*) FROM revenue_receipts r JOIN revenue_receipts o ON o.id = r."reversalOfId" WHERE r."periodEnd" <> o."periodEnd")
       + (SELECT count(*) FROM fund_releases r JOIN fund_releases o ON o.id = r."reversalOfId"
           WHERE COALESCE(r."receivedOn", r."releasedOn") <> COALESCE(o."receivedOn", o."releasedOn")) INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.4: % reversal rows are dated differently from the entry they reverse', n;
  END IF;

  -- Published releases may not exceed the allocation they belong to, nor belong to an unpublished allocation.
  SELECT count(*) INTO n FROM (
    SELECT a.id
      FROM fund_allocations a
      JOIN fund_releases r ON r."allocationId" = a.id AND r."contentStatus" = 'PUBLISHED' AND r."deletedAt" IS NULL
     WHERE a."contentStatus" = 'PUBLISHED'
     GROUP BY a.id, a."sanctionedAmount"
    HAVING sum(CASE WHEN r."entryType" = 'REVERSAL' THEN -r.amount ELSE r.amount END) > a."sanctionedAmount") x;
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.4: % allocations have published releases above the sanctioned amount', n;
  END IF;
  SELECT count(*) INTO n FROM fund_releases r JOIN fund_allocations a ON a.id = r."allocationId"
   WHERE r."contentStatus" = 'PUBLISHED' AND a."contentStatus" <> 'PUBLISHED';
  IF n > 0 THEN
    RAISE EXCEPTION 'v0.4: % published releases belong to an allocation that is not published', n;
  END IF;
END $$;

-- ===== 2. Old finance triggers that read "contentStatus" (replaced in part 3) ================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses'] LOOP
    EXECUTE format('DROP TRIGGER %I ON %I', t || '_published_immutable', t);
    EXECUTE format('DROP TRIGGER %I ON %I', t || '_reversal', t);
  END LOOP;
END $$;
-- budgets keep "contentStatus" and their budgets_published_immutable trigger.

-- ===== 3. Types ==========================================================================================
ALTER TYPE "ExpenseCategory" RENAME TO "ExpenseCategoryLegacy";
CREATE TYPE "PublicationStatus" AS ENUM ('UNPUBLISHED', 'PUBLISHED');
CREATE TYPE "FundAccountKind" AS ENUM ('BANK', 'PFMS', 'TREASURY', 'CASH', 'LEGACY');
CREATE TYPE "FundAccountStatus" AS ENUM ('ACTIVE', 'CLOSED');
CREATE TYPE "OpeningBalanceKind" AS ENUM ('INITIAL', 'CARRY_FORWARD');
CREATE TYPE "LedgerDirection" AS ENUM ('INCOME', 'EXPENSE', 'TRANSFER_IN', 'TRANSFER_OUT');
CREATE TYPE "LedgerSourceKind" AS ENUM ('GRANT_RELEASE', 'OWN_REVENUE', 'EXPENSE', 'FUND_TRANSFER');

-- ===== 4. New tables (generated) ============================================================================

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

-- ===== 5. Expense categories: seed the D4 master (platform level) =========================================
INSERT INTO "expense_categories" ("id", "code", "name", "sortOrder", "createdAt", "updatedAt") VALUES
  (gen_random_uuid(), 'ROAD_CONSTRUCTION',       '{"en": "Road construction", "gu": "રસ્તા બાંધકામ"}', 10, now(), now()),
  (gen_random_uuid(), 'DRAINAGE',                '{"en": "Drainage", "gu": "ગટર વ્યવસ્થા"}', 20, now(), now()),
  (gen_random_uuid(), 'WATER_SUPPLY',            '{"en": "Water supply", "gu": "પાણી પુરવઠો"}', 30, now(), now()),
  (gen_random_uuid(), 'SANITATION',              '{"en": "Sanitation", "gu": "સ્વચ્છતા"}', 40, now(), now()),
  (gen_random_uuid(), 'STREET_LIGHTING',         '{"en": "Street lighting", "gu": "સ્ટ્રીટ લાઇટ"}', 50, now(), now()),
  (gen_random_uuid(), 'VILLAGE_DEVELOPMENT',     '{"en": "Village development", "gu": "ગ્રામ વિકાસ"}', 60, now(), now()),
  (gen_random_uuid(), 'ADMINISTRATIVE',          '{"en": "Administrative expenses", "gu": "વહીવટી ખર્ચ"}', 70, now(), now()),
  (gen_random_uuid(), 'EDUCATION',               '{"en": "Education", "gu": "શિક્ષણ"}', 80, now(), now()),
  (gen_random_uuid(), 'HEALTH',                  '{"en": "Health", "gu": "આરોગ્ય"}', 90, now(), now()),
  (gen_random_uuid(), 'SOCIAL_WELFARE',          '{"en": "Social welfare", "gu": "સમાજ કલ્યાણ"}', 100, now(), now()),
  (gen_random_uuid(), 'MAINTENANCE',             '{"en": "Maintenance", "gu": "જાળવણી"}', 110, now(), now()),
  (gen_random_uuid(), 'SALARIES_AND_HONORARIUM', '{"en": "Salaries and honorarium", "gu": "પગાર અને માનદ વેતન"}', 120, now(), now()),
  (gen_random_uuid(), 'OTHER',                   '{"en": "Other", "gu": "અન્ય"}', 1000, now(), now());

-- ===== 6. LEGACY fund account for each Panchayat that already has financial rows (G1) ======================
-- Rows entered before fund accounts existed go to one "Unassigned (before fund accounts)" account per Panchayat,
-- so account-wise totals always add up to the Panchayat total. LEGACY accepts no new entries (part 3).
INSERT INTO "fund_accounts" ("id", "gramPanchayatId", "code", "name", "kind", "firstFinancialYear", "displayOrder",
                             "createdAt", "updatedAt")
SELECT gen_random_uuid(), gp, 'LEGACY',
       '{"en": "Unassigned (before fund accounts)", "gu": "અવર્ગીકૃત (ફંડ ખાતાં પહેલાંની નોંધો)"}',
       'LEGACY', min(fy), 9999, now(), now()
  FROM (SELECT "gramPanchayatId" AS gp, indian_fy(COALESCE("receivedOn", "releasedOn")) AS fy FROM fund_releases
        UNION ALL SELECT "gramPanchayatId", "financialYear" FROM revenue_receipts
        UNION ALL SELECT "gramPanchayatId", "financialYear" FROM expenses) x
 GROUP BY gp;

-- ===== 7. Existing finance tables ============================================================================

-- 7.1 D1: contentStatus -> postingStatus (renamed, not dropped) + publication status.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses'] LOOP
    EXECUTE format('ALTER TABLE %I RENAME COLUMN "contentStatus" TO "postingStatus"', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN "postedAt" TIMESTAMPTZ(3), ADD COLUMN "postedById" UUID, '
                   'ADD COLUMN "publicationStatus" "PublicationStatus" NOT NULL DEFAULT ''UNPUBLISHED''', t);
    -- PUBLISHED -> POSTED + PUBLISHED (postedById stays NULL: actor not recorded in v0.2). Rows published under
    -- v0.1 have no publishedAt; both times then fall back to the row's last update.
    -- DRAFT / SUBMITTED / VERIFIED / APPROVED keep their value and are UNPUBLISHED.
    EXECUTE format('UPDATE %I SET "postingStatus" = ''POSTED'', "publicationStatus" = ''PUBLISHED'', '
                   '"postedAt" = COALESCE("publishedAt", "updatedAt"), "publishedAt" = COALESCE("publishedAt", "updatedAt") '
                   'WHERE "postingStatus" = ''PUBLISHED''', t);
    EXECUTE format('UPDATE %I SET "publishedAt" = NULL WHERE "postingStatus" <> ''POSTED''', t);
  END LOOP;
END $$;

-- 7.2 Allocations: scheme link (D5).
ALTER TABLE "fund_allocations" ADD COLUMN "schemeId" UUID;

-- 7.3 Releases: fund account; receivedOn of posted rows (D2, D9).
ALTER TABLE "fund_releases" ADD COLUMN "fundAccountId" UUID,
                            ADD COLUMN "receivedOnEstimated" BOOLEAN NOT NULL DEFAULT false;
UPDATE "fund_releases" SET "receivedOn" = "releasedOn", "receivedOnEstimated" = true
 WHERE "receivedOn" IS NULL AND "postingStatus" = 'POSTED';

-- 7.4 Own-source receipts: fund account, scheme, document, receivedOn (D2).
ALTER TABLE "revenue_receipts" ADD COLUMN "fundAccountId" UUID,
                               ADD COLUMN "schemeId" UUID,
                               ADD COLUMN "documentFileId" UUID,
                               ADD COLUMN "receivedOn" DATE,
                               ADD COLUMN "receivedOnEstimated" BOOLEAN NOT NULL DEFAULT false;
UPDATE "revenue_receipts" SET "receivedOn" = "periodEnd", "receivedOnEstimated" = true;
ALTER TABLE "revenue_receipts" ALTER COLUMN "receivedOn" SET NOT NULL;

-- 7.5 Expenses: category master (D4), fund account, scheme (D5), invoice date / number (D9).
ALTER TABLE "expenses" RENAME COLUMN "category" TO "legacyCategory";
ALTER TABLE "expenses" ALTER COLUMN "legacyCategory" DROP NOT NULL,
                       ADD COLUMN "categoryId" UUID,
                       ADD COLUMN "fundAccountId" UUID,
                       ADD COLUMN "schemeId" UUID,
                       ADD COLUMN "invoiceDate" DATE,
                       ADD COLUMN "invoiceNumber" VARCHAR(64);
UPDATE "expenses" e SET "categoryId" = c.id
  FROM "expense_categories" c
 WHERE c."stateId" IS NULL
   AND c.code = CASE e."legacyCategory"::text
                  WHEN 'CIVIL_WORKS'    THEN 'VILLAGE_DEVELOPMENT'
                  WHEN 'ADMINISTRATION' THEN 'ADMINISTRATIVE'
                  ELSE e."legacyCategory"::text
                END;
-- Migrated expenses get NO scheme: v0.2 allocations had none either, so tagging only the spending side would make
-- those schemes' available funds negative and block every new expense on them (D5). New and re-posted rows take the
-- project's scheme automatically (part 3, expenses_rules).
ALTER TABLE "expenses" ALTER COLUMN "categoryId" SET NOT NULL;

-- 7.6 Every existing money row goes to its Panchayat's LEGACY account.
UPDATE "fund_releases" t SET "fundAccountId" = a.id FROM "fund_accounts" a
 WHERE a."gramPanchayatId" = t."gramPanchayatId" AND a.kind = 'LEGACY';
UPDATE "revenue_receipts" t SET "fundAccountId" = a.id FROM "fund_accounts" a
 WHERE a."gramPanchayatId" = t."gramPanchayatId" AND a.kind = 'LEGACY';
UPDATE "expenses" t SET "fundAccountId" = a.id FROM "fund_accounts" a
 WHERE a."gramPanchayatId" = t."gramPanchayatId" AND a.kind = 'LEGACY';
ALTER TABLE "fund_releases"    ALTER COLUMN "fundAccountId" SET NOT NULL;
ALTER TABLE "revenue_receipts" ALTER COLUMN "fundAccountId" SET NOT NULL;
ALTER TABLE "expenses"         ALTER COLUMN "fundAccountId" SET NOT NULL;

-- ===== 8. Indexes (generated; the four v0.2 indexes they replace are dropped first) =========================
DROP INDEX "fund_allocations_gramPanchayatId_financialYear_contentStatu_idx";
DROP INDEX "fund_releases_gramPanchayatId_releasedOn_idx";
DROP INDEX "revenue_receipts_gramPanchayatId_financialYear_contentStatu_idx";
DROP INDEX "expenses_gramPanchayatId_financialYear_contentStatus_idx";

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

-- ===== 9. Foreign keys (generated) ============================================================================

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

-- ===== 10. Permission catalogue (D7, D3, D4) ================================================================
INSERT INTO "permissions" ("key", "description", "isAdministrative", "isReadOnly", "updatedAt") VALUES
  ('finance.post',              '{"en":"Post approved financial records to the books","gu":"મંજૂર નાણાકીય નોંધો ચોપડે ચઢાવો"}', false, false, now()),
  ('finance.transfer',          '{"en":"Enter transfers between fund accounts","gu":"ફંડ ખાતાં વચ્ચે રકમ તબદીલી દાખલ કરો"}', false, false, now()),
  ('finance.year.close',        '{"en":"Prepare financial-year closings","gu":"નાણાકીય વર્ષ બંધ કરવાની તૈયારી કરો"}', false, false, now()),
  ('finance.accounts.manage',   '{"en":"Create, edit and close fund accounts; limit roles to accounts","gu":"ફંડ ખાતાં બનાવો, સુધારો, બંધ કરો; ભૂમિકાઓને ખાતાં સુધી મર્યાદિત કરો"}', true, false, now()),
  ('finance.categories.manage', '{"en":"Manage expense categories","gu":"ખર્ચની શ્રેણીઓ સંચાલિત કરો"}', true, false, now());
