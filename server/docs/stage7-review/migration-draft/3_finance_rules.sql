-- DRAFT for review: NOT applied, NOT in prisma/migrations. Target: 20261215000002_finance_rules/migration.sql
-- v0.4 Stage 7 finance, part 3 of 3: CHECKs, guards, posting rules, ledger view, rollup, role defaults, audit.
-- Prisma does not introspect CHECKs, triggers, functions or views, so none of this causes schema drift.
--
-- Rule messages raised from triggers start with a stable code ("SCHEME_FUNDS_EXCEEDED: ...") that the API maps
-- to the error code of the same name (DESIGN.md §6.4). All use ERRCODE check_violation (23514).

-- ===== 1. Status and shape CHECKs ==========================================================================

-- 1.1 POSTED is finance-only: no content table may hold it.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.table_name FROM information_schema.columns c
             JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
            WHERE c.table_schema = current_schema() AND c.column_name = 'contentStatus' AND t.table_type = 'BASE TABLE' LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("contentStatus" <> ''POSTED'')',
                   r.table_name, r.table_name || '_content_status_not_posted_check');
  END LOOP;
END $$;

-- 1.2 Posting / publication shape on every posted record type (D1).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses', 'fund_transfers',
                           'fund_account_opening_balances', 'financial_year_closings'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("postingStatus" IN (''DRAFT'', ''SUBMITTED'', ''VERIFIED'', ''APPROVED'', ''POSTED''))',
                   t, t || '_posting_status_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (("postingStatus" = ''POSTED'') = ("postedAt" IS NOT NULL))',
                   t, t || '_posted_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (("publicationStatus" = ''PUBLISHED'') = ("publishedAt" IS NOT NULL) '
                   'AND ("publicationStatus" = ''UNPUBLISHED'' OR "postingStatus" = ''POSTED''))',
                   t, t || '_publication_check');
  END LOOP;
END $$;

-- 1.3 Financial-year format everywhere it is stored.
DO $$
DECLARE r record;
BEGIN
  -- fund_allocations, expenses (v0.1) and revenue_receipts (v0.2) already have *_fy_check.
  FOR r IN SELECT * FROM (VALUES ('fund_transfers', 'financialYear'), ('fund_account_opening_balances', 'financialYear'),
                                 ('financial_year_closings', 'financialYear'), ('fund_accounts', 'firstFinancialYear'),
                                 ('finance_daily_totals', 'financialYear')) v(t, c) LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%I ~ ''^\d{4}-\d{2}$'' AND right(%I, 2)::int = (left(%I, 4)::int + 1) %% 100)',
                   r.t, r.t || '_' || r.c || '_format_check', r.c, r.c, r.c);
  END LOOP;
END $$;

-- 1.4 Cash-basis dates (D2, D9, G5): the FY is the Indian FY of the date the money moved.
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_fy_date_check" CHECK ("financialYear" = indian_fy("paymentDate"));
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_fy_date_check" CHECK ("financialYear" = indian_fy("receivedOn"));
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_received_check" CHECK ("receivedOn" >= "periodStart");
ALTER TABLE "fund_releases" ADD CONSTRAINT "fund_releases_posted_received_check"
  CHECK ("postingStatus" <> 'POSTED' OR "receivedOn" IS NOT NULL);
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_fy_date_check" CHECK ("financialYear" = indian_fy("transferredOn"));
ALTER TABLE "finance_daily_totals" ADD CONSTRAINT "finance_daily_totals_fy_date_check" CHECK ("financialYear" = indian_fy("entryDate"));

-- 1.5 Corrections. REVERSAL <=> reversalOfId and a reason (v0.2 CHECKs, unchanged) also cover ADJUSTMENT's reason.
-- ADJUSTMENT needs evidence. Sanctions are corrected by reversal only (they are not cash and have no closed-year
-- rule). A transfer may be an ADJUSTMENT so a reversed transfer in a closed year can be re-entered.
ALTER TABLE "fund_releases"    ADD CONSTRAINT "fund_releases_adjustment_check"    CHECK ("entryType" <> 'ADJUSTMENT' OR "documentFileId" IS NOT NULL);
ALTER TABLE "revenue_receipts" ADD CONSTRAINT "revenue_receipts_adjustment_check" CHECK ("entryType" <> 'ADJUSTMENT' OR "documentFileId" IS NOT NULL);
ALTER TABLE "expenses"         ADD CONSTRAINT "expenses_adjustment_check"         CHECK ("entryType" <> 'ADJUSTMENT' OR "billFileId" IS NOT NULL);
ALTER TABLE "fund_allocations" ADD CONSTRAINT "fund_allocations_no_adjustment_check" CHECK ("entryType" <> 'ADJUSTMENT');
ALTER TABLE "fund_transfers"   ADD CONSTRAINT "fund_transfers_adjustment_check"   CHECK ("entryType" <> 'ADJUSTMENT' OR "documentFileId" IS NOT NULL);
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_reversal_link_check" CHECK (("entryType" = 'REVERSAL') = ("reversalOfId" IS NOT NULL));
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_reversal_reason_check" CHECK ("entryType" = 'ORIGINAL' OR "correctionReason" IS NOT NULL);
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_amount_check" CHECK ("amount" > 0);
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_accounts_check" CHECK ("fromFundAccountId" <> "toFundAccountId");

-- 1.6 Fund accounts (G1, D7).
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$');
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_name_l10n_check" CHECK (localized_text_is_valid("name") AND "name" ? 'en' AND "name" ? 'gu');
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_last4_check" CHECK ("accountNumberLast4" IS NULL OR "accountNumberLast4" ~ '^[0-9]{4}$');
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_kind_check"
  CHECK ("kind" NOT IN ('CASH', 'LEGACY') OR ("bankName" IS NULL AND "accountNumberLast4" IS NULL));
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_status_check"
  CHECK (("status" = 'CLOSED') = ("closedOn" IS NOT NULL AND "closeReason" IS NOT NULL));
ALTER TABLE "fund_accounts" ADD CONSTRAINT "fund_accounts_dates_check" CHECK ("closedOn" IS NULL OR "openedOn" IS NULL OR "closedOn" >= "openedOn");
CREATE TRIGGER "fund_accounts_l10n_languages" BEFORE INSERT OR UPDATE ON "fund_accounts"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('name');

-- 1.7 Opening balances and year closings (D3).
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "opening_balances_amount_check" CHECK ("amount" >= 0);
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "opening_balances_kind_check"
  CHECK (("kind" = 'CARRY_FORWARD') = ("closingId" IS NOT NULL));
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "opening_balances_version_check"
  CHECK ("version" >= 1 AND ("kind" = 'CARRY_FORWARD' OR ("version" = 1) = ("supersedesId" IS NULL)));
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "opening_balances_reason_check"
  CHECK (("kind" = 'CARRY_FORWARD' AND "version" = 1) OR "reason" IS NOT NULL);
ALTER TABLE "fund_account_opening_balances" ADD CONSTRAINT "opening_balances_evidence_check"
  CHECK ("kind" = 'CARRY_FORWARD' OR "amount" = 0 OR "evidenceFileId" IS NOT NULL);
ALTER TABLE "financial_year_closings" ADD CONSTRAINT "year_closings_version_check"
  CHECK ("version" >= 1 AND ("version" = 1) = ("supersedesId" IS NULL) AND ("version" = 1 OR "reason" IS NOT NULL));
