-- v0.4 Stage 7 finance rules (D1-D13) and the golden dataset of docs/stage7-review/DESIGN.md §5.4.
-- Runs after finance-v04-preservation.sql in the same session (reuses pg_temp.eq / must_fail / must_pass).
-- The golden dataset lives in its own Panchayat ("Golden GP", ...9004) so its totals are exactly those of §5.
-- Ids: pg_temp.u('a001') = 00000000-0000-7000-8000-00000000a001. Talati ...011, super admin ...012, file ...031,
-- 15FC-TIED source ...060, PMAY-G scheme ...040, sample Panchayat ...004 (has the LEGACY account).

-- probe: the statement must succeed; it is then rolled back (shows a posting is allowed without keeping it).
CREATE FUNCTION pg_temp.probe(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
    RAISE EXCEPTION 'PROBE_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'PROBE_ROLLBACK' THEN RAISE NOTICE 'ok  accepts (rolled back): %', label; RETURN; END IF;
    RAISE EXCEPTION 'PROBE FAIL %: %', label, SQLERRM;
  END;
END $$;
CREATE FUNCTION pg_temp.u(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-7000-8000-' || lpad(k, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.cat(c text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM expense_categories WHERE code = c ORDER BY "stateId" NULLS FIRST LIMIT 1
$$;
CREATE FUNCTION pg_temp.ou(k text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN k IS NULL THEN NULL ELSE pg_temp.u(k) END
$$;
CREATE FUNCTION pg_temp.expense(k text, acc text, cat text, src text, scheme text, project text, amt numeric, d date,
                                status text DEFAULT 'POSTED') RETURNS void LANGUAGE sql AS $$
  INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", "schemeId",
                        "projectId", description, amount, "paymentDate", "postingStatus", "postedAt", "postedById", "updatedAt")
  VALUES (pg_temp.u(k), pg_temp.u('9004'), indian_fy(d), pg_temp.cat(cat), pg_temp.u(acc), pg_temp.ou(src), pg_temp.ou(scheme),
          pg_temp.ou(project), '{"en":"Golden expense","gu":"ખર્ચ"}', amt, d, status::"ContentStatus",
          CASE WHEN status = 'POSTED' THEN now() END, CASE WHEN status = 'POSTED' THEN pg_temp.u('11') END, now())
$$;
CREATE FUNCTION pg_temp.receipt(k text, acc text, src text, scheme text, amt numeric, d date) RETURNS void LANGUAGE sql AS $$
  INSERT INTO revenue_receipts (id, "gramPanchayatId", "financialYear", "revenueType", "fundSourceId", "fundAccountId", "schemeId",
                                amount, "receivedOn", "periodStart", "periodEnd", "postingStatus", "postedAt", "postedById", "updatedAt")
  VALUES (pg_temp.u(k), pg_temp.u('9004'), indian_fy(d), 'PROPERTY_TAX', pg_temp.ou(src), pg_temp.u(acc), pg_temp.ou(scheme),
          amt, d, d, d, 'POSTED', now(), pg_temp.u('11'), now())
$$;
CREATE FUNCTION pg_temp.release(k text, alloc text, acc text, inst int, amt numeric, d date) RETURNS void LANGUAGE sql AS $$
  INSERT INTO fund_releases (id, "gramPanchayatId", "allocationId", "fundAccountId", "installmentNumber", amount, "releasedOn",
                             "receivedOn", "postingStatus", "postedAt", "postedById", "updatedAt")
  VALUES (pg_temp.u(k), pg_temp.u('9004'), pg_temp.u(alloc), pg_temp.u(acc), inst, amt, d, d, 'POSTED', now(), pg_temp.u('11'), now())
$$;
CREATE FUNCTION pg_temp.transfer(k text, src text, dst text, amt numeric, d date) RETURNS void LANGUAGE sql AS $$
  INSERT INTO fund_transfers (id, "gramPanchayatId", "fromFundAccountId", "toFundAccountId", amount, "transferredOn", "financialYear",
                              "postingStatus", "postedAt", "postedById", "updatedAt")
  VALUES (pg_temp.u(k), pg_temp.u('9004'), pg_temp.u(src), pg_temp.u(dst), amt, d, indian_fy(d), 'POSTED', now(), pg_temp.u('11'), now())
$$;
-- A posted reversal copying every column of the original expense / receipt / release (as the API will).
CREATE FUNCTION pg_temp.reverse_expense(k text, orig text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", "schemeId", "projectId",
                        description, amount, "paymentDate", "entryType", "reversalOfId", "correctionReason",
                        "postingStatus", "postedAt", "postedById", "updatedAt")
  SELECT pg_temp.u(k), "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", "schemeId", "projectId",
         description, amount, "paymentDate", 'REVERSAL', id, 'Correction', 'POSTED', now(), pg_temp.u('11'), now()
    FROM expenses WHERE id = pg_temp.u(orig)
$$;
CREATE FUNCTION pg_temp.reverse_receipt(k text, orig text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO revenue_receipts (id, "gramPanchayatId", "financialYear", "revenueType", "fundSourceId", "fundAccountId", "schemeId",
                                amount, "receivedOn", "periodStart", "periodEnd", "entryType", "reversalOfId", "correctionReason",
                                "postingStatus", "postedAt", "postedById", "updatedAt")
  SELECT pg_temp.u(k), "gramPanchayatId", "financialYear", "revenueType", "fundSourceId", "fundAccountId", "schemeId",
         amount, "receivedOn", "periodStart", "periodEnd", 'REVERSAL', id, 'Correction', 'POSTED', now(), pg_temp.u('11'), now()
    FROM revenue_receipts WHERE id = pg_temp.u(orig)
$$;

SELECT set_config('app.actor_id', '00000000-0000-7000-8000-000000000011', false);

-- ===== Golden dataset (DESIGN.md §5.4) ==========================================================================
INSERT INTO gram_panchayats (id, "talukaId", "districtId", "stateId", name, slug, "updatedAt") VALUES
 (pg_temp.u('9004'), pg_temp.u('3'), pg_temp.u('2'), pg_temp.u('1'), '{"en":"Golden GP","gu":"ગોલ્ડન ગ્રામ પંચાયત"}', 'golden-gp', now());
INSERT INTO fund_sources (id, code, type, name, "updatedAt") VALUES
 (pg_temp.u('c001'), 'SBMG-CENTRAL', 'CENTRAL_SCHEME', '{"en":"SBM-G central share","gu":"એસબીએમ-જી કેન્દ્ર હિસ્સો"}', now()),
 (pg_temp.u('c002'), 'SBMG-STATE', 'STATE_SCHEME', '{"en":"SBM-G state share","gu":"એસબીએમ-જી રાજ્ય હિસ્સો"}', now()),
 (pg_temp.u('c003'), 'OWN', 'OWN_SOURCE_REVENUE', '{"en":"Own revenue","gu":"પોતાની આવક"}', now());
INSERT INTO schemes (id, code, level, sector, name, "contentStatus", "publishedAt", "updatedAt") VALUES
 (pg_temp.u('d001'), 'SBM-G-GOLDEN', 'CENTRAL', 'SANITATION', '{"en":"Swachh Bharat Mission (Grameen)","gu":"સ્વચ્છ ભારત મિશન (ગ્રામીણ)"}', 'PUBLISHED', now(), now());
INSERT INTO projects (id, "gramPanchayatId", title, category, "financialYear", "estimatedCost", "schemeId", "updatedAt") VALUES
 (pg_temp.u('9101'), pg_temp.u('9004'), '{"en":"Water tank","gu":"પાણીની ટાંકી"}', 'WATER_SUPPLY', '2026-27', 500000, NULL, now()),
 (pg_temp.u('9102'), pg_temp.u('9004'), '{"en":"Road, Patel Falia","gu":"રસ્તો, પટેલ ફળિયું"}', 'ROADS', '2026-27', 840000, NULL, now()),
 (pg_temp.u('9103'), pg_temp.u('9004'), '{"en":"Community toilets","gu":"સામુદાયિક શૌચાલય"}', 'SANITATION', '2026-27', 300000, pg_temp.u('d001'), now());

INSERT INTO fund_accounts (id, "gramPanchayatId", code, name, kind, "bankName", "accountNumberLast4", "fundSourceId", "schemeId",
                           "firstFinancialYear", "createdById", "updatedAt") VALUES
 (pg_temp.u('a001'), pg_temp.u('9004'), '15FC-TIED', '{"en":"15th FC Tied","gu":"15મું નાણાપંચ બંધાયેલ"}', 'BANK', 'Bank of Baroda', '4321', pg_temp.u('60'), NULL, '2026-27', pg_temp.u('11'), now()),
 (pg_temp.u('a002'), pg_temp.u('9004'), 'SBM-G', '{"en":"SBM-G","gu":"એસબીએમ-જી"}', 'PFMS', 'PFMS', NULL, NULL, pg_temp.u('d001'), '2026-27', pg_temp.u('11'), now()),
 (pg_temp.u('a003'), pg_temp.u('9004'), 'OWN', '{"en":"Own funds","gu":"પોતાનું ભંડોળ"}', 'BANK', 'Bank of Baroda', '8765', NULL, NULL, '2026-27', pg_temp.u('11'), now()),
 (pg_temp.u('a004'), pg_temp.u('9004'), 'CASH', '{"en":"Cash book","gu":"રોકડ મેળ"}', 'CASH', NULL, NULL, NULL, NULL, '2026-27', pg_temp.u('11'), now());
INSERT INTO fund_account_opening_balances (id, "gramPanchayatId", "fundAccountId", "financialYear", kind, amount, reason, "evidenceFileId",
                                           "postingStatus", "postedAt", "postedById", "updatedAt")
SELECT pg_temp.u('b00' || n), pg_temp.u('9004'), pg_temp.u('a00' || n), '2026-27', 'INITIAL', amt, 'Bank statement / cash book 31-03-2026',
       pg_temp.u('31'), 'POSTED', now(), pg_temp.u('11'), now()
  FROM (VALUES (1, 300000.00), (2, 140500.00), (3, 750000.00), (4, 50000.00)) v(n, amt);
INSERT INTO fund_allocations (id, "gramPanchayatId", "financialYear", "fundSourceId", "schemeId", "sanctionedAmount", "orderDate",
                              "postingStatus", "postedAt", "postedById", "updatedAt") VALUES
 (pg_temp.u('e001'), pg_temp.u('9004'), '2026-27', pg_temp.u('60'), NULL, 2400000, '2026-04-10', 'POSTED', now(), pg_temp.u('11'), now()),
 (pg_temp.u('e002'), pg_temp.u('9004'), '2026-27', pg_temp.u('c001'), pg_temp.u('d001'), 480000, '2026-04-20', 'POSTED', now(), pg_temp.u('11'), now()),
 (pg_temp.u('e003'), pg_temp.u('9004'), '2026-27', pg_temp.u('c002'), pg_temp.u('d001'), 320000, '2026-04-20', 'POSTED', now(), pg_temp.u('11'), now());

-- Entries in date order (D10 checks each account's balance on every later day).
SELECT pg_temp.release('f001', 'e001', 'a001', 1, 1200000, '2026-04-18');
SELECT pg_temp.expense('f201', 'a001', 'WATER_SUPPLY', '60', NULL, '9101', 450000, '2026-04-25');
SELECT pg_temp.receipt('f101', 'a004', 'c003', NULL, 185000, '2026-04-30');
SELECT pg_temp.release('f002', 'e002', 'a002', 1, 360000, '2026-05-06');
SELECT pg_temp.release('f003', 'e003', 'a002', 1, 240000, '2026-05-06');
SELECT pg_temp.expense('f202', 'a002', 'SANITATION', 'c001', 'd001', NULL, 310000, '2026-05-20');
SELECT pg_temp.expense('f203', 'a003', 'ADMINISTRATIVE', 'c003', NULL, NULL, 35500, '2026-05-28');
SELECT pg_temp.receipt('f102', 'a004', 'c003', NULL, 65000, '2026-05-31');
SELECT pg_temp.transfer('f301', 'a004', 'a003', 200000, '2026-06-01');
SELECT pg_temp.release('f004', 'e001', 'a001', 2, 1200000, '2026-06-02');
SELECT pg_temp.receipt('f103', 'a003', 'c003', NULL, 20000, '2026-06-02');
SELECT pg_temp.expense('f204', 'a001', 'ROAD_CONSTRUCTION', '60', NULL, '9102', 680000, '2026-06-02');
SELECT pg_temp.expense('f205', 'a004', 'MAINTENANCE', 'c003', NULL, NULL, 12250, '2026-06-02');
SELECT pg_temp.expense('f206', 'a003', 'STREET_LIGHTING', 'c003', NULL, NULL, 48000, '2026-06-10');
SELECT pg_temp.reverse_expense('f216', 'f206');
SELECT pg_temp.expense('f207', 'a003', 'STREET_LIGHTING', 'c003', NULL, NULL, 40800, '2026-06-10');
-- Publication (D1): opening balances and everything dated up to 31 May; June stays posted but unpublished.
UPDATE fund_account_opening_balances SET "publicationStatus" = 'PUBLISHED', "publishedAt" = now() WHERE "gramPanchayatId" = pg_temp.u('9004');
UPDATE fund_releases SET "publicationStatus" = 'PUBLISHED', "publishedAt" = now() WHERE "gramPanchayatId" = pg_temp.u('9004') AND "receivedOn" <= '2026-05-31';
UPDATE revenue_receipts SET "publicationStatus" = 'PUBLISHED', "publishedAt" = now() WHERE "gramPanchayatId" = pg_temp.u('9004') AND "receivedOn" <= '2026-05-31';
UPDATE expenses SET "publicationStatus" = 'PUBLISHED', "publishedAt" = now() WHERE "gramPanchayatId" = pg_temp.u('9004') AND "paymentDate" <= '2026-05-31';
-- A pending item (admin "pending" block only).
SELECT pg_temp.expense('f209', 'a003', 'OTHER', 'c003', NULL, NULL, 25000, '2026-06-20', 'SUBMITTED');

-- ===== Golden figures: every number of DESIGN.md §5.4 ===========================================================
CREATE TEMP VIEW g AS SELECT * FROM finance_daily_totals WHERE "gramPanchayatId" = pg_temp.u('9004');
SELECT pg_temp.eq('golden R6: monthly income / expenses (pending E9 excluded)',
  (SELECT string_agg(m || ':' || inc || '/' || ex, ',' ORDER BY m) FROM (
     SELECT to_char("entryDate", 'YYYY-MM') m, sum("postedAmount") FILTER (WHERE direction = 'INCOME') inc,
            sum("postedAmount") FILTER (WHERE direction = 'EXPENSE') ex FROM g GROUP BY 1) x),
  '2026-04:1385000.00/450000.00,2026-05:665000.00/345500.00,2026-06:1220000.00/733050.00');
SELECT pg_temp.eq('golden R6: FY income / expenses = sum of months = sum of days',
  (SELECT sum("postedAmount") FILTER (WHERE direction = 'INCOME') || '/' || sum("postedAmount") FILTER (WHERE direction = 'EXPENSE')
     FROM g WHERE "financialYear" = '2026-27'), '3270000.00/1528550.00');
SELECT pg_temp.eq('golden: 1 June has a transfer but no income or expense',
  (SELECT count(*) FROM g WHERE "entryDate" = '2026-06-01' AND direction IN ('INCOME', 'EXPENSE')), 0::bigint);
SELECT pg_temp.eq('golden: 2 June income / expenses',
  (SELECT sum("postedAmount") FILTER (WHERE direction = 'INCOME') || '/' || sum("postedAmount") FILTER (WHERE direction = 'EXPENSE')
     FROM g WHERE "entryDate" = '2026-06-02'), '1220000.00/692250.00');
SELECT pg_temp.eq('golden: 10 June nets the reversal (amount / entries / reversals)',
  (SELECT sum("postedAmount") || '/' || sum("postedEntryCount") || '/' || sum("postedReversalCount") FROM g
    WHERE "entryDate" = '2026-06-10' AND direction = 'EXPENSE'), '40800.00/2/1');
SELECT pg_temp.eq('golden R1: opening per account (current INITIAL)',
  (SELECT string_agg(code || '=' || fund_account_opening(id, '2026-27'), ',' ORDER BY code) FROM fund_accounts
    WHERE "gramPanchayatId" = pg_temp.u('9004')), '15FC-TIED=300000.00,CASH=50000.00,OWN=750000.00,SBM-G=140500.00');
SELECT pg_temp.eq('golden R1: closing per account',
  (SELECT string_agg(code || '=' || fund_account_min_balance_from(id, '9999-12-31'), ',' ORDER BY code) FROM fund_accounts
    WHERE "gramPanchayatId" = pg_temp.u('9004')), '15FC-TIED=1570000.00,CASH=87750.00,OWN=893700.00,SBM-G=430500.00');
SELECT pg_temp.eq('golden R1: sum of account closings = opening + income - expenses',
  (SELECT sum(fund_account_min_balance_from(id, '9999-12-31')) FROM fund_accounts WHERE "gramPanchayatId" = pg_temp.u('9004')),
  (1240500.00 + 3270000.00 - 1528550.00)::numeric);
SELECT pg_temp.eq('golden R2: transfers in = transfers out, per day',
  (SELECT count(*) FROM (SELECT "entryDate" FROM g WHERE direction IN ('TRANSFER_IN', 'TRANSFER_OUT') GROUP BY 1
     HAVING sum("postedAmount") FILTER (WHERE direction = 'TRANSFER_IN') <> sum("postedAmount") FILTER (WHERE direction = 'TRANSFER_OUT')) x), 0::bigint);
SELECT pg_temp.eq('golden R3: scheme rows (SBM-G, not linked) income / expenses',
  (SELECT string_agg(s || ':' || inc || '/' || ex, ',' ORDER BY s) FROM (
     SELECT COALESCE(sc.code, '-') s, sum("postedAmount") FILTER (WHERE direction = 'INCOME') inc,
            sum("postedAmount") FILTER (WHERE direction = 'EXPENSE') ex
       FROM g LEFT JOIN schemes sc ON sc.id = g."schemeId" WHERE direction IN ('INCOME', 'EXPENSE') GROUP BY 1) x),
  '-:2670000.00/1218550.00,SBM-G-GOLDEN:600000.00/310000.00');
SELECT pg_temp.eq('golden D5: SBM-G available = A2 opening + releases - spent', scheme_available_funds(pg_temp.u('9004'), pg_temp.u('d001')), 430500.00::numeric);
SELECT pg_temp.eq('golden R4: received / spent per fund source',
  (SELECT string_agg(s || ':' || COALESCE(inc, 0) || '/' || COALESCE(ex, 0), ',' ORDER BY s) FROM (
     SELECT fs.code s, sum("postedAmount") FILTER (WHERE direction = 'INCOME') inc, sum("postedAmount") FILTER (WHERE direction = 'EXPENSE') ex
       FROM g JOIN fund_sources fs ON fs.id = g."fundSourceId" WHERE direction IN ('INCOME', 'EXPENSE') GROUP BY 1) x),
  '15FC-TIED:2400000.00/1130000.00,OWN:270000.00/88550.00,SBMG-CENTRAL:360000.00/310000.00,SBMG-STATE:240000.00/0');
SELECT pg_temp.eq('golden R5: expenses by category',
  (SELECT string_agg(c.code || ':' || t, ',' ORDER BY c.code) FROM (SELECT "categoryId", sum("postedAmount") t FROM g
     WHERE direction = 'EXPENSE' GROUP BY 1) x JOIN expense_categories c ON c.id = x."categoryId"),
  'ADMINISTRATIVE:35500.00,MAINTENANCE:12250.00,ROAD_CONSTRUCTION:680000.00,SANITATION:310000.00,STREET_LIGHTING:40800.00,WATER_SUPPLY:450000.00');
SELECT pg_temp.eq('golden R5: project expenditure and % of estimate',
  (SELECT string_agg(p.title ->> 'en' || ':' || t || ':' || round(100 * t / p."estimatedCost", 1), ',' ORDER BY p.title ->> 'en')
     FROM (SELECT "projectId", sum("postedAmount") t FROM g WHERE direction = 'EXPENSE' AND "projectId" IS NOT NULL GROUP BY 1) x
     JOIN projects p ON p.id = x."projectId"), 'Road, Patel Falia:680000.00:81.0,Water tank:450000.00:90.0');
SELECT pg_temp.eq('golden public basis: published opening / income / expenses / balance',
  (SELECT o || '/' || i || '/' || e || '/' || (o + i - e) FROM
     (SELECT (SELECT sum(amount) FROM fund_account_opening_balances WHERE "gramPanchayatId" = pg_temp.u('9004') AND "publicationStatus" = 'PUBLISHED') o,
             (SELECT sum("publishedAmount") FROM g WHERE direction = 'INCOME') i,
             (SELECT sum("publishedAmount") FROM g WHERE direction = 'EXPENSE') e) x),
  '1240500.00/2050000.00/795500.00/2495000.00');
-- D6 (approved formulas) on the rollup's figures; rounding half-up to one decimal.
SELECT pg_temp.eq('golden D6: overall utilisation 33.9 %',
  (SELECT round(100 * (SELECT sum("postedAmount") FROM g WHERE direction = 'EXPENSE')
              / ((SELECT sum(fund_account_opening(id, '2026-27')) FROM fund_accounts WHERE "gramPanchayatId" = pg_temp.u('9004'))
                 + (SELECT sum("postedAmount") FROM g WHERE direction = 'INCOME')), 1))::text, '33.9');
SELECT pg_temp.eq('golden D6: 15FC-TIED 41.9 % (single-source account: opening included)',
  (SELECT round(100 * (SELECT sum("postedAmount") FROM g WHERE direction = 'EXPENSE' AND "fundSourceId" = pg_temp.u('60'))
              / ((SELECT sum(fund_account_opening(id, '2026-27')) FROM fund_accounts WHERE "gramPanchayatId" = pg_temp.u('9004') AND "fundSourceId" = pg_temp.u('60'))
                 + (SELECT sum("postedAmount") FROM g WHERE direction = 'INCOME' AND "fundSourceId" = pg_temp.u('60'))), 1))::text, '41.9');
SELECT pg_temp.eq('golden D6: SBMG-CENTRAL 86.1 %, OWN 32.8 % (receipts only)',
  (SELECT string_agg(round(100 * ex / inc, 1)::text, ',' ORDER BY s) FROM (
     SELECT "fundSourceId" s, sum("postedAmount") FILTER (WHERE direction = 'EXPENSE') ex, sum("postedAmount") FILTER (WHERE direction = 'INCOME') inc
       FROM g WHERE "fundSourceId" IN (pg_temp.u('c001'), pg_temp.u('c003')) GROUP BY 1) x), '86.1,32.8');
SELECT pg_temp.eq('golden D6: scheme 41.9 % (spent / available), sanction 38.8 %',
  (SELECT round(100 * 310000.00 / (310000.00 + scheme_available_funds(pg_temp.u('9004'), pg_temp.u('d001'))), 1) || ',' ||
          round(100 * 310000.00 / (SELECT sum("sanctionedAmount") FROM fund_allocations WHERE "schemeId" = pg_temp.u('d001')), 1)), '41.9,38.8');
SELECT pg_temp.eq('golden D6: rounding is half-up (6.25 -> 6.3)', round(100 * 1000.00 / 16000.00, 1)::text, '6.3');
SELECT pg_temp.eq('golden R8: rollup = ledger view, posted and published', (SELECT count(*) FROM finance_rollup_differences()), 0::bigint);

-- ===== D1: posting and publication =============================================================================
SELECT pg_temp.must_fail('D1: a posted expense cannot be edited',
  $q$UPDATE expenses SET amount = 1 WHERE id = pg_temp.u('f201')$q$, 'ENTRY_POSTED_IMMUTABLE');
SELECT pg_temp.must_fail('D1: a posted receipt cannot be deleted',
  $q$DELETE FROM revenue_receipts WHERE id = pg_temp.u('f101')$q$, 'ENTRY_POSTED_IMMUTABLE');
SELECT pg_temp.must_fail('D1: a posted opening balance cannot be edited',
  $q$UPDATE fund_account_opening_balances SET amount = 1 WHERE id = pg_temp.u('b001')$q$, 'ENTRY_POSTED_IMMUTABLE');
SELECT pg_temp.must_fail('D1: an entry that is not posted cannot be published',
  $q$UPDATE expenses SET "publicationStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = pg_temp.u('f209')$q$, 'publication_check');
SELECT pg_temp.must_pass('D1: unpublishing a posted grant changes public totals only',
  $q$UPDATE fund_releases SET "publicationStatus" = 'UNPUBLISHED', "publishedAt" = NULL WHERE id = pg_temp.u('f001')$q$);
SELECT pg_temp.eq('D1: published income down by 12,00,000; posted income unchanged',
  (SELECT sum("publishedAmount") || '/' || sum("postedAmount") FROM g WHERE direction = 'INCOME'), '850000.00/3270000.00');
SELECT pg_temp.must_pass('D1: republishing restores it',
  $q$UPDATE fund_releases SET "publicationStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = pg_temp.u('f001')$q$);
SELECT pg_temp.eq('D1: pending items never reach the totals',
  (SELECT count(*) FROM finance_ledger_entries WHERE "entryId" = pg_temp.u('f209')), 0::bigint);
SELECT pg_temp.must_fail('D1: content tables cannot use POSTED',
  $q$UPDATE schemes SET "contentStatus" = 'POSTED' WHERE id = pg_temp.u('40')$q$, 'content_status_not_posted');

-- ===== D2 / D9: date received, cash basis =======================================================================
SELECT pg_temp.must_fail('D2: financialYear must be the FY of receivedOn',
  $q$INSERT INTO revenue_receipts (id, "gramPanchayatId", "financialYear", "revenueType", "fundAccountId", amount, "receivedOn", "periodStart", "periodEnd", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), '2025-26', 'RENT', pg_temp.u('a003'), 100, '2026-06-01', '2026-06-01', '2026-06-01', now())$q$, 'fy_date_check');
SELECT pg_temp.must_fail('D2: money cannot be received before the collection period starts',
  $q$INSERT INTO revenue_receipts (id, "gramPanchayatId", "financialYear", "revenueType", "fundAccountId", amount, "receivedOn", "periodStart", "periodEnd", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), '2026-27', 'RENT', pg_temp.u('a003'), 100, '2026-06-01', '2026-06-05', '2026-06-30', now())$q$, 'received_check');
SELECT pg_temp.must_fail('D2: a grant release cannot be posted without its received date',
  $q$INSERT INTO fund_releases (id, "gramPanchayatId", "allocationId", "fundAccountId", "installmentNumber", amount, "releasedOn", "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), pg_temp.u('e002'), pg_temp.u('a002'), 2, 1000, '2026-06-01', 'POSTED', now(), pg_temp.u('11'), now())$q$, 'posted_received_check');
SELECT pg_temp.must_pass('D2: received 31-03-2027 and entered 02-04-2027',
  $q$INSERT INTO revenue_receipts (id, "gramPanchayatId", "financialYear", "revenueType", "fundSourceId", "fundAccountId", amount, "receivedOn", "periodStart", "periodEnd",
                                   "postingStatus", "postedAt", "postedById", "createdAt", "updatedAt")
     VALUES (pg_temp.u('f110'), pg_temp.u('9004'), '2026-27', 'RENT', pg_temp.u('c003'), pg_temp.u('a003'), 10000, '2027-03-31', '2027-03-01', '2027-03-31',
             'POSTED', '2027-04-02', pg_temp.u('11'), '2027-04-02', now())$q$);
SELECT pg_temp.must_pass('D2: received 01-04-2027 (next FY)',
  $q$SELECT pg_temp.receipt('f111', 'a003', 'c003', NULL, 5000, '2027-04-01')$q$);
SELECT pg_temp.eq('D2 FY boundary: 31 March counts in 2026-27 (March), 1 April in 2027-28; entry date kept',
  (SELECT string_agg("entryDate" || '=' || "financialYear" || ':' || "postedAmount", ',' ORDER BY "entryDate") FROM g WHERE "entryDate" >= '2027-03-01')
    || '|' || (SELECT "createdAt"::date FROM revenue_receipts WHERE id = pg_temp.u('f110')),
  '2027-03-31=2026-27:10000.00,2027-04-01=2027-28:5000.00|2027-04-02');
SELECT pg_temp.must_pass('D9: a further posted sanction is not money',
  $q$INSERT INTO fund_allocations (id, "gramPanchayatId", "financialYear", "fundSourceId", "sanctionedAmount", "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (pg_temp.u('e004'), pg_temp.u('9004'), '2026-27', pg_temp.u('60'), 100000, 'POSTED', now(), pg_temp.u('11'), now())$q$);
SELECT pg_temp.eq('D9: income of 2026-27 unchanged by the sanction (only the 31 March receipt added)',
  (SELECT sum("postedAmount") FROM g WHERE direction = 'INCOME' AND "financialYear" = '2026-27'), 3280000.00::numeric);

-- ===== Corrections ==============================================================================================
SELECT pg_temp.must_fail('reversal must be on the date of the original',
  $q$INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", description, amount, "paymentDate", "entryType", "reversalOfId", "correctionReason", "updatedAt")
     SELECT gen_random_uuid(), "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", description, amount, '2026-05-29', 'REVERSAL', id, 'x', now()
       FROM expenses WHERE id = pg_temp.u('f203')$q$, 'REVERSAL_MISMATCH: .*paymentDate');
SELECT pg_temp.must_fail('reversal must keep the category',
  $q$INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", description, amount, "paymentDate", "entryType", "reversalOfId", "correctionReason", "updatedAt")
     SELECT gen_random_uuid(), "gramPanchayatId", "financialYear", pg_temp.cat('OTHER'), "fundAccountId", "fundSourceId", description, amount, "paymentDate", 'REVERSAL', id, 'x', now()
       FROM expenses WHERE id = pg_temp.u('f203')$q$, 'REVERSAL_MISMATCH: .*categoryId');
SELECT pg_temp.must_fail('an entry can be reversed only once',
  $q$SELECT pg_temp.reverse_expense('f217', 'f206')$q$, 'duplicate key');
SELECT pg_temp.must_fail('an ADJUSTMENT needs evidence',
  $q$INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", description, amount, "paymentDate", "entryType", "correctionReason", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), '2026-27', pg_temp.cat('OTHER'), pg_temp.u('a003'), pg_temp.u('c003'), '{"en":"Adj"}', 10, '2026-06-03', 'ADJUSTMENT', 'audit', now())$q$, 'adjustment_check');

-- ===== D5: schemes ==============================================================================================
SELECT pg_temp.must_fail('D5: E8 - 5,00,000 against 4,30,500 available is refused',
  $q$SELECT pg_temp.expense('f208', 'a002', 'SANITATION', 'c001', 'd001', NULL, 500000, '2026-06-15')$q$, 'SCHEME_FUNDS_EXCEEDED');
SELECT pg_temp.must_fail('D5: one paisa over the available funds is refused (paid from a general account)',
  $q$SELECT pg_temp.expense('f210', 'a003', 'SANITATION', NULL, 'd001', NULL, 430500.01, '2026-06-15')$q$, 'SCHEME_FUNDS_EXCEEDED');
SELECT pg_temp.probe('D5: exactly the available funds is accepted',
  $q$SELECT pg_temp.expense('f210', 'a003', 'SANITATION', NULL, 'd001', NULL, 430500.00, '2026-06-15')$q$);
SELECT pg_temp.must_fail('D5: a scheme account refuses an expense without its scheme',
  $q$SELECT pg_temp.expense('f211', 'a002', 'SANITATION', NULL, NULL, NULL, 100, '2026-06-15', 'DRAFT')$q$, 'FUND_ACCOUNT_DEDICATED');
SELECT pg_temp.must_pass('D5: expense on a scheme project gets the project''s scheme',
  $q$SELECT pg_temp.expense('f220', 'a003', 'SANITATION', NULL, NULL, '9103', 1000, '2026-06-15', 'DRAFT')$q$);
SELECT pg_temp.eq('D5: scheme filled from the project', (SELECT "schemeId" FROM expenses WHERE id = pg_temp.u('f220')), pg_temp.u('d001'));
SELECT pg_temp.must_fail('D5: a different scheme than the project''s is refused',
  $q$SELECT pg_temp.expense('f221', 'a003', 'SANITATION', NULL, '40', '9103', 1000, '2026-06-15', 'DRAFT')$q$, 'SCHEME_MISMATCH');
SELECT pg_temp.must_pass('D5: posting the project expense', $q$UPDATE expenses SET "postingStatus" = 'POSTED', "postedAt" = now(), "postedById" = pg_temp.u('11') WHERE id = pg_temp.u('f220')$q$);
SELECT pg_temp.must_pass('D5: the project later moves to another scheme',
  $q$UPDATE projects SET "schemeId" = pg_temp.u('40') WHERE id = pg_temp.u('9103')$q$);
SELECT pg_temp.eq('D5: the posted expense keeps its scheme (history preserved)', (SELECT "schemeId" FROM expenses WHERE id = pg_temp.u('f220')), pg_temp.u('d001'));
SELECT pg_temp.must_pass('D5: an archived scheme',
  $q$INSERT INTO schemes (id, code, level, sector, name, "contentStatus", "updatedAt") VALUES (pg_temp.u('d002'), 'OLD-SCHEME', 'CENTRAL', 'OTHER', '{"en":"Old scheme","gu":"જૂની યોજના"}', 'ARCHIVED', now())$q$);
SELECT pg_temp.must_fail('D5: an archived scheme cannot be used for new entries',
  $q$SELECT pg_temp.expense('f222', 'a003', 'OTHER', NULL, 'd002', NULL, 100, '2026-06-15', 'DRAFT')$q$, 'SCHEME_NOT_APPLICABLE');
SELECT pg_temp.must_fail('D5: a scheme in use cannot be deleted', $q$DELETE FROM schemes WHERE id = pg_temp.u('d001')$q$, 'foreign key');
-- Receipt reversal blocked by scheme funds while the account has money: +50,000 tagged receipt, spend all, reverse.
SELECT pg_temp.must_pass('D5: scheme receipt into a general account', $q$SELECT pg_temp.receipt('f230', 'a003', 'c003', 'd001', 50000, '2026-06-16')$q$);
SELECT pg_temp.must_pass('D5: spend all remaining scheme funds',
  $q$SELECT pg_temp.expense('f231', 'a003', 'SANITATION', NULL, 'd001', NULL, scheme_available_funds(pg_temp.u('9004'), pg_temp.u('d001')), '2026-06-16')$q$);
SELECT pg_temp.eq('D5: scheme funds now zero', scheme_available_funds(pg_temp.u('9004'), pg_temp.u('d001')), 0.00::numeric);
SELECT pg_temp.must_fail('D5: reversing the scheme receipt would make scheme funds negative',
  $q$SELECT pg_temp.reverse_receipt('f232', 'f230')$q$, 'SCHEME_FUNDS_EXCEEDED');
SELECT pg_temp.must_pass('D5: reverse the expense first', $q$SELECT pg_temp.reverse_expense('f233', 'f231')$q$);
SELECT pg_temp.must_pass('D5: then the receipt reversal is accepted', $q$SELECT pg_temp.reverse_receipt('f232', 'f230')$q$);
SELECT pg_temp.eq('D5: scheme funds back to 4,30,500 - 1,000 (project expense)', scheme_available_funds(pg_temp.u('9004'), pg_temp.u('d001')), 429500.00::numeric);

-- ===== D10: no account below zero on any day ====================================================================
SELECT pg_temp.must_fail('D10: backdated cash payment that would overdraw the 1 June deposit',
  $q$SELECT pg_temp.expense('f240', 'a004', 'MAINTENANCE', 'c003', NULL, NULL, 95000, '2026-05-01')$q$, 'ACCOUNT_BALANCE_INSUFFICIENT');
SELECT pg_temp.probe('D10: up to the lowest later balance (87,750) is accepted',
  $q$SELECT pg_temp.expense('f240', 'a004', 'MAINTENANCE', 'c003', NULL, NULL, 87750, '2026-05-01')$q$);
SELECT pg_temp.must_fail('D10: a transfer out larger than the balance',
  $q$SELECT pg_temp.transfer('f302', 'a004', 'a003', 87750.01, '2026-06-30')$q$, 'ACCOUNT_BALANCE_INSUFFICIENT');

-- ===== Fund accounts (G1, D7, D12) ================================================================================
SELECT pg_temp.must_fail('D12: no new LEGACY account',
  $q$INSERT INTO fund_accounts (id, "gramPanchayatId", code, name, kind, "firstFinancialYear", "updatedAt") VALUES (gen_random_uuid(), pg_temp.u('9004'), 'L2', '{"en":"L","gu":"લ"}', 'LEGACY', '2026-27', now())$q$, 'only by the v0.4 migration');
SELECT pg_temp.must_fail('D12: the LEGACY account takes no new entries',
  $q$INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", description, amount, "paymentDate", "updatedAt")
     SELECT gen_random_uuid(), pg_temp.u('4'), '2026-27', pg_temp.cat('OTHER'), id, '{"en":"x"}', 10, '2026-06-01', now() FROM fund_accounts WHERE kind = 'LEGACY'$q$, 'FUND_ACCOUNT_NOT_USABLE');
SELECT pg_temp.probe('D12: a migrated LEGACY release can still be reversed (and is exempt from D10)',
  $q$INSERT INTO fund_releases (id, "gramPanchayatId", "allocationId", "fundAccountId", "installmentNumber", amount, "releasedOn", "receivedOn", "entryType", "reversalOfId", "correctionReason", "postingStatus", "postedAt", "postedById", "updatedAt")
     SELECT gen_random_uuid(), "gramPanchayatId", "allocationId", "fundAccountId", "installmentNumber", amount, "releasedOn", "receivedOn", 'REVERSAL', id, 'Audit', 'POSTED', now(), pg_temp.u('11'), now() FROM fund_releases WHERE "gramPanchayatId" = pg_temp.u('4')$q$);
SELECT pg_temp.must_fail('dedicated source account refuses another source''s grant',
  $q$INSERT INTO fund_releases (id, "gramPanchayatId", "allocationId", "fundAccountId", "installmentNumber", amount, "releasedOn", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), pg_temp.u('e002'), pg_temp.u('a001'), 9, 10, '2026-06-01', now())$q$, 'FUND_ACCOUNT_DEDICATED');
SELECT pg_temp.must_fail('transfers with a source account stay within that source',
  $q$SELECT pg_temp.transfer('f303', 'a003', 'a001', 10, '2026-06-30')$q$, 'FUND_ACCOUNT_DEDICATED');
SELECT pg_temp.must_fail('no entry before the account''s first financial year',
  $q$SELECT pg_temp.expense('f241', 'a003', 'OTHER', 'c003', NULL, NULL, 10, '2026-03-31', 'DRAFT')$q$, 'FUND_ACCOUNT_NOT_USABLE');
SELECT pg_temp.must_pass('a new account without an opening balance',
  $q$INSERT INTO fund_accounts (id, "gramPanchayatId", code, name, kind, "bankName", "firstFinancialYear", "updatedAt") VALUES (pg_temp.u('a006'), pg_temp.u('9004'), 'NEW', '{"en":"New","gu":"નવું"}', 'BANK', 'SBI', '2026-27', now())$q$);
SELECT pg_temp.must_fail('nothing can be posted into it before its opening balance',
  $q$SELECT pg_temp.receipt('f112', 'a006', 'c003', NULL, 10, '2026-06-01')$q$, 'OPENING_BALANCE_REQUIRED');
SELECT pg_temp.must_fail('an account with money cannot be closed',
  $q$UPDATE fund_accounts SET status = 'CLOSED', "closedOn" = '2026-06-30', "closeReason" = 'x' WHERE id = pg_temp.u('a001')$q$, 'FUND_ACCOUNT_NOT_EMPTY');
SELECT pg_temp.must_fail('a used account keeps its dedication',
  $q$UPDATE fund_accounts SET "fundSourceId" = NULL WHERE id = pg_temp.u('a001')$q$, 'FUND_ACCOUNT_IN_USE');
SELECT pg_temp.must_fail('accounts are never deleted', $q$DELETE FROM fund_accounts WHERE id = pg_temp.u('a001')$q$, 'FUND_ACCOUNT_IN_USE');
SELECT pg_temp.must_fail('a full account number is never stored', $q$UPDATE fund_accounts SET "accountNumberLast4" = '12AB' WHERE id = pg_temp.u('a003')$q$, 'last4_check');
-- Publication of a posted entry after its account was closed (review fix 1).
SELECT pg_temp.must_pass('a temporary cash account: opening 0, receipt, transfer out, close',
  $q$INSERT INTO fund_accounts (id, "gramPanchayatId", code, name, kind, "firstFinancialYear", "updatedAt") VALUES (pg_temp.u('a005'), pg_temp.u('9004'), 'CAMP', '{"en":"Camp cash","gu":"કેમ્પ રોકડ"}', 'CASH', '2026-27', now());
     INSERT INTO fund_account_opening_balances (id, "gramPanchayatId", "fundAccountId", "financialYear", kind, amount, reason, "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (pg_temp.u('b005'), pg_temp.u('9004'), pg_temp.u('a005'), '2026-27', 'INITIAL', 0, 'New cash book', 'POSTED', now(), pg_temp.u('11'), now());
     SELECT pg_temp.receipt('f113', 'a005', 'c003', NULL, 1000, '2026-06-20');
     SELECT pg_temp.transfer('f304', 'a005', 'a003', 1000, '2026-06-21');
     UPDATE fund_accounts SET status = 'CLOSED', "closedOn" = '2026-06-30', "closeReason" = 'Camp over' WHERE id = pg_temp.u('a005')$q$);
SELECT pg_temp.must_pass('a closed account''s posted receipt can still be published and unpublished',
  $q$UPDATE revenue_receipts SET "publicationStatus" = 'PUBLISHED', "publishedAt" = now() WHERE id = pg_temp.u('f113');
     UPDATE revenue_receipts SET "publicationStatus" = 'UNPUBLISHED', "publishedAt" = NULL WHERE id = pg_temp.u('f113')$q$);
SELECT pg_temp.must_fail('a closed account takes no new entries',
  $q$SELECT pg_temp.receipt('f114', 'a005', 'c003', NULL, 10, '2026-07-01')$q$, 'FUND_ACCOUNT_NOT_USABLE');
SELECT pg_temp.must_fail('INITIAL corrections are new versions, not a second INITIAL',
  $q$INSERT INTO fund_account_opening_balances (id, "gramPanchayatId", "fundAccountId", "financialYear", kind, amount, reason, "evidenceFileId", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), pg_temp.u('a004'), '2026-27', 'INITIAL', 40000, 'x', pg_temp.u('31'), now())$q$, 'already has an INITIAL');
-- A3 pays 35,500 on 28 May before any money reaches it: its opening cannot drop below 35,500 (D10).
SELECT pg_temp.must_fail('lowering an opening balance may not overdraw a later day (D10)',
  $q$INSERT INTO fund_account_opening_balances (id, "gramPanchayatId", "fundAccountId", "financialYear", kind, version, "supersedesId", amount, reason, "evidenceFileId", "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), pg_temp.u('a003'), '2026-27', 'INITIAL', 2, pg_temp.u('b003'), 35499.99, 'Audit', pg_temp.u('31'), 'POSTED', now(), pg_temp.u('11'), now())$q$, 'ACCOUNT_BALANCE_INSUFFICIENT');
SELECT pg_temp.probe('an opening of exactly 35,500 is accepted (balance reaches 0 on 28 May)',
  $q$INSERT INTO fund_account_opening_balances (id, "gramPanchayatId", "fundAccountId", "financialYear", kind, version, "supersedesId", amount, reason, "evidenceFileId", "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), pg_temp.u('a003'), '2026-27', 'INITIAL', 2, pg_temp.u('b003'), 35500, 'Audit', pg_temp.u('31'), 'POSTED', now(), pg_temp.u('11'), now())$q$);

-- ===== Sanctions ================================================================================================
SELECT pg_temp.must_fail('releases may not exceed the sanction',
  $q$SELECT pg_temp.release('f005', 'e002', 'a002', 2, 120000.01, '2026-06-20')$q$, 'RELEASE_EXCEEDS_SANCTION');
SELECT pg_temp.must_pass('a draft sanction',
  $q$INSERT INTO fund_allocations (id, "gramPanchayatId", "financialYear", "fundSourceId", "sanctionedAmount", "updatedAt") VALUES (pg_temp.u('e005'), pg_temp.u('9004'), '2026-27', pg_temp.u('60'), 5000, now())$q$);
SELECT pg_temp.must_fail('no release can be posted against an unposted sanction',
  $q$SELECT pg_temp.release('f006', 'e005', 'a001', 1, 100, '2026-06-20')$q$, 'ALLOCATION_NOT_POSTED');
SELECT pg_temp.must_fail('a sanction with released money cannot be reversed',
  $q$INSERT INTO fund_allocations (id, "gramPanchayatId", "financialYear", "fundSourceId", "sanctionedAmount", "entryType", "reversalOfId", "correctionReason", "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), '2026-27', pg_temp.u('60'), 2400000, 'REVERSAL', pg_temp.u('e001'), 'x', 'POSTED', now(), pg_temp.u('11'), now())$q$, 'RELEASE_EXCEEDS_SANCTION');
SELECT pg_temp.must_pass('the draft sanction is deleted', $q$DELETE FROM fund_allocations WHERE id = pg_temp.u('e005')$q$);

-- ===== D4: categories ===========================================================================================
SELECT pg_temp.must_pass('D4: a Gujarat category, then deactivated',
  $q$INSERT INTO expense_categories (id, code, "stateId", name, "sortOrder", "updatedAt") VALUES (pg_temp.u('9301'), 'PANCHAYAT_BHAVAN', pg_temp.u('1'), '{"en":"Panchayat building","gu":"પંચાયત ભવન"}', 200, now());
     UPDATE expense_categories SET "isActive" = false, "deactivatedAt" = now() WHERE id = pg_temp.u('9301')$q$);
SELECT pg_temp.must_fail('D4: a deactivated category cannot be used for new expenses',
  $q$SELECT pg_temp.expense('f250', 'a003', 'PANCHAYAT_BHAVAN', 'c003', NULL, NULL, 10, '2026-06-20', 'DRAFT')$q$, 'CATEGORY_INACTIVE');
SELECT pg_temp.must_fail('D4: a state category cannot reuse a platform code',
  $q$INSERT INTO expense_categories (id, code, "stateId", name, "updatedAt") VALUES (gen_random_uuid(), 'DRAINAGE', pg_temp.u('1'), '{"en":"D","gu":"ડ"}', now())$q$, 'reuse the platform code');
SELECT pg_temp.must_fail('D4: categories are never deleted', $q$DELETE FROM expense_categories WHERE code = 'ROAD_CONSTRUCTION'$q$, 'CATEGORY_IN_USE');
SELECT pg_temp.must_fail('D4: English and Gujarati names are required',
  $q$INSERT INTO expense_categories (id, code, name, "updatedAt") VALUES (gen_random_uuid(), 'ONLY_EN', '{"en":"Only English"}', now())$q$, 'name_l10n_check');

-- ===== Rollup, D7 limits, audit ==================================================================================
SELECT pg_temp.must_fail('the rollup cannot be written directly',
  $q$UPDATE finance_daily_totals SET "postedAmount" = 0 WHERE "gramPanchayatId" = pg_temp.u('9004')$q$, 'derived data');
SELECT pg_temp.must_pass('D7: a Talati of Golden GP limited to the 15th FC account',
  $q$INSERT INTO role_assignments (id, "userId", role, "scopeLevel", "gramPanchayatId", "scopeKey", "grantedById")
     VALUES (pg_temp.u('9201'), pg_temp.u('11'), 'TALATI', 'PANCHAYAT', pg_temp.u('9004'), 'PANCHAYAT:' || pg_temp.u('9004'), pg_temp.u('12'));
     INSERT INTO role_assignment_fund_accounts ("roleAssignmentId", "fundAccountId", "gramPanchayatId") VALUES (pg_temp.u('9201'), pg_temp.u('a001'), pg_temp.u('9004'))$q$);
SELECT pg_temp.must_fail('D7: an account of another Panchayat cannot be granted',
  $q$INSERT INTO role_assignment_fund_accounts ("roleAssignmentId", "fundAccountId", "gramPanchayatId")
     SELECT pg_temp.u('9201'), id, "gramPanchayatId" FROM fund_accounts WHERE kind = 'LEGACY'$q$, 'foreign key');
SELECT pg_temp.eq('D7: finance changes are audited with the actor',
  (SELECT count(*) > 0 FROM audit_logs WHERE "entityType" = 'expenses' AND "actorId" = pg_temp.u('11') AND "entityId" = pg_temp.u('f201')::text), true);

-- ===== D3: year closing, carry-forward, correction after closing =================================================
SELECT pg_temp.must_fail('D3: a year with pending entries cannot be closed',
  $q$INSERT INTO financial_year_closings (id, "gramPanchayatId", "financialYear", "openingTotal", "incomeTotal", "expenseTotal", "closingTotal", "postingStatus", "postedAt", "postedById", "updatedAt")
     SELECT gen_random_uuid(), pg_temp.u('9004'), '2026-27', t.opening, t.income, t.expense, t.opening + t.income - t.expense, 'POSTED', now(), pg_temp.u('11'), now()
       FROM financial_year_totals(pg_temp.u('9004'), '2026-27') t$q$, 'YEAR_CLOSING_BLOCKED');
SELECT pg_temp.must_pass('D3: the pending expense is withdrawn', $q$DELETE FROM expenses WHERE id = pg_temp.u('f209')$q$);
SELECT pg_temp.must_fail('D3: stored totals must equal the ledger',
  $q$INSERT INTO financial_year_closings (id, "gramPanchayatId", "financialYear", "openingTotal", "incomeTotal", "expenseTotal", "closingTotal", "postingStatus", "postedAt", "postedById", "updatedAt")
     SELECT gen_random_uuid(), pg_temp.u('9004'), '2026-27', t.opening, t.income + 1, t.expense, t.opening + t.income + 1 - t.expense, 'POSTED', now(), pg_temp.u('11'), now()
       FROM financial_year_totals(pg_temp.u('9004'), '2026-27') t$q$, 'YEAR_CLOSING_MISMATCH');
SELECT pg_temp.must_pass('D3: close 2026-27 (v1)',
  $q$INSERT INTO financial_year_closings (id, "gramPanchayatId", "financialYear", "openingTotal", "incomeTotal", "expenseTotal", "closingTotal", "postingStatus", "postedAt", "postedById", "updatedAt")
     SELECT pg_temp.u('c701'), pg_temp.u('9004'), '2026-27', t.opening, t.income, t.expense, t.opening + t.income - t.expense, 'POSTED', now(), pg_temp.u('11'), now()
       FROM financial_year_totals(pg_temp.u('9004'), '2026-27') t$q$);
SELECT pg_temp.eq('D3: one CARRY_FORWARD for 2027-28 per account, each equal to the computed balance',
  (SELECT count(*) || '/' || count(*) FILTER (WHERE amount = fund_account_opening("fundAccountId", '2027-28'))
     FROM fund_account_opening_balances WHERE "closingId" = pg_temp.u('c701') AND "financialYear" = '2027-28' AND kind = 'CARRY_FORWARD'), '6/6');
SELECT pg_temp.eq('D3 / R7: carry-forwards of the golden accounts',
  (SELECT string_agg(a.code || '=' || o.amount, ',' ORDER BY a.code) FROM fund_account_opening_balances o JOIN fund_accounts a ON a.id = o."fundAccountId"
    WHERE o."closingId" = pg_temp.u('c701') AND a.code IN ('15FC-TIED', 'SBM-G', 'CASH')), '15FC-TIED=1570000.00,CASH=87750.00,SBM-G=430500.00');
SELECT pg_temp.eq('R7: closing total = sum of carry-forwards',
  (SELECT "closingTotal" FROM financial_year_closings WHERE id = pg_temp.u('c701')),
  (SELECT sum(amount) FROM fund_account_opening_balances WHERE "closingId" = pg_temp.u('c701')));
SELECT pg_temp.eq('D3: the closing is current', financial_year_closing_is_current(pg_temp.u('c701')), true);
SELECT pg_temp.must_fail('D3: no new ORIGINAL entry in a closed year',
  $q$SELECT pg_temp.expense('f260', 'a003', 'OTHER', 'c003', NULL, NULL, 10, '2026-06-25')$q$, 'FINANCIAL_YEAR_CLOSED');
SELECT pg_temp.must_fail('D3: a new account cannot start in a closed year',
  $q$INSERT INTO fund_accounts (id, "gramPanchayatId", code, name, kind, "bankName", "firstFinancialYear", "updatedAt") VALUES (gen_random_uuid(), pg_temp.u('9004'), 'LATE', '{"en":"Late","gu":"મોડું"}', 'BANK', 'SBI', '2026-27', now())$q$, 'FINANCIAL_YEAR_CLOSED');
SELECT pg_temp.must_fail('D3: carry-forwards are written only by a closing',
  $q$INSERT INTO fund_account_opening_balances (id, "gramPanchayatId", "fundAccountId", "financialYear", kind, version, "closingId", amount, "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), pg_temp.u('a003'), '2027-28', 'CARRY_FORWARD', 9, pg_temp.u('c701'), 1, now())$q$, 'only by posting a year closing');
SELECT pg_temp.must_fail('D3: a transfer in a closed year must be an adjustment',
  $q$SELECT pg_temp.transfer('f305', 'a003', 'a004', 100, '2026-06-25')$q$, 'FINANCIAL_YEAR_CLOSED');
SELECT pg_temp.probe('D3: a transfer ADJUSTMENT with evidence is accepted in a closed year',
  $q$INSERT INTO fund_transfers (id, "gramPanchayatId", "fromFundAccountId", "toFundAccountId", amount, "transferredOn", "financialYear", "documentFileId", "entryType", "correctionReason", "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (gen_random_uuid(), pg_temp.u('9004'), pg_temp.u('a003'), pg_temp.u('a004'), 100, '2026-06-25', '2026-27', pg_temp.u('31'), 'ADJUSTMENT', 'Re-entry', 'POSTED', now(), pg_temp.u('11'), now())$q$);
-- DESIGN.md §5.6: E5 was 12,520, not 12,250 -> reversal + adjustment in the closed year.
SELECT pg_temp.must_pass('D3: reverse E5 in the closed year', $q$SELECT pg_temp.reverse_expense('f215', 'f205')$q$);
SELECT pg_temp.must_pass('D3: adjustment E5A 12,520 with the bill',
  $q$INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "fundAccountId", "fundSourceId", description, amount, "paymentDate", "billFileId", "entryType", "correctionReason", "postingStatus", "postedAt", "postedById", "updatedAt")
     VALUES (pg_temp.u('f255'), pg_temp.u('9004'), '2026-27', pg_temp.cat('MAINTENANCE'), pg_temp.u('a004'), pg_temp.u('c003'), '{"en":"Maintenance (corrected)","gu":"જાળવણી (સુધારેલ)"}', 12520, '2026-06-02', pg_temp.u('31'), 'ADJUSTMENT', 'Audit: bill was 12,520', 'POSTED', now(), pg_temp.u('11'), now())$q$);
SELECT pg_temp.eq('D3: the closing is now out of date', financial_year_closing_is_current(pg_temp.u('c701')), false);
SELECT pg_temp.must_pass('D3: re-close 2026-27 (v2, with reason)',
  $q$INSERT INTO financial_year_closings (id, "gramPanchayatId", "financialYear", version, "supersedesId", reason, "openingTotal", "incomeTotal", "expenseTotal", "closingTotal", "postingStatus", "postedAt", "postedById", "updatedAt")
     SELECT pg_temp.u('c702'), pg_temp.u('9004'), '2026-27', 2, pg_temp.u('c701'), 'Audit correction of E5', t.opening, t.income, t.expense, t.opening + t.income - t.expense, 'POSTED', now(), pg_temp.u('11'), now()
       FROM financial_year_totals(pg_temp.u('9004'), '2026-27') t$q$);
SELECT pg_temp.eq('D3: v2 expenses are 270.00 higher than v1; both versions kept',
  (SELECT (SELECT "expenseTotal" FROM financial_year_closings WHERE id = pg_temp.u('c702')) - (SELECT "expenseTotal" FROM financial_year_closings WHERE id = pg_temp.u('c701'))), 270.00::numeric);
SELECT pg_temp.eq('D3: cash carry-forward v2 87,480 supersedes v1 87,750',
  (SELECT string_agg(o.version || ':' || o.amount || ':' || (o."supersedesId" IS NOT NULL), ',' ORDER BY o.version)
     FROM fund_account_opening_balances o WHERE o."fundAccountId" = pg_temp.u('a004') AND o."financialYear" = '2027-28'), '1:87750.00:false,2:87480.00:true');
SELECT pg_temp.eq('D3: the new closing is current', financial_year_closing_is_current(pg_temp.u('c702')), true);
SELECT pg_temp.must_fail('D3: a posted closing cannot be edited',
  $q$UPDATE financial_year_closings SET reason = 'x' WHERE id = pg_temp.u('c701')$q$, 'ENTRY_POSTED_IMMUTABLE');

-- ===== Final reconciliation after every scenario above ============================================================
SELECT pg_temp.eq('R8: rollup = ledger view for every Panchayat after all scenarios', (SELECT count(*) FROM finance_rollup_differences()), 0::bigint);
SELECT pg_temp.eq('R1: Panchayat closing (v2) = sum of account carry-forwards',
  (SELECT "closingTotal" FROM financial_year_closings WHERE id = pg_temp.u('c702')),
  (SELECT sum(fund_account_opening(id, '2027-28')) FROM fund_accounts WHERE "gramPanchayatId" = pg_temp.u('9004')));
SELECT pg_temp.eq('audit chain intact after all finance changes', (SELECT audit_logs_verify_chain()), NULL::bigint);
