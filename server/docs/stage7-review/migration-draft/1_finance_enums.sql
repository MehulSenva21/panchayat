-- DRAFT for review: NOT applied, NOT in prisma/migrations. Target: 20261215000000_finance_enums/migration.sql
-- v0.4 Stage 7 finance, part 1 of 3: new enum values. A separate migration because a value added by
-- ALTER TYPE ... ADD VALUE cannot be used in the same transaction (parts 2 and 3 use them).
ALTER TYPE "ContentStatus" ADD VALUE 'POSTED';
ALTER TYPE "VerificationAction" ADD VALUE 'POSTED';
ALTER TYPE "FinancialEntryType" ADD VALUE 'ADJUSTMENT';