ALTER TABLE "financial_year_closings" ADD CONSTRAINT "year_closings_arithmetic_check"
  CHECK ("closingTotal" = "openingTotal" + "incomeTotal" - "expenseTotal");

-- 1.8 Expense categories (D4).
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_code_check" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,47}$');
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_name_l10n_check"
  CHECK (localized_text_is_valid("name") AND "name" ? 'en' AND "name" ? 'gu');
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_description_l10n_check" CHECK (localized_text_is_valid("description"));
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_active_check" CHECK ("isActive" = ("deactivatedAt" IS NULL));
CREATE TRIGGER "expense_categories_l10n_languages" BEFORE INSERT OR UPDATE ON "expense_categories"
  FOR EACH ROW EXECUTE FUNCTION enforce_registered_languages('name', 'description');

CREATE FUNCTION expense_categories_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CATEGORY_IN_USE: expense categories are never deleted; deactivate instead' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."stateId" IS NOT NULL AND EXISTS (SELECT 1 FROM expense_categories c WHERE c."stateId" IS NULL AND c.code = NEW.code) THEN
    RAISE EXCEPTION 'A state category may not reuse the platform code %', NEW.code USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.code <> OLD.code OR NEW."stateId" IS DISTINCT FROM OLD."stateId")
     AND EXISTS (SELECT 1 FROM expenses e WHERE e."categoryId" = OLD.id) THEN
    RAISE EXCEPTION 'CATEGORY_IN_USE: code and state of a category in use cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "expense_categories_guard" BEFORE INSERT OR UPDATE OR DELETE ON "expense_categories"
  FOR EACH ROW EXECUTE FUNCTION expense_categories_guard();

-- 1.9 Fund-account limits only on Panchayat-scope assignments (composite FK already forces the same Panchayat).
CREATE FUNCTION role_assignment_fund_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.id = NEW."roleAssignmentId"
                  AND ra."scopeLevel" = 'PANCHAYAT' AND ra."revokedAt" IS NULL) THEN
    RAISE EXCEPTION 'Fund-account limits apply only to active PANCHAYAT-scope role assignments' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "role_assignment_fund_accounts_guard" BEFORE INSERT OR UPDATE ON "role_assignment_fund_accounts"
  FOR EACH ROW EXECUTE FUNCTION role_assignment_fund_accounts_guard();

-- ===== 2. Ledger view: the one definition of "a ledger line" ==================================================
-- POSTED entries only. Sign: amount is the net within its direction (a REVERSAL is negative). Transfers produce two
-- lines. A transfer line, and an opening balance, belong to the fund source / scheme the account is dedicated to.
-- Used by the rollup trigger (so the rollup and the view can never define a line differently), by drill-down lists
-- and by the nightly reconciliation.
CREATE VIEW "finance_ledger_entries" AS
SELECT 'GRANT_RELEASE'::"LedgerSourceKind" AS "sourceKind", r.id AS "entryId", r."gramPanchayatId",
       r."receivedOn" AS "entryDate", indian_fy(r."receivedOn") AS "financialYear", 'INCOME'::"LedgerDirection" AS direction,
       r."fundAccountId", a."fundSourceId", a."schemeId", NULL::uuid AS "categoryId", NULL::uuid AS "projectId",
       r."entryType", CASE WHEN r."entryType" = 'REVERSAL' THEN -r.amount ELSE r.amount END AS amount,
       r."publicationStatus", r."postedAt"
  FROM fund_releases r JOIN fund_allocations a ON a.id = r."allocationId"
 WHERE r."postingStatus" = 'POSTED'
UNION ALL
SELECT 'OWN_REVENUE', v.id, v."gramPanchayatId", v."receivedOn", v."financialYear", 'INCOME',
       v."fundAccountId", v."fundSourceId", v."schemeId", NULL, NULL,
       v."entryType", CASE WHEN v."entryType" = 'REVERSAL' THEN -v.amount ELSE v.amount END,
       v."publicationStatus", v."postedAt"
  FROM revenue_receipts v
 WHERE v."postingStatus" = 'POSTED'
UNION ALL
SELECT 'EXPENSE', e.id, e."gramPanchayatId", e."paymentDate", e."financialYear", 'EXPENSE',
       e."fundAccountId", e."fundSourceId", e."schemeId", e."categoryId", e."projectId",
       e."entryType", CASE WHEN e."entryType" = 'REVERSAL' THEN -e.amount ELSE e.amount END,
       e."publicationStatus", e."postedAt"
  FROM expenses e
 WHERE e."postingStatus" = 'POSTED'
UNION ALL
SELECT 'FUND_TRANSFER', t.id, t."gramPanchayatId", t."transferredOn", t."financialYear", d.direction,
       acc.id, acc."fundSourceId", acc."schemeId", NULL, NULL,
       t."entryType", CASE WHEN t."entryType" = 'REVERSAL' THEN -t.amount ELSE t.amount END,
       t."publicationStatus", t."postedAt"
  FROM fund_transfers t
 CROSS JOIN LATERAL (VALUES ('TRANSFER_OUT'::"LedgerDirection", t."fromFundAccountId"),
                            ('TRANSFER_IN'::"LedgerDirection", t."toFundAccountId")) d(direction, account_id)
  JOIN fund_accounts acc ON acc.id = d.account_id
 WHERE t."postingStatus" = 'POSTED';

-- ===== 3. Rollup maintenance =================================================================================

-- finance_daily_totals is derived only: changed exclusively through finance_rollup_apply (or the reconciliation
-- repair, which uses the same function).
CREATE FUNCTION finance_daily_totals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.finance_rollup', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'finance_daily_totals is derived data and cannot be changed directly' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "finance_daily_totals_guard" BEFORE INSERT OR UPDATE OR DELETE ON "finance_daily_totals"
  FOR EACH ROW EXECUTE FUNCTION finance_daily_totals_guard();

-- Adds the ledger lines of one entry to the rollup. posted_sign / published_sign are 1, 0 or -1.
CREATE FUNCTION finance_rollup_apply(kind "LedgerSourceKind", entry uuid, posted_sign int, published_sign int)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.finance_rollup', 'on', true);
  INSERT INTO finance_daily_totals AS t
    ("gramPanchayatId", "entryDate", "financialYear", direction, "sourceKind", "fundAccountId", "fundSourceId",
     "schemeId", "categoryId", "projectId", "dimensionKey",
     "postedAmount", "postedEntryCount", "postedReversalCount",
     "publishedAmount", "publishedEntryCount", "publishedReversalCount", "updatedAt")
  SELECT l."gramPanchayatId", l."entryDate", l."financialYear", l.direction, l."sourceKind", l."fundAccountId",
         l."fundSourceId", l."schemeId", l."categoryId", l."projectId",
         md5(concat_ws('|', l.direction, l."sourceKind", l."fundAccountId", COALESCE(l."fundSourceId"::text, '-'),
                       COALESCE(l."schemeId"::text, '-'), COALESCE(l."categoryId"::text, '-'), COALESCE(l."projectId"::text, '-'))),
         posted_sign * l.amount,
         posted_sign * (l."entryType" <> 'REVERSAL')::int, posted_sign * (l."entryType" = 'REVERSAL')::int,
         published_sign * l.amount,
         published_sign * (l."entryType" <> 'REVERSAL')::int, published_sign * (l."entryType" = 'REVERSAL')::int,
         now()
    FROM finance_ledger_entries l
   WHERE l."sourceKind" = kind AND l."entryId" = entry
  ON CONFLICT ("gramPanchayatId", "entryDate", "dimensionKey") DO UPDATE SET
    "postedAmount"           = t."postedAmount" + EXCLUDED."postedAmount",
    "postedEntryCount"       = t."postedEntryCount" + EXCLUDED."postedEntryCount",
    "postedReversalCount"    = t."postedReversalCount" + EXCLUDED."postedReversalCount",
    "publishedAmount"        = t."publishedAmount" + EXCLUDED."publishedAmount",
    "publishedEntryCount"    = t."publishedEntryCount" + EXCLUDED."publishedEntryCount",
    "publishedReversalCount" = t."publishedReversalCount" + EXCLUDED."publishedReversalCount",
    "updatedAt"              = now();
  PERFORM set_config('app.finance_rollup', 'off', true);
