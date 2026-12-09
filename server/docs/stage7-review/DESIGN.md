# Stage 7 Finance — complete design for review (schema v0.4)

**Status:** **approved 2026-12-07** (D1–D13 and the final schema). The schema is installed in `prisma/schema/` and the
three migrations `prisma/migrations/20261215000000_finance_enums`, `…01_finance_structure`, `…02_finance_rules`
(identical to `migration-draft/` apart from their first comment line) have been run **on the embedded test
databases only**; see §11 for the results. No real or production database has been touched. The v0.3 schema and
migrations are backed up in `backups/v0.3-before-stage7/`.

**Implementation (2026-12-07):** the finance APIs, analytics, error mapping, nightly reconciliation and API tests
are built on this schema without changing it; see [`../FINANCE-BACKEND.md`](../FINANCE-BACKEND.md) (`npm run verify`
green: unit 75/75, e2e 141/141 incl. finance 44/44). CSV / PDF exports and the 2026-12-07 review decisions added the
same day with no schema change (verify green: unit 85/85, e2e 152/152 incl. finance 55/55).

Companion documents:
- [`../FINANCE-DASHBOARD.md`](../FINANCE-DASHBOARD.md) — screens, charts, chart libraries (updated for D2, D5, D6).
- [`schema/`](schema/) — the complete proposed Prisma schema (all 15 files; finance in `schema/finance.prisma`).
- [`migration-draft/`](migration-draft/) — the three-part SQL migration draft and the raw Prisma diff it was built from.

| File | What it is |
|---|---|
| `schema/*.prisma` | Proposed schema. `prisma validate` passes. Differences from `prisma/schema` are listed in §2. |
| `migration-draft/prisma-generated-ddl.sql` | Raw `prisma migrate diff --from-schema prisma/schema --to-schema docs/stage7-review/schema --script` (no database involved). **Not to be applied as is**: it drops `contentStatus` and `category`, which would lose data. |
| `migration-draft/1_finance_enums.sql` | Part 1: enum values (`POSTED`, `ADJUSTMENT`). |
| `migration-draft/2_finance_structure.sql` | Part 2: pre-flight checks, new tables, renames instead of drops, data backfill, indexes, FKs, permission catalogue. |
| `migration-draft/3_finance_rules.sql` | Part 3: CHECKs, guards, posting rules, ledger view, rollup, year closing, reconciliation, role defaults, audit. |

---

## 1. Decisions

### 1.1 Approved decisions and where each is implemented

| # | Decision (as approved) | Implemented by |
|---|---|---|
| D1 | Posting and publication are separate; internal totals = all POSTED; public = PUBLISHED with coverage | `postingStatus` (DRAFT → SUBMITTED → [VERIFIED] → APPROVED → POSTED) + `publicationStatus` on every money table; CHECKs `*_posting_status_check`, `*_publication_check` (PUBLISHED ⇒ POSTED); `*_posted_immutable` triggers (posted rows: only publication fields may change); rollup keeps `posted*` and `published*` measures; `VerificationAction.POSTED` |
| D2 | Actual received date, separate from entry date; drives FY and reports; same principle for all income | `revenue_receipts.receivedOn` (required) and `fund_releases.receivedOn` (required to post); `financialYear = indian_fy(receivedOn)` CHECK; `receivedOn ≥ periodStart`; `createdAt` kept as entry date; sanctions (`fund_allocations`) never counted as income; migrated rows flagged `receivedOnEstimated` |
| D3 | Opening balances, carry-forward records, audit, never overwritten | `fund_account_opening_balances` (INITIAL + versioned supersession; CARRY_FORWARD written only by posting a `financial_year_closings` row, DB-verified equal to the ledger); posted rows immutable; re-closing creates new versions |
| D4 | Configurable bilingual categories; add / edit / deactivate / reorder; history kept | `expense_categories` (platform + state, en + gu required, `sortOrder`, `isActive`/`deactivatedAt`, never deleted, code frozen once used); v0.2 enum kept as `legacyCategory` |
| D5 | Scheme links on receipts, allocations, expenses (+ project); scheme-wise received / allocated / spent / remaining; **block spending beyond available scheme funds**; history kept on deactivation | `schemeId` on allocations, receipts, expenses; expense scheme auto-filled from its project and must match; `scheme_available_funds()` + `finance_assert_scheme()` at posting under an advisory lock; scheme FKs `RESTRICT`; inactive schemes refused for new rows only |
| D6 | Overall utilisation = net posted expenses ÷ (opening + posted receipts) × 100; source-wise on current-year receipts unless single-source dedicated account; basis always shown | §5.3 formulas; every percentage returned as a `ratio` object with numerator, denominator, formula and basis notes (§6.3); `fund_accounts.fundSourceId` marks single-source accounts, enforced by entry and transfer rules |
| D7 | Fund-account permissions inside the Panchayat; only authorised finance users act; masked account numbers; audit | `role_assignment_fund_accounts`; new permissions `finance.post`, `finance.transfer`, `finance.year.close`, `finance.accounts.manage`, `finance.categories.manage`; only `accountNumberLast4` stored; `fund_transfers`; DB audit triggers on all finance tables |
| D8 | Payee privacy on public APIs | Public DTOs (§6.2) exclude payee, voucher, references, account, bill, workflow fields |
| D9 | Cash basis; sanctions and unpaid bills never affect cash; invoice / sanction / transaction dates kept separately | Income on `receivedOn`, payments on `paymentDate`, transfers on `transferredOn`; `invoiceDate`, `invoiceNumber` on expenses; `orderDate` on allocations; no bills register in R1 (future `bills` + `expenses.billId`) |

The two follow-up answers (no unpaid-bills register; public "Published records only" with no unpublished counts) are
applied as approved.

### 1.2 Decisions D10–D13 (approved as recommended, 2026-12-07)

These came up while turning the approved decisions into enforceable rules. All four were **approved as recommended**;
the drafted defaults below are final. The alternatives are kept for the record only.

