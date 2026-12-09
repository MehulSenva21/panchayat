-- v0.4 Stage 7 finance (approved 2026-12-07; reviewed in docs/stage7-review/DESIGN.md).
-- v0.4 Stage 7 finance, part 1 of 3: new enum values. A separate migration because a value added by
-- ALTER TYPE ... ADD VALUE cannot be used in the same transaction (parts 2 and 3 use them).
ALTER TYPE "ContentStatus" ADD VALUE 'POSTED';
ALTER TYPE "VerificationAction" ADD VALUE 'POSTED';
ALTER TYPE "FinancialEntryType" ADD VALUE 'ADJUSTMENT';