END $$;

-- AFTER trigger on the four entry tables: posting adds the posted measures; publishing / unpublishing a posted
-- entry adds / removes the published measures. TG_ARGV[0] = LedgerSourceKind.
CREATE FUNCTION finance_rollup_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was_posted boolean := TG_OP = 'UPDATE' AND OLD."postingStatus" = 'POSTED';
  was_published boolean := TG_OP = 'UPDATE' AND OLD."publicationStatus" = 'PUBLISHED';
  posted_sign int := CASE WHEN NEW."postingStatus" = 'POSTED' AND NOT was_posted THEN 1 ELSE 0 END;
  published_sign int := (NEW."publicationStatus" = 'PUBLISHED')::int - was_published::int;
BEGIN
  IF posted_sign <> 0 OR published_sign <> 0 THEN
    PERFORM finance_rollup_apply(TG_ARGV[0]::"LedgerSourceKind", NEW.id, posted_sign, published_sign);
  END IF;
  RETURN NULL;
END $$;

-- ===== 4. Balance, scheme and year helpers ======================================================================

CREATE FUNCTION scheme_applies_to_panchayat(scheme uuid, gp uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM schemes s JOIN gram_panchayats g ON g.id = gp
     WHERE s.id = scheme AND s."deletedAt" IS NULL AND s."contentStatus" <> 'ARCHIVED'
       AND (s."stateId" IS NULL OR s."stateId" = g."stateId")
       AND (s."gramPanchayatId" IS NULL OR s."gramPanchayatId" = gp))
$$;

-- Current INITIAL opening balance of an account: the highest POSTED version (0 when none, e.g. LEGACY).
CREATE FUNCTION fund_account_initial_balance(acc uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT o.amount FROM fund_account_opening_balances o
                    WHERE o."fundAccountId" = acc AND o.kind = 'INITIAL' AND o."postingStatus" = 'POSTED'
                    ORDER BY o.version DESC LIMIT 1), 0)
$$;

-- Effect of a rollup row on an account balance.
CREATE FUNCTION finance_balance_effect(direction "LedgerDirection", amount numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN direction IN ('INCOME', 'TRANSFER_IN') THEN amount ELSE -amount END
$$;

-- Opening balance of an account for a FY (posted basis) = INITIAL + every posted line dated before 1 April of that FY.
-- Equal by construction to the CARRY_FORWARD record when the previous year's closing is current.
CREATE FUNCTION fund_account_opening(acc uuid, fy text) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN fy < a."firstFinancialYear" THEN 0::numeric ELSE
           fund_account_initial_balance(acc) + COALESCE((
             SELECT sum(finance_balance_effect(t.direction, t."postedAmount")) FROM finance_daily_totals t
              WHERE t."fundAccountId" = acc AND t."entryDate" < indian_fy_start(fy)), 0)
         END
    FROM fund_accounts a WHERE a.id = acc
$$;

-- Lowest balance the account has on any day from from_date onwards (posted basis), including from_date itself.
-- An outflow of X dated D is allowed only if this minimum minus X stays >= 0: no day after D may go negative.
CREATE FUNCTION fund_account_min_balance_from(acc uuid, from_date date) RETURNS numeric LANGUAGE sql STABLE AS $$
  WITH daily AS (
    SELECT t."entryDate" AS d, sum(finance_balance_effect(t.direction, t."postedAmount")) AS net
      FROM finance_daily_totals t WHERE t."fundAccountId" = acc GROUP BY t."entryDate"),
  running AS (SELECT d, sum(net) OVER (ORDER BY d) AS bal FROM daily)
  SELECT fund_account_initial_balance(acc) + LEAST(
           COALESCE((SELECT bal FROM running WHERE d < from_date ORDER BY d DESC LIMIT 1), 0),
           COALESCE((SELECT min(bal) FROM running WHERE d >= from_date), 'Infinity'::numeric))
$$;

-- Funds available to a scheme in a Panchayat (posted basis, cumulative across years, D5/D6):
--   INITIAL opening balances of accounts dedicated to the scheme + posted lines attributed to the scheme
--   (grant releases of its allocations, receipts tagged with it, transfers into / out of its dedicated accounts)
--   - posted expenses tagged with it. Sanctioned but unreleased money is never included.
CREATE FUNCTION scheme_available_funds(gp uuid, scheme uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT sum(fund_account_initial_balance(a.id)) FROM fund_accounts a
                    WHERE a."gramPanchayatId" = gp AND a."schemeId" = scheme), 0)
       + COALESCE((SELECT sum(finance_balance_effect(t.direction, t."postedAmount")) FROM finance_daily_totals t
                    WHERE t."gramPanchayatId" = gp AND t."schemeId" = scheme), 0)
$$;

CREATE FUNCTION finance_lock(VARIADIC keys text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE k text;
BEGIN
  -- Sorted, so two transactions that need the same locks take them in the same order (no deadlock).
  FOR k IN SELECT DISTINCT x FROM unnest(keys) x WHERE x IS NOT NULL ORDER BY x LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(k, 0));
  END LOOP;
END $$;