| # | Question | Approved rule | Alternative not chosen |
|---|---|---|---|
| **D10** | May a fund account's balance go below zero? | **No.** Posting an outflow (expense, transfer out, reversal of income) is refused if the account's balance would go below zero **on any day from the entry's date onward** (`ACCOUNT_BALANCE_INSUFFICIENT`). Example in §5.5. The LEGACY account is exempt. | Check only today's balance (allows backdated entries that overdraw a past day), or no check (only a dashboard warning). |
| **D11** | Is the scheme-funds check (D5) date-aware? | **Cumulative:** total scheme funds received to date minus total spent to date must cover the expense, regardless of dates. D10 already stops an account from paying money it did not hold on that day. | Date-aware like D10 (stricter; blocks a backdated scheme payment made before the scheme money arrived even if another account covered it). |
| **D12** | Rows entered in v0.2 (before fund accounts existed) | One **LEGACY** account per Panchayat ("Unassigned (before fund accounts)") holds them, so account totals always add up to the Panchayat total. It takes no new entries; migrated **drafts** must be moved to a real account before posting; migrated rows get **no scheme** (v0.2 sanctions had none, so tagging only spending would make those schemes' available funds negative and block new expenses). | Require every v0.2 row to be assigned to a real account by hand before the migration can run. |
| **D13** | Who posts by default (configurable per state as all role permissions) | `finance.post`: TALATI (after SARPANCH / UP_SARPANCH approval through the existing maker–checker), STATE_ADMIN, SUPER_ADMIN. `finance.transfer`: TALATI, FINANCE_MANAGER. `finance.year.close`: TALATI. `finance.accounts.manage`: PANCHAYAT_ADMIN (+ state / super). `finance.categories.manage`: STATE_ADMIN, SUPER_ADMIN. | Any other default; states can already override with GRANT / REVOKE rows. |

---

## 2. Schema changes (v0.3 → v0.4)

### 2.1 Existing models

| Model | Change |
|---|---|
| `ContentStatus` (enum) | + `POSTED` (finance only; CHECK forbids it on every content table) |
| `VerificationAction` (enum) | + `POSTED` |
| `FinancialEntryType` (enum) | + `ADJUSTMENT` |
| `ExpenseCategory` (enum) | renamed `ExpenseCategoryLegacy` (type renamed in place) |
| `FundAllocation` | `contentStatus` → `postingStatus` (renamed, data kept); + `postedAt`, `postedById`, `publicationStatus`; + `schemeId` |
| `FundRelease` | same status change; + `fundAccountId` (required), `receivedOnEstimated`; `receivedOn` required to post |
| `RevenueReceipt` | same status change; + `fundAccountId`, `receivedOn` (required), `receivedOnEstimated`, `schemeId`, `documentFileId` |
| `Expense` | same status change; `category` → `legacyCategory` (nullable); + `categoryId` (required), `fundAccountId`, `schemeId`, `invoiceDate`, `invoiceNumber` |
| `RoleAssignment` | + `@@unique([id, gramPanchayatId])` (target of a composite FK); + relation to fund-account limits |
| `User`, `GramPanchayat`, `State`, `Scheme`, `Project`, `FileObject`, `FundSource` | back-relations only (no columns) |
| `Budget`, `BudgetLine` | unchanged (budgets keep `contentStatus`; a budget is a plan, not a transaction) |

### 2.2 New models

| Model | Table | Purpose |
|---|---|---|
| `ExpenseCategory` | `expense_categories` | D4 master |
| `FundAccount` | `fund_accounts` | G1 / D7 accounts; optional dedication to one fund source and / or one scheme |
| `FundAccountOpeningBalance` | `fund_account_opening_balances` | D3 INITIAL and CARRY_FORWARD balances, versioned |
| `FinancialYearClosing` | `financial_year_closings` | D3 year closing, versioned, DB-verified totals |
| `FundTransfer` | `fund_transfers` | D7 transfers between accounts |
| `RoleAssignmentFundAccount` | `role_assignment_fund_accounts` | D7 per-account limits |
| `FinanceDailyTotal` | `finance_daily_totals` | derived rollup; the only source of every analytics total |
| *(SQL view)* | `finance_ledger_entries` | the single definition of a ledger line (not a Prisma model) |

### 2.3 Mermaid ER diagram (finance)

```mermaid
erDiagram
    GRAM_PANCHAYAT ||--o{ FUND_ACCOUNT : holds
    GRAM_PANCHAYAT ||--o{ FINANCIAL_YEAR_CLOSING : closes
    GRAM_PANCHAYAT ||--o{ FUND_ALLOCATION : "is sanctioned"
    GRAM_PANCHAYAT ||--o{ REVENUE_RECEIPT : collects
    GRAM_PANCHAYAT ||--o{ EXPENSE : pays
    GRAM_PANCHAYAT ||--o{ FINANCE_DAILY_TOTAL : "rolled up into"
    STATE ||--o{ EXPENSE_CATEGORY : "state-specific"
    FUND_SOURCE ||--o{ FUND_ALLOCATION : funds
    FUND_SOURCE |o--o{ FUND_ACCOUNT : "dedicated to (optional)"
    SCHEME |o--o{ FUND_ACCOUNT : "dedicated to (optional)"
    SCHEME |o--o{ FUND_ALLOCATION : "linked (D5)"
    SCHEME |o--o{ REVENUE_RECEIPT : "linked (D5)"
    SCHEME |o--o{ EXPENSE : "linked (D5)"
    SCHEME |o--o{ PROJECT : funds
    PROJECT |o--o{ EXPENSE : "spent on"
    FUND_ALLOCATION ||--o{ FUND_RELEASE : "released in instalments"
    FUND_ACCOUNT ||--o{ FUND_RELEASE : credited
    FUND_ACCOUNT ||--o{ REVENUE_RECEIPT : credited
    FUND_ACCOUNT ||--o{ EXPENSE : debited
    FUND_ACCOUNT ||--o{ FUND_TRANSFER : "from"
    FUND_ACCOUNT ||--o{ FUND_TRANSFER : "to"
    FUND_ACCOUNT ||--o{ FUND_ACCOUNT_OPENING_BALANCE : "opening per FY"
    FINANCIAL_YEAR_CLOSING ||--o{ FUND_ACCOUNT_OPENING_BALANCE : "writes CARRY_FORWARD"
    FINANCIAL_YEAR_CLOSING |o--o| FINANCIAL_YEAR_CLOSING : supersedes
    FUND_ACCOUNT_OPENING_BALANCE |o--o| FUND_ACCOUNT_OPENING_BALANCE : supersedes
    EXPENSE_CATEGORY ||--o{ EXPENSE : classifies
    ROLE_ASSIGNMENT ||--o{ ROLE_ASSIGNMENT_FUND_ACCOUNT : "limited to"
    FUND_ACCOUNT ||--o{ ROLE_ASSIGNMENT_FUND_ACCOUNT : "permitted"
    FUND_ACCOUNT ||--o{ FINANCE_DAILY_TOTAL : "rolled up into"
    FUND_RELEASE |o--o| FUND_RELEASE : reverses
    REVENUE_RECEIPT |o--o| REVENUE_RECEIPT : reverses
    EXPENSE |o--o| EXPENSE : reverses
    FUND_TRANSFER |o--o| FUND_TRANSFER : reverses
    FUND_ALLOCATION |o--o| FUND_ALLOCATION : reverses

    FUND_ACCOUNT {
        uuid id PK
        uuid gramPanchayatId FK
        string code "unique per GP"
        json name "en + gu"
        enum kind "BANK PFMS TREASURY CASH LEGACY"
        char4 accountNumberLast4 "masked only"
        uuid fundSourceId FK "dedicated, optional"
        uuid schemeId FK "dedicated, optional"
        string firstFinancialYear
        enum status "ACTIVE CLOSED"
    }
    FUND_RELEASE {
        uuid id PK
        uuid allocationId FK
        uuid fundAccountId FK
        decimal amount
        date releasedOn
        date receivedOn "income date (D2)"
        enum entryType "ORIGINAL REVERSAL ADJUSTMENT"
        enum postingStatus "DRAFT..POSTED"
        enum publicationStatus
    }
    REVENUE_RECEIPT {
        uuid id PK
        uuid fundAccountId FK
        uuid schemeId FK
        decimal amount
        date receivedOn "income date (D2)"
        date periodStart "collection period"
        date periodEnd
        string financialYear "= FY(receivedOn)"
        enum postingStatus
        enum publicationStatus
    }
    EXPENSE {
        uuid id PK
        uuid fundAccountId FK
        uuid categoryId FK
        uuid schemeId FK
        uuid projectId FK
        decimal amount
        date paymentDate "cash date"
        date invoiceDate "D9, informational"
        string financialYear "= FY(paymentDate)"
        enum postingStatus
        enum publicationStatus
    }
    FUND_TRANSFER {
        uuid id PK
        uuid fromFundAccountId FK
        uuid toFundAccountId FK
        decimal amount
        date transferredOn
        enum postingStatus
    }
    FUND_ACCOUNT_OPENING_BALANCE {
        uuid id PK
        uuid fundAccountId FK
        string financialYear
        enum kind "INITIAL CARRY_FORWARD"
        int version
        uuid closingId FK
        decimal amount
    }
    FINANCIAL_YEAR_CLOSING {
        uuid id PK
        string financialYear
        int version
        decimal openingTotal
        decimal incomeTotal
        decimal expenseTotal
        decimal closingTotal "= opening + income - expense"
    }
    FINANCE_DAILY_TOTAL {
        bigint id PK
        date entryDate
        enum direction "INCOME EXPENSE TRANSFER_IN TRANSFER_OUT"
        uuid fundAccountId
        uuid fundSourceId
        uuid schemeId
        uuid categoryId
        uuid projectId
        decimal postedAmount
        decimal publishedAmount
    }
```

---

## 3. One ledger, one calculation path

```
 source tables (entered once)           finance_ledger_entries (VIEW)           finance_daily_totals (TABLE)
 fund_releases  ─┐                      one line per POSTED entry               per GP × day × dimension
 revenue_receipts├──► UNION ALL ──────► (transfers: two lines)  ──trigger──►    postedAmount / publishedAmount
 expenses        │                      amount signed: REVERSAL < 0             updated in the posting transaction
 fund_transfers ─┘                                                              │
                                                                                ▼
                     summary · daily · monthly · yearly · sources · schemes · categories · projects · accounts
                     (admin = posted* columns, public = published* columns; same SQL, same grouping code)
```

* The rollup trigger reads the entry's lines **from the view**, so the view and the rollup cannot define a line
  differently. `finance_rollup_differences()` compares them; the nightly job and the DB tests require it to be empty.
* Every analytics response is a `GROUP BY` over `finance_daily_totals` with one shared filter builder. Daily, monthly
  and yearly differ only in the grouping key (`entryDate`, month of `entryDate`, `financialYear`). There is no second
  formula anywhere (additional requirement 2).
* Opening balances come from `fund_account_opening(account, fy)` = current INITIAL + all posted lines dated before 1
  April of that FY. When the previous year is closed, this equals the stored CARRY_FORWARD (checked; a difference
  means the closing is out of date and is reported).

---

## 4. Rules enforced by the database (migration part 3)

| Area | Rule | Error code raised |
|---|---|---|
| D1 | Posted rows: no DELETE; UPDATE only of `publicationStatus` / `publishedAt` | `ENTRY_POSTED_IMMUTABLE` |
| D1 | PUBLISHED requires POSTED; `postedAt` ⇔ POSTED; finance tables never hold PUBLISHED / ARCHIVED as posting status; content tables never hold POSTED | CHECK |
| D2/D9 | `financialYear` = Indian FY of `receivedOn` / `paymentDate` / `transferredOn`; release needs `receivedOn` to post; `receivedOn ≥ periodStart` | CHECK |
| Corrections | REVERSAL mirrors a POSTED ORIGINAL / ADJUSTMENT: same amount, FY, **date**, account and every dimension (source, scheme, category, project, revenue type); at most one reversal per entry | `REVERSAL_MISMATCH` |
| Corrections | ADJUSTMENT needs a reason and evidence; not allowed on sanctions | CHECK |
| Closed year | Only REVERSAL / ADJUSTMENT may be posted into a closed FY; a new account cannot start in a closed FY | `FINANCIAL_YEAR_CLOSED` |
| Accounts | New entries: account ACTIVE, not LEGACY, date ≥ start of its first FY; posting needs its posted INITIAL balance | `FUND_ACCOUNT_NOT_USABLE`, `OPENING_BALANCE_REQUIRED` |
| Accounts | Dedicated account: entries must carry its source / scheme; transfers with a source-dedicated account stay within that source | `FUND_ACCOUNT_DEDICATED` |
| D10 | No account balance below zero on any day from the entry date on | `ACCOUNT_BALANCE_INSUFFICIENT` |
| Accounts | Close only at zero balance and with nothing pending; never deleted; kind / code / dedication frozen once used | `FUND_ACCOUNT_NOT_EMPTY`, `FUND_ACCOUNT_IN_USE` |
| D5 | Scheme must be active and available in the Panchayat (new rows); expense scheme = project scheme; posting must not exceed available scheme funds (expenses, income reversals, transfers out of scheme accounts, lowered opening balances) | `SCHEME_NOT_APPLICABLE`, `SCHEME_MISMATCH`, `SCHEME_FUNDS_EXCEEDED` |
| Sanctions | Releases ≤ sanction; release posting needs a posted allocation; a sanction with released money cannot be reversed | `RELEASE_EXCEEDS_SANCTION`, `ALLOCATION_NOT_POSTED` |
| D4 | Category active and of the platform or the Panchayat's state; never deleted; code frozen once used | `CATEGORY_INACTIVE`, `CATEGORY_IN_USE` |
| D3 | One INITIAL per account (corrections are versions with reason); CARRY_FORWARD only from a posted closing; closing needs nothing pending, previous year closed (LEGACY history excepted) and totals equal to the ledger | `YEAR_CLOSING_BLOCKED`, `YEAR_CLOSING_MISMATCH` |
| Rollup | `finance_daily_totals` cannot be written except by the rollup function | CHECK-level trigger |
| Concurrency | Posting takes advisory locks per account / scheme / allocation, in sorted order (no deadlocks), so two parallel postings cannot both spend the same money | — |
| D7 | Every change to finance tables and settings is written to the hash-chained audit log with actor and request id | — |

All rule messages start with the error code; the API maps them (§6.4). The service also checks the same rules first,
to return friendly messages with details; the database is the final guard.

---

## 5. Calculations

### 5.1 Definitions (posted basis; the public basis uses the same formulas on published lines)

* **Income** = Σ net INCOME lines (grant releases on `receivedOn` + own-source receipts on `receivedOn`).
* **Expenses** = Σ net EXPENSE lines on `paymentDate`.
* **Net** = Income − Expenses. Transfers are excluded from Income / Expenses (they net to zero in a Panchayat).
* **Opening(account, FY)** = INITIAL (if FY ≥ first FY) + all lines of the account before 1 April of FY.
* **Closing(account, FY)** = Opening + Income + TransferIn − Expenses − TransferOut (lines in FY).
* Net amounts: ORIGINAL and ADJUSTMENT add, REVERSAL subtracts. Sanctions are never income.

### 5.2 Reconciliation identities (additional requirements 1 and 2; each is an automated test)

| # | Identity |
|---|---|
| R1 | Panchayat opening / income / expenses / closing = Σ over its fund accounts (LEGACY included) |
| R2 | Σ TransferIn = Σ TransferOut within a Panchayat, per day |
| R3 | Σ scheme rows + "Not linked to a scheme" row = Panchayat totals, for received, spent, attributable opening and remaining |
| R4 | Σ fund-source rows + "Not linked to a source" row = Panchayat income and expenses |
| R5 | Σ category rows = expenses; Σ project rows + "No project" = expenses |
| R6 | Σ days of a month = month; Σ months of a FY = FY; Σ days of a FY = FY = summary card |
| R7 | Monthly closing of March = yearly closing = next FY opening = CARRY_FORWARD (when closing is current) |
| R8 | Rollup = view (`finance_rollup_differences()` empty), on both posted and published bases |
| R9 | Taluka / district / state totals = Σ of their Panchayats |

### 5.3 Utilisation (D6, approved formula)

All percentages: `numeric`, rounded half-up to 1 decimal, returned as strings; zero denominator → `null`
("Not applicable"); values over 100 % are shown and flagged, never capped.

| Measure | Formula |
|---|---|
| Overall | Net posted expenses ÷ (Opening balance + Net posted receipts) × 100 |
| Fund source | Net posted expenses charged to the source ÷ (Opening of accounts dedicated to the source, **only when all the source's lines in the period are in such accounts** + net posted receipts from the source) × 100; otherwise receipts only, with the note "Opening balances cannot be attributed to this source; current-year receipts only" |
| Scheme | Net posted scheme expenses ÷ (Opening of accounts dedicated to the scheme + net posted scheme receipts and releases + net transfers into its dedicated accounts) × 100 — the same "available" quantity the D5 block uses |
| Sanction (secondary) | Scheme expenses ÷ posted sanctions × 100 (table column only) |

### 5.4 Worked example (also the golden test dataset)

Panchayat "Sample GP", first FY on the platform 2026-27. Figures to 30 June 2026.

**Fund accounts and INITIAL opening balances (posted, with evidence)**

| Account | Kind | Dedicated to | Opening 2026-27 |
|---|---|---|---|
| A1 15th FC Tied | BANK | source 15FC-TIED | 3,00,000.00 |
| A2 SBM-G | PFMS | scheme SBM-G | 1,40,500.00 |
| A3 Own funds | BANK | — | 7,50,000.00 |
| A4 Cash book | CASH | — | 50,000.00 |
| **Total** | | | **12,40,500.00** |

**Sanctions (posted; never income):** AL1 15FC-TIED 24,00,000; AL2 SBMG-CENTRAL (scheme SBM-G) 4,80,000;
AL3 SBMG-STATE (scheme SBM-G) 3,20,000.

**Posted entries**

| Id | Date | Kind | Account | Source / scheme | Category / project | Amount |
|---|---|---|---|---|---|---|
| R1 | 2026-04-18 | grant release (AL1, inst 1) | A1 | 15FC-TIED | | 12,00,000.00 |
| OR1 | 2026-04-30 | own revenue (property tax, Apr) | A4 | OWN | | 1,85,000.00 |
| E1 | 2026-04-25 | expense | A1 | 15FC-TIED | Water supply / Water tank | 4,50,000.00 |
| R2 | 2026-05-06 | grant release (AL2) | A2 | SBMG-C / SBM-G | | 3,60,000.00 |
| R3 | 2026-05-06 | grant release (AL3) | A2 | SBMG-S / SBM-G | | 2,40,000.00 |
| E2 | 2026-05-20 | expense | A2 | SBMG-C / SBM-G | Sanitation | 3,10,000.00 |
| E3 | 2026-05-28 | expense | A3 | OWN | Administrative | 35,500.00 |
| OR2 | 2026-05-31 | own revenue (water tax) | A4 | OWN | | 65,000.00 |
| T1 | 2026-06-01 | transfer A4 → A3 (cash deposited) | | | | 2,00,000.00 |
| R4 | 2026-06-02 | grant release (AL1, inst 2) | A1 | 15FC-TIED | | 12,00,000.00 |
| OR3 | 2026-06-02 | own revenue (rent) | A3 | OWN | | 20,000.00 |
| E4 | 2026-06-02 | expense | A1 | 15FC-TIED | Road construction / Road, Patel Falia | 6,80,000.00 |
| E5 | 2026-06-02 | expense | A4 | OWN | Maintenance | 12,250.00 |
| E6 | 2026-06-10 | expense (wrong amount) | A3 | OWN | Street lighting | 48,000.00 |
| E6R | 2026-06-10 | REVERSAL of E6 (same date, dims) | A3 | OWN | Street lighting | −48,000.00 |
| E7 | 2026-06-10 | expense (corrected) | A3 | OWN | Street lighting | 40,800.00 |

Pending (admin "pending" block only, never in totals): E9 2026-06-20, A3, Other, 25,000.00, SUBMITTED.

**Monthly (R6, R7)**

| Month | Income | Expenses | Net | Closing |
|---|---|---|---|---|
| Apr 2026 | 13,85,000.00 | 4,50,000.00 | 9,35,000.00 | 21,75,500.00 |
| May 2026 | 6,65,000.00 | 3,45,500.00 | 3,19,500.00 | 24,95,000.00 |
| Jun 2026 | 12,20,000.00 | 7,33,050.00 | 4,86,950.00 | 29,81,950.00 |
| **FY to date** | **32,70,000.00** | **15,28,550.00** | **17,41,450.00** | **29,81,950.00** |

Check: 12,40,500 + 32,70,000 − 15,28,550 = 29,81,950 ✓. Σ months = FY ✓.

**Daily (examples):** 1 Jun: income 0.00, expense 0.00 (the transfer is not income / expense).
2 Jun: income 12,20,000.00 (R4 + OR3), expense 6,92,250.00 (E4 + E5), net 5,27,750.00.
10 Jun: expense 40,800.00 (48,000 − 48,000 + 40,800), `expenseCount` 2, `reversalCount` 1.

**Fund accounts (R1, R2)**

| Account | Opening | Income | Transfer in | Expenses | Transfer out | Closing |
|---|---|---|---|---|---|---|
| A1 | 3,00,000.00 | 24,00,000.00 | 0.00 | 11,30,000.00 | 0.00 | 15,70,000.00 |
| A2 | 1,40,500.00 | 6,00,000.00 | 0.00 | 3,10,000.00 | 0.00 | 4,30,500.00 |
| A3 | 7,50,000.00 | 20,000.00 | 2,00,000.00 | 76,300.00 | 0.00 | 8,93,700.00 |
| A4 | 50,000.00 | 2,50,000.00 | 0.00 | 12,250.00 | 2,00,000.00 | 87,750.00 |
| **Σ** | **12,40,500.00** | **32,70,000.00** | **2,00,000.00** | **15,28,550.00** | **2,00,000.00** | **29,81,950.00** ✓ |

**Schemes (R3)**

| Scheme | Sanctioned | Attributable opening | Received | Spent | Remaining | Pending release |
|---|---|---|---|---|---|---|
| SBM-G | 8,00,000.00 | 1,40,500.00 (A2) | 6,00,000.00 | 3,10,000.00 | 4,30,500.00 | 2,00,000.00 |
| Not linked to a scheme | — | 11,00,000.00 | 26,70,000.00 | 12,18,550.00 | 25,51,450.00 | — |
| **Σ** | | **12,40,500.00** | **32,70,000.00** | **15,28,550.00** | **29,81,950.00** ✓ | |

**Fund sources (R4)**

| Source | Received | Spent | Utilisation | Basis |
|---|---|---|---|---|
| 15FC-TIED | 24,00,000.00 | 11,30,000.00 | **41.9 %** = 11,30,000 ÷ (3,00,000 + 24,00,000) | includes opening of A1 (single-source account) |
| SBMG-CENTRAL | 3,60,000.00 | 3,10,000.00 | **86.1 %** = 3,10,000 ÷ 3,60,000 | receipts only (A2 holds two sources) |
| SBMG-STATE | 2,40,000.00 | 0.00 | **0.0 %** | receipts only |
| OWN | 2,70,000.00 | 88,550.00 | **32.8 %** = 88,550 ÷ 2,70,000 | receipts only (A3, A4 not dedicated) |
| **Σ** | **32,70,000.00** | **15,28,550.00** ✓ | | |

**Utilisation**
* Overall: 15,28,550 ÷ (12,40,500 + 32,70,000) = 15,28,550 ÷ 45,10,500 = 0.33888… → **33.9 %**.
* Scheme SBM-G: 3,10,000 ÷ (1,40,500 + 6,00,000) = 0.41863… → **41.9 %**; sanction utilisation 3,10,000 ÷ 8,00,000 → **38.8 %** (38.75 rounded half-up).

**Categories (R5):** Road construction 6,80,000 (44.5 %), Water supply 4,50,000 (29.4 %), Sanitation 3,10,000
(20.3 %), Street lighting 40,800 (2.7 %), Administrative 35,500 (2.3 %), Maintenance 12,250 (0.8 %); Σ 15,28,550 ✓.
(Rounded shares need not add up to exactly 100.0; amounts always do.)

**Projects:** Water tank 4,50,000 of estimate 5,00,000 → 90.0 %; Road, Patel Falia 6,80,000 of 8,40,000 → 81.0 %.

**Public (published basis).** Published: opening balances and everything dated to 31 May; June entries posted but
not yet published. Public figures: opening 12,40,500, income 20,50,000, expenses 7,95,500, **Published balance
24,95,000**, labelled "Published records only / માત્ર પ્રકાશિત નોંધો", with `coverage.publishedThrough` = the date of
the last publication. No mention of the June amounts or counts.

### 5.5 Blocked postings (D5, D10)

* **Scheme overspend (D5):** E8, 15 Jun, A2, SBM-G, 5,00,000.00. Available SBM-G = 1,40,500 + 6,00,000 − 3,10,000 =
  4,30,500.00 → refused `SCHEME_FUNDS_EXCEEDED` (details: available 430500.00, requested 500000.00). 4,30,500.00
  exactly would be accepted; 4,30,500.01 refused.
* **Backdated cash overdraft (D10):** a cash expense of 95,000.00 dated 1 May from A4. A4 had 2,35,000 on 1 May, but
  after the 1 June deposit (−2,00,000) and E5 its balance is 87,750.00; the lowest balance from 1 May on is
  87,750.00 → refused `ACCOUNT_BALANCE_INSUFFICIENT`, because accepting it would make the already-posted 1 June
  deposit an overdraft.

### 5.6 Year closing and a later correction (D3)

1. After 31 March 2027 (assume no further entries), the Talati prepares the 2026-27 closing (preview →
   DRAFT → SUBMITTED → APPROVED by the Sarpanch → POSTED). The DB checks nothing is pending (E9 must be posted or
   deleted first) and that the stored totals equal the ledger: opening 12,40,500.00, income 32,70,000.00, expenses
   15,28,550.00, closing 29,81,950.00.
2. Posting writes CARRY_FORWARD v1 for 2027-28: A1 15,70,000.00, A2 4,30,500.00, A3 8,93,700.00, A4 87,750.00.
3. In May 2027 the audit finds E5 was 12,520.00, not 12,250.00. 2026-27 is closed, so: E5R (REVERSAL, dated 2 June 2026)
   + E5A (ADJUSTMENT, 12,520.00, dated 2 June 2026, bill attached, reason). A4 stays positive (87,480.00), so D10 allows it.
4. The 2026-27 closing is now out of date (`financial_year_closing_is_current` = false; dashboard: "2026-27 changed
   after closing: re-closing required"). Closing v2 (reason required) totals expenses 15,28,820.00, closing
   29,81,680.00 and writes CARRY_FORWARD v2 for every account (A4 87,480.00 supersedes 87,750.00). v1 stays in history.

---

## 6. API contracts

Conventions as in ARCHITECTURE.md: `/api/v1`, JSON, money as 2-decimal strings, `Accept-Language` en / gu,
errors `{ error: { code, message, details } }`, every write audited with actor and request id.

### 6.1 Admin — entry and workflow (`/api/v1/admin/finance/...`)

Scope: every call names or implies a Panchayat; the caller's permission must cover it, and if the role assignment
is limited to fund accounts (D7), the entry's account(s) must be among them (`OUT_OF_SCOPE` / `FUND_ACCOUNT_NOT_PERMITTED`).

| Method & path | Permission | Notes |
|---|---|---|
| `GET /fund-accounts?gramPanchayatId=` | finance.read | masked `accountNumberLast4` only |
| `POST /fund-accounts` | finance.accounts.manage | `{ gramPanchayatId, code, name{en,gu}, kind, bankName?, accountNumberLast4?, fundSourceId?, schemeId?, firstFinancialYear, openedOn? }` |
| `PATCH /fund-accounts/{id}` | finance.accounts.manage | name, bank name, order; dedication / code / first FY frozen once used |
| `POST /fund-accounts/{id}/close` | finance.accounts.manage | `{ closedOn, reason }`; zero balance required |
| `GET /fund-accounts/{id}/statement?financialYear=` | finance.read | opening, dated lines, running balance, closing |
| `POST /fund-accounts/{id}/opening-balances` | finance.create | INITIAL `{ amount, reason, evidenceFileId }`; correction: `{ supersedesId, amount, reason, evidenceFileId }` |
| `PUT /admin/role-assignments/{id}/fund-accounts` | roles.assign + finance.accounts.manage | `{ fundAccountIds: [] }` (empty = all accounts) |
| `GET/POST /expense-categories`, `PATCH /expense-categories/{id}`, `POST …/{id}/deactivate`, `POST …/{id}/reactivate`, `PUT /expense-categories/order` | finance.categories.manage (GET: finance.read) | platform or state categories; en + gu required |
| `GET/POST /allocations`, `GET/PATCH/DELETE /allocations/{id}` | finance.read / finance.create | PATCH / DELETE drafts only |
| `GET/POST /releases`, `…/{id}` | as above | `{ allocationId, fundAccountId, installmentNumber, amount, releasedOn, receivedOn, transactionReference?, documentFileId? }` |
| `GET/POST /receipts`, `…/{id}` | as above | `{ revenueType, fundAccountId, fundSourceId?, schemeId?, amount, receivedOn, periodStart, periodEnd, referenceNumber?, description?, documentFileId? }` |
| `GET/POST /expenses`, `…/{id}` | as above | `{ fundAccountId, categoryId, fundSourceId?, schemeId?, projectId?, budgetLineId?, description{en,gu}, amount, paymentDate, paymentMode, voucherNumber?, transactionReference?, payeeName?, invoiceDate?, invoiceNumber?, billFileId? }` |
| `GET/POST /transfers`, `…/{id}` | finance.read / finance.transfer | `{ fromFundAccountId, toFundAccountId, amount, transferredOn, transactionReference?, description?, documentFileId? }` |
| `POST /{collection}/{id}/submit` | finance.create | collection ∈ allocations, releases, receipts, expenses, transfers, opening-balances, year-closings |
| `POST /{collection}/{id}/verify` | content.verify (when the workflow policy requires it) | |
| `POST /{collection}/{id}/approve` · `/reject` `{ comment }` | finance.approve | approver ≠ submitter (`SELF_APPROVAL_NOT_ALLOWED`); reject returns to DRAFT |
| `POST /{collection}/{id}/post` | finance.post | APPROVED → POSTED; runs D5 / D10 / sanction / closed-year rules |
| `POST /{collection}/{id}/publish` · `/unpublish` `{ reason }` | finance.publish | POSTED only; never changes admin totals |
| `POST /publications` | finance.publish | `{ gramPanchayatId, through: "2026-05-31" }` publishes all posted, unpublished entries dated up to that day |
| `POST /{collection}/{id}/reversal` | finance.create | `{ reason, documentFileId? }` → DRAFT reversal copying amount, date and dimensions; then the same workflow |
| `POST /{collection}` with `entryType: "ADJUSTMENT"` | finance.create | reason + evidence required |
| `POST /year-closings/preview` | finance.year.close | `{ gramPanchayatId, financialYear }` → totals per account, blockers (pending entries, previous year open), no write |
| `POST /year-closings` | finance.year.close | creates DRAFT closing from the preview (re-closing: `{ supersedesId, reason }`) |
| `GET /year-closings?gramPanchayatId=` | finance.read | versions, `isCurrent` |
| `GET /reconciliation?gramPanchayatId=&financialYear=` | finance.read | R1–R8 results; any failure listed with amounts |

Example — post an expense that exceeds scheme funds:

```http
POST /api/v1/admin/finance/expenses/019…/post
```
```json
{ "error": { "code": "SCHEME_FUNDS_EXCEEDED",
    "message": "Swachh Bharat Mission (Grameen) has ₹4,30,500.00 available; this payment is ₹5,00,000.00.",
    "details": { "schemeId": "019…", "available": "430500.00", "requested": "500000.00" } } }
```
HTTP 422. Nothing is written.

### 6.2 Analytics — admin and public

Paths and query parameters as in FINANCE-DASHBOARD.md §3.1, plus:

| Admin | Public | |
|---|---|---|
| `GET /admin/finance/analytics/fund-accounts` | — | per-account opening, flows, closing, `isLegacy` |
| `GET /admin/finance/analytics/sources` | `…/finance/analytics/fund-distribution` | received, spent, ratio with basis |

Envelope `meta` (both audiences): `scope`, `filters`, `period`, `basis` (`POSTED` | `PUBLISHED`), `coverage`
(public: `{ label: {en, gu}, publishedThrough, asOf }`; admin: null), `openingBalanceStatus` (`CLOSED` = from a current
carry-forward, `PROVISIONAL` = previous year not closed, `OUT_OF_DATE` = closing needs re-closing), `currency`,
`language`, `asOf`, `ledgerVersion`.

Public responses never contain: payee, voucher, UTR / cheque / reference numbers, account details, bills, workflow
states, actors, pending items or counts (D8, §7.7 of the dashboard document).

### 6.3 Percentages always carry their basis (D6)

```json
"fundUtilization": {
  "percent": "33.9",
  "numerator":   { "label": "Net posted expenses", "amount": "1528550.00" },
  "denominator": { "label": "Total available funds = opening balance + posted receipts", "amount": "4510500.00",
                   "parts": { "openingBalance": "1240500.00", "receipts": "3270000.00" } },
  "formula": "NET_EXPENSES / (OPENING_BALANCE + RECEIPTS) × 100",
  "basis": "POSTED",
  "includesOpeningBalance": true,
  "notes": []
}
```

Source row example with the limitation note:

```json
{ "fundSourceId": "019…", "code": "OWN", "received": "270000.00", "spent": "88550.00",
  "utilization": { "percent": "32.8",
    "numerator":   { "label": "Net posted expenses charged to this source", "amount": "88550.00" },
    "denominator": { "label": "Posted receipts from this source", "amount": "270000.00" },
    "formula": "SOURCE_EXPENSES / SOURCE_RECEIPTS × 100", "basis": "POSTED", "includesOpeningBalance": false,
    "notes": [{ "code": "OPENING_NOT_ATTRIBUTABLE",
                "text": "Opening balances cannot be attributed to this source; current-year receipts only." }] } }
```

`percent: null` with note `NOT_APPLICABLE` when the denominator is zero; note `OVER_100` when above 100 %.
Clients display the formula / notes in a tooltip and in the table and CSV views.

### 6.4 New error codes

| Code | HTTP | Raised by |
|---|---|---|
| `ENTRY_POSTED_IMMUTABLE` | 409 | change to a posted record |
| `SCHEME_FUNDS_EXCEEDED` | 422 | D5 |
| `ACCOUNT_BALANCE_INSUFFICIENT` | 422 | D10 |
| `RELEASE_EXCEEDS_SANCTION`, `ALLOCATION_NOT_POSTED` | 422 | sanctions |
| `FINANCIAL_YEAR_CLOSED`, `YEAR_CLOSING_BLOCKED`, `YEAR_CLOSING_MISMATCH` | 409 / 422 | D3 |
| `FUND_ACCOUNT_NOT_USABLE`, `FUND_ACCOUNT_DEDICATED`, `FUND_ACCOUNT_NOT_EMPTY`, `FUND_ACCOUNT_IN_USE`, `OPENING_BALANCE_REQUIRED` | 422 | accounts |
| `FUND_ACCOUNT_NOT_PERMITTED` | 403 | D7 limits |
| `SCHEME_NOT_APPLICABLE`, `SCHEME_MISMATCH`, `CATEGORY_INACTIVE`, `CATEGORY_IN_USE`, `REVERSAL_MISMATCH` | 422 | references |
| `WORKFLOW_TRANSITION_INVALID`, `SELF_APPROVAL_NOT_ALLOWED` | 409 / 403 | workflow |

The exception filter maps a 23514 whose message starts with one of these codes to that code; any other 23514 stays
`CONSTRAINT_VIOLATION` (existing behaviour). Raw DB `detail` is never returned.

---

## 7. Migration plan (after approval only)

1. **Approval** of this document (D1–D13 are approved; the final schema itself still awaits explicit approval).
2. Copy `docs/stage7-review/schema/*` into `prisma/schema/`; create
   `prisma/migrations/20261215000000_finance_enums`, `…01_finance_structure`, `…02_finance_rules` from the three draft
   files. (Back up `prisma/schema` first, as for v0.3.)
3. Run, **on the embedded test database only**: the existing drift test (migrations = schema), all v0.1–v0.3 tests,
   and the new tests of §8. Fix and re-run until green; report the actual results to you.
4. Bad-data fixtures for every pre-flight check (`test/db/fixtures/bad-data-v04/`) prove the migration refuses bad
   data and leaves the v0.3 database unchanged.
5. Any real environment: database backup (`pg_dump`) → `prisma migrate deploy` → `finance_rollup_differences()` must
   be empty → application release. Rollback = restore the backup (the migration has no down script; parts 2–3 run in
   one transaction each, so a failure leaves the database at the previous part).
6. Post-migration task for Panchayats with v0.2 data: create real fund accounts with INITIAL balances; move
   migrated drafts from LEGACY to a real account; confirm or correct `receivedOnEstimated` rows (reversal + new entry).

**What the migration does to existing data** (no row is deleted):

| v0.2 data | After v0.4 |
|---|---|
| PUBLISHED finance rows | POSTED + PUBLISHED, `postedAt` = `publishedAt`, `postedById` null ("migrated") |
| DRAFT / SUBMITTED / VERIFIED / APPROVED | same posting status, UNPUBLISHED |
| `expenses.category` | kept as `legacyCategory`; `categoryId` mapped (CIVIL_WORKS → Village development, ADMINISTRATION → Administrative expenses, others same name) |
| `revenue_receipts` | `receivedOn` = `periodEnd`, `receivedOnEstimated` = true |
| posted releases without `receivedOn` | `receivedOn` = `releasedOn`, `receivedOnEstimated` = true |
| money rows | assigned to the Panchayat's LEGACY account |
| — | rollup backfilled from the view and checked equal |

Pre-flight refusals (`v0.4: …`): ARCHIVED finance rows; malformed allocation FY; expense FY ≠ FY of payment date;
receipt FY ≠ FY of period end; reversal dated differently from its original; releases above sanction; published
release of an unpublished allocation.

---

## 8. Automated test plan

DB tests (SQL fixtures, as for v0.2 / v0.3) and API e2e tests (Jest + embedded Postgres + Redis), written in the
implementation step. The worked example of §5.4 is the golden dataset: every number in §5 is asserted exactly.

**D2 — date received**
1. Receipt received 31-03-2027, entered 02-04-2027 → FY 2026-27, March; `createdAt` in April untouched.
2. `financialYear` ≠ FY(`receivedOn`) → rejected; `receivedOn` < `periodStart` → rejected.
3. Release without `receivedOn` cannot be posted; a sanction alone adds nothing to income on any chart.
4. FY boundary: entries on 31-03 and 01-04 fall in different years on daily, monthly, yearly and summary.
5. Reversal must have the original's date; migrated estimated rows are listed by the admin endpoint.

**D5 — schemes**
1. Expense scheme auto-filled from project; mismatching scheme rejected; later change of the project's scheme does not
   alter posted expenses.
2. Scheme of another state / Panchayat, or archived, rejected for new rows; existing posted rows keep it; scheme delete
   blocked by FK.
3. Posting exactly the available amount succeeds; one paisa more fails with `SCHEME_FUNDS_EXCEEDED`, nothing written.
4. Release reversal, receipt reversal, transfer out of a scheme account and lowering an INITIAL balance are each blocked
   when they would make scheme funds negative.
5. Concurrency: two parallel postings that each fit but together exceed → exactly one succeeds.
6. Expenses without a scheme are never blocked by D5; dedicated scheme account refuses untagged entries.
7. R3 reconciliation on the golden and on randomised datasets.

**D6 — utilisation**
1. Golden values: 33.9, 41.9, 86.1, 0.0, 32.8, 41.9 (scheme), 38.8 (sanction).
2. Rounding half-up: 1,000 ÷ 16,000 = 6.25 → "6.3"; zero denominator → `null` + `NOT_APPLICABLE`; > 100 % shown and flagged.
3. Reversals and adjustments netted; sanctioned-but-unreleased never in the denominator.
4. Single-source rule: opening included only when all the source's lines are in accounts dedicated to it; note present otherwise.
5. Every percentage in every response has numerator, denominator, formula and basis.

**Reconciliation and time consistency (additional requirements 1–2)**
* R1–R9 on the golden dataset, and on 200 seeded random datasets (random dates incl. FY boundaries, reversals,
  adjustments, transfers, publish / unpublish) for both bases.
* `finance_rollup_differences()` empty after every scenario; a hand-corrupted rollup row is detected and repaired by the job.

**Other rules:** posted immutability (update / delete refused, publication allowed even after the account closed);
D10 including the backdated example; closed-year rules and re-closing versions; LEGACY account refuses new entries
but allows reversals; category rules; D7 per-account limits; public responses contain no private fields and no
unpublished amounts; Gujarati labels; money always strings.

---

## 9. Cross-check of the rules against each other (your checklist)

| Scenario | Result of the check |
|---|---|
| FY opening / closing balances | Opening is computed from INITIAL + earlier lines, so it exists for every year, closed or not; closing = opening + flows by definition (CHECK on stored closings). |
| Automatic carry-forward | Written only by the posting of a closing, by trigger, for every account, equal to the computed balance; re-closing adds versions. *Fixed in this review:* a new account cannot start inside a closed year (it would have changed that year's attested totals without a re-closing). |
| Many date-wise entries | Rollup is per day per dimension; any number of entries on a day sum exactly; reversals land on the original's day. |
| Fund-account balances | Every money row has exactly one account (two for transfers); R1 holds by construction. |
| Scheme-wise funds | One "available" formula used by the D5 block, the scheme chart and scheme utilisation. *Fixed:* migrated expenses no longer receive a scheme (would have made schemes negative and blocked all new spending). |
| Fund transfers | Not income / expense; move scheme funds when a scheme-dedicated account is involved. *Fixed:* a source-dedicated account transfers only within its source (keeps D6 attribution valid); transfers may be ADJUSTMENT so a reversed transfer in a closed year can be re-entered. |
| Reversals and adjustments | Exact mirrors (date and all dimensions) so every breakdown nets; adjustments need reason + evidence; both allowed in closed years, which then show "re-closing required". |
| Cash basis | Only received money (releases, receipts) and paid money (expenses) count; sanctions and invoices are informational. |
| POSTED vs PUBLISHED | Separate columns and separate rollup measures. *Fixed:* publishing / unpublishing a posted entry no longer re-runs draft-time checks (it failed if the account had since been closed). |
| LEGACY records | Kept, posted, counted in totals; no new entries; reversals allowed; no opening balance; exempt from D10. *Fixed:* a closing CHECK that would have blocked years with LEGACY data removed, and LEGACY history no longer forces closings of pre-platform years. |
| Utilisation | Uses the same rollup sums; basis object everywhere. |

## 10. Remaining issues and limitations (known, documented)

1. **Not yet executed.** The SQL has been checked with PostgreSQL 17's own parser (all statements, and the bodies of
   the SQL-language functions). The 20 PL/pgSQL trigger bodies were **not** syntax-checked: the parser build available
   offline has no PL/pgSQL entry point. They are first compiled and exercised when the migration is run against the
   embedded test database in step 3 of §7, after your approval.
2. Source-wise utilisation cannot include opening balances of shared accounts (approved limitation, D6), and is shown
   with the note.
3. Taluka / district / state charts sum per-Panchayat daily rows (~14,000 Panchayats in Gujarat). If a measured
   state-wide query exceeds the target, a monthly rollup maintained by the same trigger is the planned addition; the
   calculation does not change.
4. A correction posted into a closed year changes reports immediately; the year shows "re-closing required" until the
   new closing version is posted (by design: reports always follow the ledger).
5. Refunds actually received later (not errors) are recorded as income, not as reversals; a dedicated refund type can
   be added later without schema changes to existing rows.

## 11. Test-database run (2026-12-07)

Run on the embedded PostgreSQL 17 test databases only (`npm run verify`; nothing else was migrated).

**Corrections found by the first run** (all applied to both `prisma/migrations/` and `migration-draft/`, which remain identical):

| # | Problem | Fix |
|---|---|---|
| 1 | Permission catalogue insert filled `createdAt` instead of the required `updatedAt` (migration stopped) | column corrected |
| 2 | Rows published under v0.1 have no `publishedAt`, so the new "PUBLISHED needs a publication time" CHECK failed | migration fills `publishedAt` (like `postedAt`) from the row's last update |
| 3 | The allocation FY-format pre-flight and part 3's FY-format CHECKs on allocations / expenses duplicated v0.1 CHECKs (the bad data cannot exist) | duplicates removed; scenario removed |

Test mistakes corrected (rules unchanged): the D10 opening-balance test used an account that never goes negative
(now A3, which pays before it receives); a fixture role assignment set scope columns that a Panchayat scope forbids.

**Results**

| Suite | Result |
|---|---|
| typecheck, lint, format, build, smoke | passed |
| unit | 61 / 61 |
| e2e | 97 / 97 (88 before + 9 new) |
| — v0.4 migrated-data checks (`finance-v04-preservation.sql`) | 19 assertions passed |
| — golden dataset + D1–D13 rules (`finance-v04-checks.sql`) | 121 assertions passed: every figure of §5.4 (monthly, daily, accounts, schemes, sources, categories, projects, public basis, D6 percentages), immutability, publication, D2 dates and FY boundary, reversals, adjustments, D5 blocks, D10, LEGACY, dedicated accounts, sanctions, categories, D7 limits, audit, closing, carry-forward, correction and re-closing, rollup = view |
| — v0.4 bad-data refusals | 6 / 6 (v0.3 left untouched) |
| — D5 concurrency (two parallel postings) | passed; **mutation check:** with the scheme lock removed the test fails, so it detects a missing lock |
| — schema drift (migrations = Prisma schema) | passed |

**Still to do in Stage 7** (not part of this migration): finance entry / workflow APIs, analytics service and
endpoints (§6), the error-code mapping, the API tests of §8 (including the D6 `ratio` objects and public-field
privacy), and the nightly reconciliation job.
