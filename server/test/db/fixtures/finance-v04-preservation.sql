-- v0.4 Stage 7 finance: what the migration did to the v0.2 finance rows of v01-sample-data.sql.
-- Sample data (after v0.2): allocation ...064 PUBLISHED 3,00,000 with one PUBLISHED release of 1,50,000 released on
-- 2025-06-01 (no receivedOn); allocation ...065 DRAFT; expense ...075 PUBLISHED 1,20,000 CIVIL_WORKS paid 2025-07-01 on
-- project ...070 (scheme ...040).
CREATE FUNCTION pg_temp.eq(label text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FINANCE FAIL %: got % want %', label, got, want; END IF;
  RAISE NOTICE 'ok  %', label;
END $$;
CREATE FUNCTION pg_temp.must_fail(label text, stmt text, pattern text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ~* pattern THEN RAISE NOTICE 'ok  rejects: %', label; RETURN; END IF;
    RAISE EXCEPTION 'NEGATIVE FAIL %: wrong error "%"', label, SQLERRM;
  END;
  RAISE EXCEPTION 'NEGATIVE FAIL %: statement was accepted', label;
END $$;
CREATE FUNCTION pg_temp.must_pass(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE stmt;
  RAISE NOTICE 'ok  accepts: %', label;
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'POSITIVE FAIL %: %', label, SQLERRM;
END $$;

-- ===== D1: statuses ===========================================================================================
SELECT pg_temp.eq('v04: published allocation -> POSTED + PUBLISHED, postedAt kept, actor unknown',
  (SELECT "postingStatus" || '/' || "publicationStatus" || '/' || ("postedAt" IS NOT NULL) || '/' || ("postedById" IS NULL)
     FROM fund_allocations WHERE id = '00000000-0000-7000-8000-000000000064'), 'POSTED/PUBLISHED/true/true');
SELECT pg_temp.eq('v04: draft allocation stays DRAFT and UNPUBLISHED',
  (SELECT "postingStatus" || '/' || "publicationStatus" || '/' || ("publishedAt" IS NULL)
     FROM fund_allocations WHERE id = '00000000-0000-7000-8000-000000000065'), 'DRAFT/UNPUBLISHED/true');
SELECT pg_temp.eq('v04: no finance row left in a content-only status',
  (SELECT count(*) FROM (SELECT "postingStatus"::text s FROM fund_allocations UNION ALL SELECT "postingStatus"::text FROM fund_releases
    UNION ALL SELECT "postingStatus"::text FROM expenses UNION ALL SELECT "postingStatus"::text FROM revenue_receipts) x
    WHERE s IN ('PUBLISHED', 'ARCHIVED')), 0::bigint);
SELECT pg_temp.eq('v04: contentStatus column gone from finance tables, kept on budgets',
  (SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.columns
    WHERE column_name = 'contentStatus' AND table_name IN ('budgets', 'fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses')),
  'budgets'::text);

-- ===== G1 / D12: LEGACY account ===============================================================================
SELECT pg_temp.eq('v04: one LEGACY account for the Panchayat with finance rows, first FY from its oldest row',
  (SELECT count(*) || '/' || min(code) || '/' || min("firstFinancialYear") || '/' || min(name ->> 'gu')
     FROM fund_accounts WHERE kind = 'LEGACY'), '1/LEGACY/2025-26/અવર્ગીકૃત (ફંડ ખાતાં પહેલાંની નોંધો)');
SELECT pg_temp.eq('v04: every money row is in the LEGACY account',
  (SELECT count(*) FROM (SELECT "fundAccountId" FROM fund_releases UNION ALL SELECT "fundAccountId" FROM expenses) x
    JOIN fund_accounts a ON a.id = x."fundAccountId" WHERE a.kind = 'LEGACY'), 2::bigint);

-- ===== D2 / D9: dates ===========================================================================================
SELECT pg_temp.eq('v04: posted release without receivedOn gets releasedOn, flagged estimated',
  (SELECT "receivedOn" || '/' || "receivedOnEstimated" || '/' || "postingStatus" FROM fund_releases), '2025-06-01/true/POSTED');

-- ===== D4: categories ============================================================================================
SELECT pg_temp.eq('v04: 13 platform categories seeded, en + gu',
  (SELECT count(*) FROM expense_categories WHERE "stateId" IS NULL AND name ? 'en' AND name ? 'gu' AND "isActive"), 13::bigint);
SELECT pg_temp.eq('v04: CIVIL_WORKS mapped to Village development, original kept',
  (SELECT c.code || '/' || e."legacyCategory" FROM expenses e JOIN expense_categories c ON c.id = e."categoryId"),
  'VILLAGE_DEVELOPMENT/CIVIL_WORKS');
SELECT pg_temp.eq('v04: migrated expense keeps amount, voucher, project, budget line; no scheme (D12)',
  (SELECT amount || '/' || "voucherNumber" || '/' || "projectId" || '/' || "budgetLineId" || '/' || ("schemeId" IS NULL) || '/' || "postingStatus" || '/' || "publicationStatus"
     FROM expenses),
  '120000.00/V-001/00000000-0000-7000-8000-000000000070/00000000-0000-7000-8000-000000000063/true/POSTED/PUBLISHED');

-- ===== Rollup and ledger ==========================================================================================
SELECT pg_temp.eq('v04: rollup backfilled and equal to the ledger view', (SELECT count(*) FROM finance_rollup_differences()), 0::bigint);
SELECT pg_temp.eq('v04: rollup income / expense, posted and published',
  (SELECT string_agg(direction || ':' || "postedAmount" || ':' || "publishedAmount" || ':' || "postedEntryCount", ',' ORDER BY direction)
     FROM finance_daily_totals), 'INCOME:150000.00:150000.00:1,EXPENSE:120000.00:120000.00:1');
SELECT pg_temp.eq('v04: LEGACY account balance = 1,50,000 - 1,20,000; opening of 2026-27 carries it',
  (SELECT fund_account_opening(id, '2026-27') FROM fund_accounts WHERE kind = 'LEGACY'), 30000.00::numeric);

-- ===== Catalogue, roles, rule objects ============================================================================
SELECT pg_temp.eq('v04: five finance permissions added (44 in the catalogue)', (SELECT count(*) FROM permissions), 44::bigint);
SELECT pg_temp.eq('v04: D13 default role permissions',
  (SELECT string_agg(role || '=' || n, ',' ORDER BY role) FROM (
     SELECT role::text, count(*) n FROM role_permissions
      WHERE "stateId" IS NULL AND "permissionKey" IN ('finance.post', 'finance.transfer', 'finance.year.close',
                                                     'finance.accounts.manage', 'finance.categories.manage')
      GROUP BY role) x),
  'FINANCE_MANAGER=1,PANCHAYAT_ADMIN=1,STATE_ADMIN=5,SUPER_ADMIN=5,TALATI=3');
SELECT pg_temp.eq('v04: every content table refuses POSTED',
  (SELECT count(*) FROM information_schema.columns c
     JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = current_schema() AND c.column_name = 'contentStatus'
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conname = c.table_name || '_content_status_not_posted_check')), 0::bigint);
SELECT pg_temp.must_fail('v04: a budget cannot be POSTED',
  $q$INSERT INTO budgets (id, "gramPanchayatId", "financialYear", version, "contentStatus", "updatedAt")
     VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000004', '2026-27', 1, 'POSTED', now())$q$, 'content_status_not_posted');
SELECT pg_temp.eq('v04: finance tables audited',
  (SELECT count(*) FROM pg_trigger WHERE tgname IN ('fund_allocations_audit', 'fund_releases_audit', 'revenue_receipts_audit',
     'expenses_audit', 'fund_transfers_audit', 'fund_accounts_audit', 'fund_account_opening_balances_audit',
     'financial_year_closings_audit', 'expense_categories_audit', 'role_assignment_fund_accounts_audit')), 10::bigint);
SELECT pg_temp.eq('v04: audit chain still intact', (SELECT audit_logs_verify_chain()), NULL::bigint);