CREATE FUNCTION finance_assert_account(acc uuid, from_date date, outflow numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m numeric;
BEGIN
  IF outflow <= 0 OR (SELECT kind FROM fund_accounts WHERE id = acc) = 'LEGACY' THEN RETURN; END IF;
  m := fund_account_min_balance_from(acc, from_date);
  IF m - outflow < 0 THEN
    RAISE EXCEPTION 'ACCOUNT_BALANCE_INSUFFICIENT: account % would go below zero from % (lowest balance %, outflow %)',
      acc, from_date, m, outflow USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE FUNCTION finance_assert_scheme(gp uuid, scheme uuid, outflow numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE avail numeric;
BEGIN
  IF scheme IS NULL OR outflow <= 0 THEN RETURN; END IF;
  avail := scheme_available_funds(gp, scheme);
  IF avail - outflow < 0 THEN
    RAISE EXCEPTION 'SCHEME_FUNDS_EXCEEDED: scheme % has % available, requested %', scheme, avail, outflow
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE FUNCTION financial_year_is_closed(gp uuid, fy text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM financial_year_closings c
                  WHERE c."gramPanchayatId" = gp AND c."financialYear" = fy AND c."postingStatus" = 'POSTED')
$$;

-- An account may take a new (non-reversal) entry dated d: not LEGACY, ACTIVE, d inside its history, and (when
-- posting) its INITIAL opening balance posted.
CREATE FUNCTION finance_assert_account_usable(acc uuid, d date, posting boolean) RETURNS fund_accounts
LANGUAGE plpgsql AS $$
DECLARE a fund_accounts;
BEGIN
  SELECT * INTO a FROM fund_accounts WHERE id = acc;
  IF a.kind = 'LEGACY' THEN
    RAISE EXCEPTION 'FUND_ACCOUNT_NOT_USABLE: the LEGACY account takes no new entries' USING ERRCODE = 'check_violation';
  END IF;
  IF a.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'FUND_ACCOUNT_NOT_USABLE: account % is closed', a.code USING ERRCODE = 'check_violation';
  END IF;
  IF d IS NOT NULL AND d < indian_fy_start(a."firstFinancialYear") THEN
    RAISE EXCEPTION 'FUND_ACCOUNT_NOT_USABLE: % is before the first financial year (%) of account %', d, a."firstFinancialYear", a.code
      USING ERRCODE = 'check_violation';
  END IF;
  IF posting AND NOT EXISTS (SELECT 1 FROM fund_account_opening_balances o WHERE o."fundAccountId" = acc
                              AND o.kind = 'INITIAL' AND o."postingStatus" = 'POSTED') THEN
    RAISE EXCEPTION 'OPENING_BALANCE_REQUIRED: post the opening balance of account % first', a.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN a;
END $$;

-- ===== 5. Immutability of posted records (D1) ==================================================================
-- A POSTED row can never be deleted. The only change allowed is to its publication fields.
CREATE FUNCTION finance_block_posted_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."postingStatus" = 'POSTED' THEN
    IF TG_OP = 'DELETE'
       OR (to_jsonb(NEW) - ARRAY['publicationStatus', 'publishedAt', 'updatedAt'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['publicationStatus', 'publishedAt', 'updatedAt']) THEN
      RAISE EXCEPTION 'ENTRY_POSTED_IMMUTABLE: % % is posted and cannot be changed (%); record a reversal or adjustment',
        TG_TABLE_NAME, OLD.id, TG_OP USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses', 'fund_transfers',
                           'fund_account_opening_balances', 'financial_year_closings'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION finance_block_posted_change()',
                   t || '_posted_immutable', t);
  END LOOP;
END $$;

-- ===== 6. Reversals: an exact mirror of a POSTED entry ==========================================================
-- TG_ARGV = columns that must equal the original (amount, financial year, date and every dimension), so a
-- reversal cancels the original in every total, on the same day, in every breakdown.
CREATE OR REPLACE FUNCTION finance_check_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orig jsonb;
  cur jsonb := to_jsonb(NEW);
  col text;
BEGIN
  IF NEW."entryType" <> 'REVERSAL' THEN RETURN NEW; END IF;
  EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE t.id = $1', TG_TABLE_NAME) INTO orig USING NEW."reversalOfId";
  IF orig IS NULL OR orig ->> 'entryType' = 'REVERSAL' THEN
    RAISE EXCEPTION 'A reversal must reference an ORIGINAL or ADJUSTMENT % entry', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  IF orig ->> 'postingStatus' <> 'POSTED' THEN
    RAISE EXCEPTION 'Only a POSTED % entry can be reversed; edit or delete the draft instead', TG_TABLE_NAME
      USING ERRCODE = 'check_violation';
  END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF (orig -> col) IS DISTINCT FROM (cur -> col) THEN
      RAISE EXCEPTION 'REVERSAL_MISMATCH: a reversal must have the same % as the % entry it reverses', col, TG_TABLE_NAME
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER "fund_allocations_reversal" BEFORE INSERT OR UPDATE ON "fund_allocations" FOR EACH ROW
  EXECUTE FUNCTION finance_check_reversal('sanctionedAmount', 'financialYear', 'fundSourceId', 'schemeId');
CREATE TRIGGER "fund_releases_reversal" BEFORE INSERT OR UPDATE ON "fund_releases" FOR EACH ROW
  EXECUTE FUNCTION finance_check_reversal('amount', 'allocationId', 'fundAccountId', 'receivedOn');
CREATE TRIGGER "revenue_receipts_reversal" BEFORE INSERT OR UPDATE ON "revenue_receipts" FOR EACH ROW
  EXECUTE FUNCTION finance_check_reversal('amount', 'financialYear', 'receivedOn', 'fundAccountId', 'fundSourceId', 'schemeId', 'revenueType');
CREATE TRIGGER "expenses_reversal" BEFORE INSERT OR UPDATE ON "expenses" FOR EACH ROW
  EXECUTE FUNCTION finance_check_reversal('amount', 'financialYear', 'paymentDate', 'fundAccountId', 'fundSourceId', 'schemeId',
                                          'categoryId', 'projectId');
CREATE TRIGGER "fund_transfers_reversal" BEFORE INSERT OR UPDATE ON "fund_transfers" FOR EACH ROW
  EXECUTE FUNCTION finance_check_reversal('amount', 'financialYear', 'transferredOn', 'fromFundAccountId', 'toFundAccountId');

-- ===== 7. Entry rules: references while drafting, money rules at posting ========================================
-- BEFORE INSERT OR UPDATE. "posting" = this statement makes the row POSTED. Reversals skip reference checks (they
-- mirror a posted original, which may sit in a now-closed or LEGACY account) but never the money rules.

CREATE FUNCTION fund_allocations_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting boolean := NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED');
        released numeric;
BEGIN
  -- An already-posted row may only change its publication fields (checked by *_posted_immutable): nothing to re-check.
  IF NEW."postingStatus" = 'POSTED' AND NOT posting THEN RETURN NEW; END IF;
  IF NEW."entryType" <> 'REVERSAL' AND NEW."schemeId" IS NOT NULL
     AND NOT scheme_applies_to_panchayat(NEW."schemeId", NEW."gramPanchayatId") THEN
    RAISE EXCEPTION 'SCHEME_NOT_APPLICABLE: scheme % is inactive or not available in this Panchayat', NEW."schemeId"
      USING ERRCODE = 'check_violation';
  END IF;
  IF posting AND NEW."entryType" = 'REVERSAL' THEN
    PERFORM finance_lock('allocation:' || NEW."reversalOfId");
    SELECT COALESCE(sum(CASE WHEN r."entryType" = 'REVERSAL' THEN -r.amount ELSE r.amount END), 0) INTO released
      FROM fund_releases r WHERE r."allocationId" = NEW."reversalOfId" AND r."postingStatus" = 'POSTED';
    IF released > 0 THEN
      RAISE EXCEPTION 'RELEASE_EXCEEDS_SANCTION: reverse the % already released against this allocation first', released
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fund_releases_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting boolean := NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED');
        alloc fund_allocations; acc fund_accounts; released numeric; sanction numeric;
BEGIN
  -- An already-posted row may only change its publication fields (checked by *_posted_immutable): nothing to re-check.
  IF NEW."postingStatus" = 'POSTED' AND NOT posting THEN RETURN NEW; END IF;
  SELECT * INTO alloc FROM fund_allocations WHERE id = NEW."allocationId";
  IF NEW."entryType" <> 'REVERSAL' THEN
    acc := finance_assert_account_usable(NEW."fundAccountId", NEW."receivedOn", posting);
    IF acc."fundSourceId" IS NOT NULL AND acc."fundSourceId" <> alloc."fundSourceId"
       OR acc."schemeId" IS NOT NULL AND acc."schemeId" IS DISTINCT FROM alloc."schemeId" THEN
      RAISE EXCEPTION 'FUND_ACCOUNT_DEDICATED: account % holds only its own fund source / scheme', acc.code
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NOT posting THEN RETURN NEW; END IF;

  IF alloc."postingStatus" <> 'POSTED' THEN
    RAISE EXCEPTION 'ALLOCATION_NOT_POSTED: post the allocation before its releases' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."entryType" = 'ORIGINAL' AND financial_year_is_closed(NEW."gramPanchayatId", indian_fy(NEW."receivedOn")) THEN
    RAISE EXCEPTION 'FINANCIAL_YEAR_CLOSED: % is closed; only reversals and adjustments may be posted into it',
      indian_fy(NEW."receivedOn") USING ERRCODE = 'check_violation';
  END IF;
  PERFORM finance_lock('allocation:' || NEW."allocationId", 'account:' || NEW."fundAccountId",
                       'scheme:' || NEW."gramPanchayatId" || ':' || alloc."schemeId");
  IF NEW."entryType" <> 'REVERSAL' THEN
    SELECT COALESCE(sum(CASE WHEN r."entryType" = 'REVERSAL' THEN -r.amount ELSE r.amount END), 0) INTO released
      FROM fund_releases r WHERE r."allocationId" = NEW."allocationId" AND r."postingStatus" = 'POSTED';
    sanction := CASE WHEN EXISTS (SELECT 1 FROM fund_allocations x WHERE x."reversalOfId" = alloc.id AND x."postingStatus" = 'POSTED')
                     THEN 0 ELSE alloc."sanctionedAmount" END;
    IF released + NEW.amount > sanction THEN
      RAISE EXCEPTION 'RELEASE_EXCEEDS_SANCTION: releases would total % against a sanction of %', released + NEW.amount, sanction
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    -- Taking money back out: the account and the scheme must not go below zero.
    PERFORM finance_assert_account(NEW."fundAccountId", NEW."receivedOn", NEW.amount);
    PERFORM finance_assert_scheme(NEW."gramPanchayatId", alloc."schemeId", NEW.amount);
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION revenue_receipts_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting boolean := NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED');
        acc fund_accounts;
BEGIN
  -- An already-posted row may only change its publication fields (checked by *_posted_immutable): nothing to re-check.
  IF NEW."postingStatus" = 'POSTED' AND NOT posting THEN RETURN NEW; END IF;
  IF NEW."entryType" <> 'REVERSAL' THEN
    acc := finance_assert_account_usable(NEW."fundAccountId", NEW."receivedOn", posting);
    IF acc."fundSourceId" IS NOT NULL AND acc."fundSourceId" IS DISTINCT FROM NEW."fundSourceId"
       OR acc."schemeId" IS NOT NULL AND acc."schemeId" IS DISTINCT FROM NEW."schemeId" THEN
      RAISE EXCEPTION 'FUND_ACCOUNT_DEDICATED: account % holds only its own fund source / scheme', acc.code
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."schemeId" IS NOT NULL AND NOT scheme_applies_to_panchayat(NEW."schemeId", NEW."gramPanchayatId") THEN
      RAISE EXCEPTION 'SCHEME_NOT_APPLICABLE: scheme % is inactive or not available in this Panchayat', NEW."schemeId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NOT posting THEN RETURN NEW; END IF;

  IF NEW."entryType" = 'ORIGINAL' AND financial_year_is_closed(NEW."gramPanchayatId", NEW."financialYear") THEN
    RAISE EXCEPTION 'FINANCIAL_YEAR_CLOSED: % is closed; only reversals and adjustments may be posted into it',
      NEW."financialYear" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."entryType" = 'REVERSAL' THEN
    PERFORM finance_lock('account:' || NEW."fundAccountId", 'scheme:' || NEW."gramPanchayatId" || ':' || NEW."schemeId");
    PERFORM finance_assert_account(NEW."fundAccountId", NEW."receivedOn", NEW.amount);
    PERFORM finance_assert_scheme(NEW."gramPanchayatId", NEW."schemeId", NEW.amount);
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION expenses_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting boolean := NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED');
        acc fund_accounts; project_scheme uuid; cat expense_categories;
BEGIN
  -- An already-posted row may only change its publication fields (checked by *_posted_immutable): nothing to re-check.
  IF NEW."postingStatus" = 'POSTED' AND NOT posting THEN RETURN NEW; END IF;
  IF NEW."entryType" <> 'REVERSAL' THEN
    -- D5: the scheme of a project expense is the project's scheme, frozen on the expense.
    IF NEW."projectId" IS NOT NULL THEN
      SELECT p."schemeId" INTO project_scheme FROM projects p WHERE p.id = NEW."projectId";
      IF project_scheme IS NOT NULL THEN
        IF NEW."schemeId" IS NULL THEN
          NEW."schemeId" := project_scheme;
        ELSIF NEW."schemeId" <> project_scheme THEN
          RAISE EXCEPTION 'SCHEME_MISMATCH: the expense scheme differs from its project''s scheme' USING ERRCODE = 'check_violation';
        END IF;
      END IF;
    END IF;
    IF NEW."schemeId" IS NOT NULL AND NOT scheme_applies_to_panchayat(NEW."schemeId", NEW."gramPanchayatId") THEN
      RAISE EXCEPTION 'SCHEME_NOT_APPLICABLE: scheme % is inactive or not available in this Panchayat', NEW."schemeId"
        USING ERRCODE = 'check_violation';
    END IF;
    -- D4: an active category of the platform or of the Panchayat's state.
    SELECT c.* INTO cat FROM expense_categories c WHERE c.id = NEW."categoryId";
    IF NOT cat."isActive" OR cat."stateId" IS NOT NULL
       AND cat."stateId" <> (SELECT g."stateId" FROM gram_panchayats g WHERE g.id = NEW."gramPanchayatId") THEN
      RAISE EXCEPTION 'CATEGORY_INACTIVE: category % cannot be used for new expenses here', cat.code USING ERRCODE = 'check_violation';
    END IF;
    acc := finance_assert_account_usable(NEW."fundAccountId", NEW."paymentDate", posting);
    IF acc."fundSourceId" IS NOT NULL AND acc."fundSourceId" IS DISTINCT FROM NEW."fundSourceId"
       OR acc."schemeId" IS NOT NULL AND acc."schemeId" IS DISTINCT FROM NEW."schemeId" THEN
      RAISE EXCEPTION 'FUND_ACCOUNT_DEDICATED: account % holds only its own fund source / scheme', acc.code
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NOT posting THEN RETURN NEW; END IF;

  IF NEW."entryType" = 'ORIGINAL' AND financial_year_is_closed(NEW."gramPanchayatId", NEW."financialYear") THEN
    RAISE EXCEPTION 'FINANCIAL_YEAR_CLOSED: % is closed; only reversals and adjustments may be posted into it',
      NEW."financialYear" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."entryType" <> 'REVERSAL' THEN
    PERFORM finance_lock('account:' || NEW."fundAccountId", 'scheme:' || NEW."gramPanchayatId" || ':' || NEW."schemeId");
    PERFORM finance_assert_scheme(NEW."gramPanchayatId", NEW."schemeId", NEW.amount);          -- D5
    PERFORM finance_assert_account(NEW."fundAccountId", NEW."paymentDate", NEW.amount);        -- D10
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION fund_transfers_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting boolean := NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED');
        src fund_accounts; dst fund_accounts; out_acc fund_accounts;
BEGIN
  -- An already-posted row may only change its publication fields (checked by *_posted_immutable): nothing to re-check.
  IF NEW."postingStatus" = 'POSTED' AND NOT posting THEN RETURN NEW; END IF;
  IF NEW."entryType" <> 'REVERSAL' THEN
    src := finance_assert_account_usable(NEW."fromFundAccountId", NEW."transferredOn", posting);
    dst := finance_assert_account_usable(NEW."toFundAccountId", NEW."transferredOn", posting);
    -- A source-dedicated account only exchanges money with accounts of the same source, so its balance stays
    -- attributable to that source (D6). Scheme-dedicated accounts may receive transfers (counted as scheme funds).
    IF src."fundSourceId" IS DISTINCT FROM dst."fundSourceId" THEN
      RAISE EXCEPTION 'FUND_ACCOUNT_DEDICATED: transfers to or from a fund-source account must stay within that source'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NOT posting THEN RETURN NEW; END IF;

  IF NEW."entryType" = 'ORIGINAL' AND financial_year_is_closed(NEW."gramPanchayatId", NEW."financialYear") THEN
    RAISE EXCEPTION 'FINANCIAL_YEAR_CLOSED: % is closed; only reversals and adjustments may be posted into it', NEW."financialYear"
      USING ERRCODE = 'check_violation';
  END IF;
  -- Money leaves "from" (a reversal takes it back out of "to").
  SELECT * INTO out_acc FROM fund_accounts
   WHERE id = CASE WHEN NEW."entryType" = 'REVERSAL' THEN NEW."toFundAccountId" ELSE NEW."fromFundAccountId" END;
  PERFORM finance_lock('account:' || NEW."fromFundAccountId", 'account:' || NEW."toFundAccountId",
                       'scheme:' || NEW."gramPanchayatId" || ':' || out_acc."schemeId");
  PERFORM finance_assert_account(out_acc.id, NEW."transferredOn", NEW.amount);
  PERFORM finance_assert_scheme(NEW."gramPanchayatId", out_acc."schemeId", NEW.amount);
  RETURN NEW;
END $$;

CREATE TRIGGER "fund_allocations_rules" BEFORE INSERT OR UPDATE ON "fund_allocations" FOR EACH ROW EXECUTE FUNCTION fund_allocations_rules();
CREATE TRIGGER "fund_releases_rules"    BEFORE INSERT OR UPDATE ON "fund_releases"    FOR EACH ROW EXECUTE FUNCTION fund_releases_rules();
CREATE TRIGGER "revenue_receipts_rules" BEFORE INSERT OR UPDATE ON "revenue_receipts" FOR EACH ROW EXECUTE FUNCTION revenue_receipts_rules();
CREATE TRIGGER "expenses_rules"         BEFORE INSERT OR UPDATE ON "expenses"         FOR EACH ROW EXECUTE FUNCTION expenses_rules();
CREATE TRIGGER "fund_transfers_rules"   BEFORE INSERT OR UPDATE ON "fund_transfers"   FOR EACH ROW EXECUTE FUNCTION fund_transfers_rules();

CREATE TRIGGER "fund_releases_rollup"    AFTER INSERT OR UPDATE ON "fund_releases"    FOR EACH ROW EXECUTE FUNCTION finance_rollup_sync('GRANT_RELEASE');
CREATE TRIGGER "revenue_receipts_rollup" AFTER INSERT OR UPDATE ON "revenue_receipts" FOR EACH ROW EXECUTE FUNCTION finance_rollup_sync('OWN_REVENUE');
CREATE TRIGGER "expenses_rollup"         AFTER INSERT OR UPDATE ON "expenses"         FOR EACH ROW EXECUTE FUNCTION finance_rollup_sync('EXPENSE');
CREATE TRIGGER "fund_transfers_rollup"   AFTER INSERT OR UPDATE ON "fund_transfers"   FOR EACH ROW EXECUTE FUNCTION finance_rollup_sync('FUND_TRANSFER');

-- ===== 8. Fund accounts =========================================================================================
CREATE FUNCTION fund_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE used boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FUND_ACCOUNT_IN_USE: fund accounts are never deleted; close the account instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'LEGACY' THEN
      RAISE EXCEPTION 'LEGACY accounts are created only by the v0.4 migration' USING ERRCODE = 'check_violation';
    END IF;
    -- A new account cannot start inside a closed year: it would change that year's attested totals.
    IF EXISTS (SELECT 1 FROM financial_year_closings c WHERE c."gramPanchayatId" = NEW."gramPanchayatId"
                AND c."postingStatus" = 'POSTED' AND c."financialYear" >= NEW."firstFinancialYear") THEN
      RAISE EXCEPTION 'FINANCIAL_YEAR_CLOSED: the first financial year of a new account must be after the last closed year'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    used := EXISTS (SELECT 1 FROM fund_account_opening_balances WHERE "fundAccountId" = OLD.id)
         OR EXISTS (SELECT 1 FROM fund_releases WHERE "fundAccountId" = OLD.id)
         OR EXISTS (SELECT 1 FROM revenue_receipts WHERE "fundAccountId" = OLD.id)
         OR EXISTS (SELECT 1 FROM expenses WHERE "fundAccountId" = OLD.id)
         OR EXISTS (SELECT 1 FROM fund_transfers WHERE OLD.id IN ("fromFundAccountId", "toFundAccountId"));
    IF NEW.kind <> OLD.kind OR NEW."gramPanchayatId" <> OLD."gramPanchayatId"
       OR used AND (NEW.code <> OLD.code OR NEW."firstFinancialYear" <> OLD."firstFinancialYear"
                    OR NEW."fundSourceId" IS DISTINCT FROM OLD."fundSourceId" OR NEW."schemeId" IS DISTINCT FROM OLD."schemeId") THEN
      RAISE EXCEPTION 'FUND_ACCOUNT_IN_USE: kind, Panchayat, code, first FY and dedication of a used account cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'CLOSED' AND OLD.status = 'ACTIVE' THEN
      PERFORM finance_lock('account:' || OLD.id);
      IF fund_account_min_balance_from(OLD.id, '9999-12-31') <> 0 THEN
        RAISE EXCEPTION 'FUND_ACCOUNT_NOT_EMPTY: transfer the balance out before closing the account' USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (SELECT 1 FROM fund_releases WHERE "fundAccountId" = OLD.id AND "postingStatus" <> 'POSTED' AND "deletedAt" IS NULL)
         OR EXISTS (SELECT 1 FROM revenue_receipts WHERE "fundAccountId" = OLD.id AND "postingStatus" <> 'POSTED' AND "deletedAt" IS NULL)
         OR EXISTS (SELECT 1 FROM expenses WHERE "fundAccountId" = OLD.id AND "postingStatus" <> 'POSTED' AND "deletedAt" IS NULL)
         OR EXISTS (SELECT 1 FROM fund_transfers WHERE OLD.id IN ("fromFundAccountId", "toFundAccountId")
                       AND "postingStatus" <> 'POSTED' AND "deletedAt" IS NULL) THEN
        RAISE EXCEPTION 'FUND_ACCOUNT_NOT_EMPTY: the account has entries awaiting posting' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF NEW."schemeId" IS NOT NULL AND NOT scheme_applies_to_panchayat(NEW."schemeId", NEW."gramPanchayatId") THEN
    RAISE EXCEPTION 'SCHEME_NOT_APPLICABLE: scheme % is inactive or not available in this Panchayat', NEW."schemeId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "fund_accounts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "fund_accounts"
  FOR EACH ROW EXECUTE FUNCTION fund_accounts_guard();

-- ===== 9. Opening balances (D3) =================================================================================
CREATE FUNCTION opening_balances_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting boolean := NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED');
        acc fund_accounts; prev fund_account_opening_balances; delta numeric;
BEGIN
  -- An already-posted row may only change its publication fields (checked by *_posted_immutable): nothing to re-check.
  IF NEW."postingStatus" = 'POSTED' AND NOT posting THEN RETURN NEW; END IF;
  SELECT * INTO acc FROM fund_accounts WHERE id = NEW."fundAccountId";
  IF NEW.kind = 'INITIAL' THEN
    IF acc.kind = 'LEGACY' THEN
      RAISE EXCEPTION 'The LEGACY account has no opening balance' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."financialYear" <> acc."firstFinancialYear" THEN
      RAISE EXCEPTION 'An INITIAL opening balance is for the account''s first financial year (%)', acc."firstFinancialYear"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."supersedesId" IS NOT NULL THEN
      SELECT * INTO prev FROM fund_account_opening_balances WHERE id = NEW."supersedesId";
      IF prev.kind <> 'INITIAL' OR prev."fundAccountId" <> NEW."fundAccountId" OR prev."postingStatus" <> 'POSTED'
         OR NEW.version <> prev.version + 1 THEN
        RAISE EXCEPTION 'A new INITIAL version must supersede the latest posted version of the same account'
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF EXISTS (SELECT 1 FROM fund_account_opening_balances o WHERE o."fundAccountId" = NEW."fundAccountId"
                   AND o.kind = 'INITIAL' AND o.id <> NEW.id) THEN
      RAISE EXCEPTION 'The account already has an INITIAL opening balance; record a new version that supersedes it'
        USING ERRCODE = 'check_violation';
    END IF;
    IF posting AND NEW."supersedesId" IS NOT NULL THEN
      -- Lowering the opening balance lowers every later day's balance: none may go below zero (D10).
      PERFORM finance_lock('account:' || acc.id, 'scheme:' || acc."gramPanchayatId" || ':' || acc."schemeId");
      delta := prev.amount - NEW.amount;
      PERFORM finance_assert_account(acc.id, indian_fy_start(acc."firstFinancialYear"), delta);
      PERFORM finance_assert_scheme(acc."gramPanchayatId", acc."schemeId", delta);
    END IF;
  ELSIF posting OR TG_OP = 'INSERT' THEN
    -- CARRY_FORWARD rows are written only by year-closing posting (section 10), already POSTED.
    IF current_setting('app.finance_year_closing', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'CARRY_FORWARD opening balances are created only by posting a year closing' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "opening_balances_rules" BEFORE INSERT OR UPDATE ON "fund_account_opening_balances"
  FOR EACH ROW EXECUTE FUNCTION opening_balances_rules();

-- ===== 10. Year closing (D3) ====================================================================================
-- Posting a closing: nothing in the FY may be pending; the previous FY must be closed (when the Panchayat has an
-- account that existed then); the stored totals must equal the ledger. AFTER posting, one CARRY_FORWARD row per
-- account is written for the next FY, equal to that account's computed closing balance.
CREATE FUNCTION financial_year_totals(gp uuid, fy text, OUT opening numeric, OUT income numeric, OUT expense numeric)
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT sum(fund_account_opening(a.id, fy)) FROM fund_accounts a WHERE a."gramPanchayatId" = gp), 0),
         COALESCE((SELECT sum(t."postedAmount") FROM finance_daily_totals t
                    WHERE t."gramPanchayatId" = gp AND t."financialYear" = fy AND t.direction = 'INCOME'), 0),
         COALESCE((SELECT sum(t."postedAmount") FROM finance_daily_totals t
                    WHERE t."gramPanchayatId" = gp AND t."financialYear" = fy AND t.direction = 'EXPENSE'), 0)
$$;

CREATE FUNCTION financial_year_closings_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting boolean := NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED');
        tot record; prev_fy text; pending bigint;
BEGIN
  IF NOT posting THEN RETURN NEW; END IF;
  PERFORM finance_lock('closing:' || NEW."gramPanchayatId");
  SELECT (SELECT count(*) FROM fund_releases r WHERE r."gramPanchayatId" = NEW."gramPanchayatId" AND r."postingStatus" <> 'POSTED'
            AND r."deletedAt" IS NULL AND indian_fy(COALESCE(r."receivedOn", r."releasedOn")) = NEW."financialYear")
       + (SELECT count(*) FROM revenue_receipts v WHERE v."gramPanchayatId" = NEW."gramPanchayatId" AND v."postingStatus" <> 'POSTED'
            AND v."deletedAt" IS NULL AND v."financialYear" = NEW."financialYear")
       + (SELECT count(*) FROM expenses e WHERE e."gramPanchayatId" = NEW."gramPanchayatId" AND e."postingStatus" <> 'POSTED'
            AND e."deletedAt" IS NULL AND e."financialYear" = NEW."financialYear")
       + (SELECT count(*) FROM fund_transfers t WHERE t."gramPanchayatId" = NEW."gramPanchayatId" AND t."postingStatus" <> 'POSTED'
            AND t."deletedAt" IS NULL AND t."financialYear" = NEW."financialYear")
    INTO pending;
  IF pending > 0 THEN
    RAISE EXCEPTION 'YEAR_CLOSING_BLOCKED: % entries dated in % are not posted; post or delete them first', pending, NEW."financialYear"
      USING ERRCODE = 'check_violation';
  END IF;
  prev_fy := indian_fy((indian_fy_start(NEW."financialYear") - 1));
  -- LEGACY history (years before the platform kept accounts) does not force closings of those earlier years.
  IF EXISTS (SELECT 1 FROM fund_accounts a WHERE a."gramPanchayatId" = NEW."gramPanchayatId" AND a.kind <> 'LEGACY'
                AND a."firstFinancialYear" <= prev_fy)
     AND NOT financial_year_is_closed(NEW."gramPanchayatId", prev_fy) THEN
    RAISE EXCEPTION 'YEAR_CLOSING_BLOCKED: close % first', prev_fy USING ERRCODE = 'check_violation';
  END IF;
  tot := financial_year_totals(NEW."gramPanchayatId", NEW."financialYear");
  IF (NEW."openingTotal", NEW."incomeTotal", NEW."expenseTotal") IS DISTINCT FROM (tot.opening, tot.income, tot.expense) THEN
    RAISE EXCEPTION 'YEAR_CLOSING_MISMATCH: stored totals (%, %, %) differ from the ledger (%, %, %)',
      NEW."openingTotal", NEW."incomeTotal", NEW."expenseTotal", tot.opening, tot.income, tot.expense
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version > 1 AND NOT EXISTS (SELECT 1 FROM financial_year_closings c WHERE c.id = NEW."supersedesId"
                                       AND c."postingStatus" = 'POSTED' AND c.version = NEW.version - 1
                                       AND c."financialYear" = NEW."financialYear") THEN
    RAISE EXCEPTION 'A re-closing must supersede the latest posted closing of the same year' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "financial_year_closings_rules" BEFORE INSERT OR UPDATE ON "financial_year_closings"
  FOR EACH ROW EXECUTE FUNCTION financial_year_closings_rules();

CREATE FUNCTION financial_year_closings_carry_forward() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE next_fy text := indian_fy((indian_fy_start(NEW."financialYear") + 366));
BEGIN
  IF NEW."postingStatus" = 'POSTED' AND (TG_OP = 'INSERT' OR OLD."postingStatus" <> 'POSTED') THEN
    PERFORM set_config('app.finance_year_closing', 'on', true);
    INSERT INTO fund_account_opening_balances
      (id, "gramPanchayatId", "fundAccountId", "financialYear", kind, version, "supersedesId", "closingId", amount, reason,
       "postingStatus", "postedAt", "postedById", "createdById", "createdAt", "updatedAt")
    SELECT gen_random_uuid(), a."gramPanchayatId", a.id, next_fy, 'CARRY_FORWARD', NEW.version,
           (SELECT o.id FROM fund_account_opening_balances o WHERE o."fundAccountId" = a.id AND o."financialYear" = next_fy
               AND o.kind = 'CARRY_FORWARD' ORDER BY o.version DESC LIMIT 1),
           NEW.id, fund_account_opening(a.id, next_fy), NEW.reason,
           'POSTED', NEW."postedAt", NEW."postedById", NEW."postedById", now(), now()
      FROM fund_accounts a
     WHERE a."gramPanchayatId" = NEW."gramPanchayatId" AND a."firstFinancialYear" <= NEW."financialYear";
    PERFORM set_config('app.finance_year_closing', 'off', true);
  END IF;
  -- Carry-forwards are published together with their closing.
  IF TG_OP = 'UPDATE' AND NEW."publicationStatus" IS DISTINCT FROM OLD."publicationStatus" THEN
    UPDATE fund_account_opening_balances SET "publicationStatus" = NEW."publicationStatus", "publishedAt" = NEW."publishedAt",
                                             "updatedAt" = now()
     WHERE "closingId" = NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "financial_year_closings_carry_forward" AFTER INSERT OR UPDATE ON "financial_year_closings"
  FOR EACH ROW EXECUTE FUNCTION financial_year_closings_carry_forward();

-- Is a posted closing still equal to the ledger? (false after a correction posted into a closed year)
CREATE FUNCTION financial_year_closing_is_current(closing uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (c."openingTotal", c."incomeTotal", c."expenseTotal") = (t.opening, t.income, t.expense)
    FROM financial_year_closings c, financial_year_totals(c."gramPanchayatId", c."financialYear") t
   WHERE c.id = closing
$$;

-- ===== 11. Nightly reconciliation: rollup vs view (also run by the DB tests) ===================================
-- Returns every (Panchayat, day, dimension) where the rollup differs from the ledger view. Empty = consistent.
CREATE FUNCTION finance_rollup_differences(gp uuid DEFAULT NULL)
RETURNS TABLE ("gramPanchayatId" uuid, "entryDate" date, "dimensionKey" text, rollup_posted numeric, ledger_posted numeric,
               rollup_published numeric, ledger_published numeric) LANGUAGE sql STABLE AS $$
  WITH ledger AS (
    SELECT l."gramPanchayatId", l."entryDate",
           md5(concat_ws('|', l.direction, l."sourceKind", l."fundAccountId", COALESCE(l."fundSourceId"::text, '-'),
                         COALESCE(l."schemeId"::text, '-'), COALESCE(l."categoryId"::text, '-'), COALESCE(l."projectId"::text, '-'))) AS k,
           sum(l.amount) AS posted, sum(l.amount) FILTER (WHERE l."publicationStatus" = 'PUBLISHED') AS published
      FROM finance_ledger_entries l WHERE gp IS NULL OR l."gramPanchayatId" = gp
     GROUP BY 1, 2, 3),
  rollup AS (
    SELECT t."gramPanchayatId", t."entryDate", t."dimensionKey"::text AS k, t."postedAmount" AS posted, t."publishedAmount" AS published
      FROM finance_daily_totals t WHERE gp IS NULL OR t."gramPanchayatId" = gp)
  SELECT COALESCE(r."gramPanchayatId", l."gramPanchayatId"), COALESCE(r."entryDate", l."entryDate"), COALESCE(r.k, l.k),
         COALESCE(r.posted, 0), COALESCE(l.posted, 0), COALESCE(r.published, 0), COALESCE(l.published, 0)
    FROM rollup r FULL JOIN ledger l ON l."gramPanchayatId" = r."gramPanchayatId" AND l."entryDate" = r."entryDate" AND l.k = r.k
   WHERE COALESCE(r.posted, 0) <> COALESCE(l.posted, 0) OR COALESCE(r.published, 0) <> COALESCE(l.published, 0)
$$;

-- ===== 12. Backfill the rollup from migrated POSTED rows =======================================================
SELECT set_config('app.finance_rollup', 'on', true);
INSERT INTO finance_daily_totals
  ("gramPanchayatId", "entryDate", "financialYear", direction, "sourceKind", "fundAccountId", "fundSourceId", "schemeId",
   "categoryId", "projectId", "dimensionKey", "postedAmount", "postedEntryCount", "postedReversalCount",
   "publishedAmount", "publishedEntryCount", "publishedReversalCount", "updatedAt")
SELECT l."gramPanchayatId", l."entryDate", l."financialYear", l.direction, l."sourceKind", l."fundAccountId", l."fundSourceId",
       l."schemeId", l."categoryId", l."projectId",
       md5(concat_ws('|', l.direction, l."sourceKind", l."fundAccountId", COALESCE(l."fundSourceId"::text, '-'),
                     COALESCE(l."schemeId"::text, '-'), COALESCE(l."categoryId"::text, '-'), COALESCE(l."projectId"::text, '-'))),
       sum(l.amount), count(*) FILTER (WHERE l."entryType" <> 'REVERSAL'), count(*) FILTER (WHERE l."entryType" = 'REVERSAL'),
       COALESCE(sum(l.amount) FILTER (WHERE l."publicationStatus" = 'PUBLISHED'), 0),
       count(*) FILTER (WHERE l."publicationStatus" = 'PUBLISHED' AND l."entryType" <> 'REVERSAL'),
       count(*) FILTER (WHERE l."publicationStatus" = 'PUBLISHED' AND l."entryType" = 'REVERSAL'), now()
  FROM finance_ledger_entries l
 GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11;
SELECT set_config('app.finance_rollup', 'off', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM finance_rollup_differences()) THEN
    RAISE EXCEPTION 'v0.4: rollup backfill does not match the ledger view';
  END IF;
END $$;

-- ===== 13. Default role permissions for the new keys (configurable data; states may override) ===================
INSERT INTO "role_permissions" ("id", "role", "permissionKey", "updatedAt")
SELECT gen_random_uuid(), d.role::"Role", d.key, now()
FROM (
  SELECT r AS role, k AS key FROM unnest(ARRAY['SUPER_ADMIN', 'STATE_ADMIN']) r,
         unnest(ARRAY['finance.post', 'finance.transfer', 'finance.year.close', 'finance.accounts.manage', 'finance.categories.manage']) k
  UNION ALL SELECT 'PANCHAYAT_ADMIN', 'finance.accounts.manage'
  UNION ALL SELECT 'TALATI', k FROM unnest(ARRAY['finance.post', 'finance.transfer', 'finance.year.close']) k
  UNION ALL SELECT 'FINANCE_MANAGER', 'finance.transfer'
) d;

-- ===== 14. Audit (D7): every change to finance records and settings goes to the hash-chained audit log =========
-- rbac_audit() (v0.3) is a generic row auditor: actor from app.actor_id (withActor), request id, before / after.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fund_allocations', 'fund_releases', 'revenue_receipts', 'expenses', 'fund_transfers',
                           'fund_accounts', 'fund_account_opening_balances', 'financial_year_closings',
                           'expense_categories', 'role_assignment_fund_accounts'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION rbac_audit()',
                   t || '_audit', t);
  END LOOP;
END $$;
