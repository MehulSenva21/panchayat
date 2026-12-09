# Finance backend (Stage 7)

Status: **implemented and verified on the test database** (2026-12-07), including the CSV / PDF financial exports
(§2.4) and the review decisions of 2026-12-07 on reconciliation, verification, performance testing and bulk
publication (§8). The design and decisions D1–D13 are in `docs/FINANCE-DASHBOARD.md` and
`docs/stage7-review/DESIGN.md`. The schema is in migration `20261215000002`; the export work changed no schema. This
document describes the API layer built on that schema.

All money is sent and returned as **decimal strings with two places** (`"40800.00"`). It is never a float. Dates are
`YYYY-MM-DD`. The financial year runs from 1 April to 31 March and is written `2026-27`. Every route is versioned
(`/v1/...`). Swagger at `/docs` lists every route below with its DTOs.

## 1. Architecture

```
src/modules/finance/
├── finance.module.ts                 module wiring, BullMQ queue "finance-reconciliation"
├── finance-entries.controller.ts     admin/finance/{collection}: create, edit, workflow, reversal, history
├── finance-setup.controller.ts       fund accounts, opening balances, D7 limits, categories, year closing,
│                                     publication, reconciliation
├── finance-analytics.controller.ts   admin analytics + transactions; public analytics + transactions
├── finance-export.controller.ts      admin and public CSV / PDF report downloads
├── entries.service.ts                create / update draft / soft-delete draft / reverse / list / get / history /
│                                     bulk publication
├── workflow.service.ts               submit → (verify) → approve | reject → post → publish / unpublish
├── verification-policy.ts            whether approval needs VERIFIED first (Release 1: never; state hook)
├── setup.service.ts                  fund accounts, statement, opening balances, categories, year closing
├── analytics.service.ts              every dashboard figure (admin and public)
├── ledger-query.ts                   the single SQL path all figures go through
├── reconciliation.service.ts         read-only consistency checks + stored reports
├── reconciliation.processor.ts       nightly scheduler (Asia/Kolkata) and worker
├── finance-access.service.ts         Panchayat scope, D7 fund-account limits, acting role
├── finance-errors.ts                 DB rule text → API error code, status and safe details
├── collections.ts                    per-collection spec (model, date field, account fields, permissions)
├── money.ts, fiscal.ts               decimal arithmetic, ratios; financial-year and date helpers
├── export/
│   ├── export.service.ts             context + permissions, builds the report, renders, audits admin exports
│   ├── report-builders.ts            analytics results → report sections (copies values; no arithmetic)
│   ├── report-model.ts               report / column types, bilingual titles, headers, notes, enum labels
│   ├── csv-renderer.ts               UTF-8 BOM, CRLF, RFC 4180 quoting, formula-injection guard
│   ├── pdf-renderer.ts               pdfkit A4 tables, repeated headers, footers, page X of Y
│   ├── text-runs.ts                  Gujarati / Latin script runs for the two fonts
│   └── format.ts                     INR grouping, DD-MM-YYYY, month names, India time
└── dto/                              class-validator DTOs (common, entries, setup, analytics, export)

src/assets/fonts/                     Noto Sans + Noto Sans Gujarati (SIL OFL 1.1), copied to dist/ by nest build
```

**The database is the source of truth.** The financial rules (D1–D13) are enforced by triggers and constraints in
PostgreSQL. The API does not reimplement them. It checks the inputs and then lets the database accept or refuse the
write:

| Rule | Enforced by | API behaviour |
|---|---|---|
| Only POSTED entries count (D1) | `finance_ledger_entries` view, `finance_daily_totals` rollup | analytics read only those |
| Posting ≠ publishing (D2) | separate `postingStatus` / `publicationStatus` | separate endpoints and permissions |
| Year closing, carry-forward (D3) | closing triggers, `financial_year_is_closed` | `year-closings` endpoints |
| Posted entries immutable; corrections by reversal + adjustment (D4) | immutability trigger | `ENTRY_POSTED_IMMUTABLE`, `/reversal`, `entryType: ADJUSTMENT` |
| Scheme funds (D5) | posting trigger with row lock | `SCHEME_FUNDS_EXCEEDED` |
| Utilisation definition (D6) | `ledger-query.ts` + `money.ratio()` | ratio object with formula, parts, notes |
| Fund-account permissions (D7) | `role_assignment_fund_accounts` | `FinanceAccessService` filters every list and figure |
| Public sees published only (D8) | `basis = PUBLISHED` | public controller has no other basis |
| No negative balance, also backdated (D10) | `fund_account_min_balance_from` under an account lock | `ACCOUNT_BALANCE_INSUFFICIENT` |
| LEGACY account (D12) | `fund_accounts_guard` | LEGACY is counted and reversible, but takes no new entries |

**Concurrency.**
- Posting is a conditional `UPDATE … WHERE status = 'APPROVED'`, so only one of two simultaneous posts succeeds. The
  other gets `ENTRY_ALREADY_POSTED`.
- The DB triggers lock the scheme row and the fund-account row. This means two postings that each fit, but together
  exceed the funds, cannot both pass.

**Auditing.** Every write runs in `withActor(...)`, and the `rbac_audit` triggers record each row change with the
actor and request id. Workflow steps also write a `verification_records` row. That row holds the acting role, the
scope level and a SHA-256 snapshot hash of the entry.

- **Bulk publication** writes one batch entry (`finance.publication`, `entityId` = `batchId`). Its `changes` hold
  `through`, `publishedAt`, the counts and **`entryIds`**: the id of every record it published, per kind. The
  database's per-row audit entry for each published record carries the same request id. `GET …/:id/history`
  returns `publicationBatches` for the entry: batches that list its id (`matchedBy: ENTRY_ID`). Batches recorded
  before the id lists existed are found through the shared request id (`matchedBy: REQUEST_ID`). Existing audit
  history is not changed.
- **Admin exports** write a `finance.export` entry: report, format, scope, period, filters, page and the SHA-256 of
  the file. The same report id and hash are returned in the `X-Report-Id` and `X-Content-SHA256` headers and the id is
  printed on every PDF page.

## 2. Endpoints

### 2.1 Transactions: `/v1/admin/finance/...`

`{collection}` is one of `allocations | releases | receipts | expenses | transfers | opening-balances | year-closings`.

| Method & path | Permission | Notes |
|---|---|---|
| `POST allocations`, `releases`, `receipts`, `expenses`, `transfers` | `finance.create` (transfers: `finance.transfer`) | creates a DRAFT; the financial year is derived from the date |
| `PATCH {same}/:id` | same | DRAFT only |
| `GET :collection` | `finance.read` | filters: `gramPanchayatId`, `financialYear`, `postingStatus`, `publicationStatus`, `fundAccountId`, `from`, `to`, paging |
| `GET :collection/:id` | `finance.read` | includes its reversal, if any |
| `GET :collection/:id/history` | `finance.read` | workflow steps (role, comment, snapshot hash) + audit log |
| `DELETE :collection/:id` | create permission of the collection | soft delete, DRAFT only; never for opening balances or closings |
| `POST :collection/:id/reversal` | create permission | `{reason, documentFileId?}`; mirrors a POSTED entry on its date as a new DRAFT |
| `POST :collection/:id/submit` | create permission | DRAFT → SUBMITTED |
| `POST :collection/:id/verify` | `content.verify` | optional in Release 1: SUBMITTED → VERIFIED (see `FinanceVerificationPolicy`) |
| `POST :collection/:id/approve` | `finance.approve` | SUBMITTED/VERIFIED → APPROVED; never by the submitter |
| `POST :collection/:id/reject` | `finance.approve` | `{comment}` (3–2000 chars) → back to DRAFT |
| `POST :collection/:id/post` | `finance.post` (closings: `finance.year.close`) | APPROVED → POSTED; DB rules run here |
| `POST :collection/:id/publish`, `/unpublish` | `finance.publish` | POSTED only; changes public figures only |

An **authorised adjustment** is a normal create with `entryType: "ADJUSTMENT"`. It also needs `correctionReason`
and an evidence document (`billFileId` for expenses, `documentFileId` / receipt scan for the others). It is a
standalone line that goes through the same workflow. A posted entry itself is corrected only by `/reversal` followed
by a new entry or adjustment.

### 2.2 Setup, closing, publication, reconciliation: `/v1/admin/...`

| Method & path | Permission |
|---|---|
| `GET finance/fund-accounts` (balances included) | `finance.read` |
| `POST finance/fund-accounts`, `PATCH …/:id`, `POST …/:id/close` | `finance.accounts.manage` |
| `GET finance/fund-accounts/:id/statement?from&to` | `finance.read` |
| `GET / POST finance/fund-accounts/:id/opening-balances` | `finance.read` / `finance.create` |
| `PUT role-assignments/:id/fund-accounts` (D7 limit) | `roles.assign` + `finance.accounts.manage` |
| `GET finance/expense-categories`; `POST`, `PATCH :id`, `PUT order`, `POST :id/deactivate`, `POST :id/reactivate` | `finance.read` / `finance.categories.manage` |
| `POST finance/year-closings/preview`, `POST finance/year-closings` | `finance.year.close` |
| `GET finance/year-closings` | `finance.read` |
| `POST finance/publications` (`{gramPanchayatId, through}`, bulk publish of posted entries; returns `batchId` and counts) | `finance.publish` |
| `GET finance/reconciliation?gramPanchayatId` (run now, not stored) | `finance.read` |
| `POST finance/reconciliation/runs`, `GET finance/reconciliation/runs` (stored reports) | `finance.read` |

### 2.3 Analytics

Admin: `/v1/admin/finance/analytics/<name>` (`finance.read`). Public: `/v1/public/panchayats/:gramPanchayatId/finance/analytics/<name>` (no sign-in).

| Name | Admin | Public | Content |
|---|:-:|:-:|---|
| `summary` | ✓ | ✓ | opening, income, expenses, net, closing, counts, fund utilisation; admin also gets transfers and pending entries |
| `daily` | ✓ | ✓ | every day of the period (≤ 366 days) with opening/closing, income, expenses, counts; totals |
| `running-balance` | ✓ | ✓ | daily closing balance series |
| `monthly` | ✓ | ✓ | per month; Σ months = period |
| `yearly` | ✓ | ✓ | FY comparison (`years=2025-26,2026-27` or FY ± 2), closing status |
| `balances` | ✓ | ✓ | opening/closing report for a FY incl. closing record and carry-forward (admin: per account) |
| `fund-accounts` | ✓ | – | per-account opening, flows, closing; Σ accounts = Panchayat |
| `sources` | ✓ | – | per fund source: received, spent, sanctioned, attributable opening, utilisation |
| `fund-distribution` | ✓ | ✓ | receipts share by source / funding level |
| `scheme-utilization` | ✓ | ✓ | sanctioned, released, available, spent, remaining, utilisation, sanction utilisation |
| `expense-categories` | ✓ | ✓ | amount and share per category |
| `project-expenditure` | ✓ | ✓ | spent vs estimate per project (public: published projects only) |
| `/transactions` (no `analytics/`) | ✓ | ✓ | drill-down list; public: published income/expense, public fields only |

**Filters:**
- Admin and public:
  - period: `financialYear`, `month` (`2026-05`) or `from` + `to`; the default is the current FY;
  - `fundSourceId`, `schemeId`, `categoryId`, `lang`, `years`.
- Admin only:
  - scope: `gramPanchayatId`, or `scopeLevel` + `scopeId` for taluka, district or state;
  - `fundAccountId`, `projectId`.

Every response is `{data, meta}`. `meta` contains:
- `scope`, `filters`, `period`;
- `basis` (`POSTED` admin / `PUBLISHED` public);
- `openingBalanceMode`, `openingBalanceStatus` (`CLOSED` / `OUT_OF_DATE` / `PROVISIONAL`);
- `currency`, `language`, `asOf`;
- `ledgerVersion` (a cache key);
- for public responses, `coverage`: `{label: {en, gu}, text, publishedThrough, lastPublishedAt, asOf}`.

### 2.4 Exports (CSV and PDF)

Admin: `GET /v1/admin/finance/exports/:report` (`finance.read` **and** `reports.read`, both covering the scope).
Public: `GET /v1/public/panchayats/:gramPanchayatId/finance/exports/:report` (no sign-in).

| `:report` | Title (EN / GU) | Built from (the dashboard endpoint) | Admin | Public |
|---|---|---|:-:|:-:|
| `daily` | Daily income and expense report / દૈનિક આવક અને ખર્ચ અહેવાલ | `daily` (≤ 366 days) | ✓ | ✓ |
| `monthly` | Monthly financial report / માસિક નાણાકીય અહેવાલ | `monthly` | ✓ | ✓ |
| `yearly` | Financial-year report / નાણાકીય વર્ષ અહેવાલ | `yearly` | ✓ | ✓ |
| `balances` | Opening balance, receipts, expenses and closing balance | `summary` + `balances` | ✓ | ✓ |
| `fund-accounts` | Fund-account-wise report | `fund-accounts` | ✓ | – (404) |
| `fund-sources` | Funding-source-wise report | `sources` / `fund-distribution` | ✓ | ✓ |
| `schemes` | Scheme-wise utilisation report | `scheme-utilization` | ✓ | ✓ |
| `expense-categories` | Expense-category report | `expense-categories` | ✓ | ✓ |
| `projects` | Project-wise expenditure report | `project-expenditure` | ✓ | ✓ |
| `transactions` | Transaction detail report | `summary` (totals for all pages) + `transactions` | ✓ | ✓ |

**Query parameters.** Every analytics filter of §2.3, with the same meaning and defaults (admin: scope,
`fundAccountId`, `projectId` too), plus:
- `format`: `csv` (default) or `pdf`;
- `lang` / `Accept-Language`: language of names and labels in the data; headings are always in both languages;
- `transactions` only: `direction`, `page` (default 1) and `pageSize` (default 1,000, maximum **5,000** rows per
  file). Larger selections are downloaded page by page; the "all pages" totals are in every file.

**Response.** The file, with `Content-Disposition: attachment; filename="gp-finance-<report>-<scope>-<from>_<to>[-p<page>][-internal].<csv|pdf>"`,
`X-Report-Id`, `X-Content-SHA256` and, for `transactions`, `X-Total-Count`, `X-Page`, `X-Total-Pages`. Admin files are
`Cache-Control: private, no-store`; public files `public, max-age=60`. Errors are the usual JSON envelope (an unknown
report or format is `400 VALIDATION_FAILED`; `pageSize` above 5,000 is 400).

**Every report shows:**
- the title in English and Gujarati;
- the Gram Panchayat (or taluka / district / state) name;
- the financial year(s) and the period (DD-MM-YYYY);
- the filters, by name;
- the records included ("Posted records (internal)" or "Published records only");
- public reports: "Published up to" and "Last published on";
- the opening-balance status, the currency (Indian Rupee, ₹, INR) and, for transactions, rows X–Y of N with the page;
- when it was generated (India time), by whom (admin: the user; public: "Public transparency portal"), the report id
  and, for admin, the ledger version;
- one table per section with a bilingual header row and, where the dashboard returns totals, a **Total / કુલ** row;
- notes: reversals and adjustments, transfers, the utilisation formula, and a confidentiality note on admin
  transaction reports.

**CSV.** UTF-8 with a byte-order mark (Excel then reads Gujarati correctly), CRLF line ends, RFC 4180 quoting.
Amounts are always plain decimals (`12500.00`): no ₹ symbol, grouping or other formatting inside an amount cell
(decision of 2026-12-07). The currency is given in the column headers (`Amount (₹)`) and in the report details
(`Currency: Indian Rupee (₹, INR)`). Blocks
are separated by an empty line: report details, then each section (title, header, rows, total), then notes. Text that
a spreadsheet would run as a formula (`= + - @`) is prefixed with an apostrophe. Amounts and dates are not.

**PDF.** A4, portrait, or landscape for wide tables. Amounts use Indian grouping (`15,28,550.00`) and are
right-aligned and never wrapped. The table header is repeated on every page. Every page has a footer: "Published
records only" or "Internal — confidential", the generation time, the report id and "Page X of Y". Fonts are Noto Sans
and Noto Sans Gujarati (SIL OFL), embedded as subsets. Gujarati is shaped by fontkit (conjuncts, reph, vowel-sign
reordering). Each Gujarati run carries `/ActualText`, so copy and search return the text in logical order. The entry
id, record kind and posted-at time are in the CSV only.

**Privacy (D8).** Public exports are built from the public context only. They contain published records and public
fields only: no payee, voucher, bank or transaction reference, fund account, account number, publication or workflow
state, pending entries or unpublished figures. The export service also refuses to render a public report that has a
private column. The e2e suite checks every public report, in CSV and in the PDF's text and ActualText.

**Accuracy.** Exports call the same `FinanceAnalyticsService` methods as the dashboard, with the same context. The
builders copy the returned values (money strings, percentages, counts) and the returned totals. Nothing is added up
in the export code. The tests compare each export with the dashboard endpoint for the same filters.

## 3. Examples

### Create, approve and post an expense

```http
POST /v1/admin/finance/expenses
Authorization: Bearer <talati>

{
  "gramPanchayatId": "…", "fundAccountId": "…", "categoryId": "…", "schemeId": "…",
  "description": { "en": "Community toilet, phase 1", "gu": "સામુદાયિક શૌચાલય" },
  "amount": "40800.00", "paymentDate": "2026-05-12", "paymentMode": "PFMS",
  "voucherNumber": "V-114", "transactionReference": "UTR123", "payeeName": "Shree Contractors",
  "billFileId": "…"
}
→ 201 { "data": { "id": "…", "financialYear": "2026-27", "postingStatus": "DRAFT", "amount": "40800.00", … } }

POST /v1/admin/finance/expenses/:id/submit            (talati)   → 200 postingStatus SUBMITTED
POST /v1/admin/finance/expenses/:id/approve           (sarpanch) → 200 postingStatus APPROVED
POST /v1/admin/finance/expenses/:id/post              (talati)   → 200 postingStatus POSTED
POST /v1/admin/finance/expenses/:id/publish           (talati)   → 200 publicationStatus PUBLISHED
```

### Refusals (the actual responses asserted in the e2e suite)

```json
422 { "error": { "code": "SCHEME_FUNDS_EXCEEDED",
  "message": "The scheme has ₹4,30,500.00 available; this entry needs ₹5,00,000.00.",
  "details": { "schemeId": "…", "available": "430500.00", "requested": "500000.00" } } }

422 { "error": { "code": "ACCOUNT_BALANCE_INSUFFICIENT",
  "details": { "fundAccountId": "…", "fromDate": "2026-05-01", "lowestBalance": "87750.00", "requested": "95000.00" } } }
```

### Admin summary (golden dataset, FY 2026-27)

```json
GET /v1/admin/finance/analytics/summary?gramPanchayatId=…&financialYear=2026-27
{ "data": {
    "openingBalance": "1240500.00", "income": "3270000.00", "expenses": "1528550.00",
    "net": "1741450.00", "closingBalance": "2981950.00",
    "transfers": { "in": "200000.00", "out": "200000.00" },
    "counts": { "incomeEntries": 7, "expenseEntries": 7, "reversals": 1 },
    "fundUtilization": {
      "percent": "33.9",
      "numerator": { "label": "Net posted expenses", "amount": "1528550.00" },
      "denominator": { "label": "Total available funds = opening balance + receipts", "amount": "4510500.00",
                       "parts": { "openingBalance": "1240500.00", "receipts": "3270000.00" } },
      "formula": "NET_EXPENSES / (OPENING_BALANCE + RECEIPTS) × 100",
      "basis": "POSTED", "includesOpeningBalance": true, "notes": [] },
    "pending": { "note": "Entries awaiting posting (gross amounts). Never included in the totals above.",
                 "count": 1, "items": [ { "kind": "EXPENSE", "postingStatus": "SUBMITTED", "count": 1, "amount": "25000.00" } ] } },
  "meta": { "scope": { "level": "PANCHAYAT", "id": "…" }, "period": { "from": "2026-04-01", "to": "2027-03-31" },
            "basis": "POSTED", "coverage": null, "openingBalanceStatus": "PROVISIONAL", "currency": "INR", … } }
```

### Public summary of the same Panchayat (published through 31 May)

```json
GET /v1/public/panchayats/:id/finance/analytics/summary?financialYear=2026-27&lang=en
{ "data": { "openingBalance": "1240500.00", "income": "2050000.00", "expenses": "795500.00",
            "closingBalance": "2495000.00", "closingBalanceLabel": "Published balance",
            "counts": { "incomeEntries": 5, "expenseEntries": 3, "reversals": 0 },
            "fundUtilization": { …, "basis": "PUBLISHED", "notes": [ { "code": "PUBLISHED_RECORDS_ONLY", … } ] } },
  "meta": { "basis": "PUBLISHED",
            "coverage": { "label": { "en": "Published records only", "gu": "માત્ર પ્રકાશિત નોંધો" },
                          "text": "Published records only", "publishedThrough": "2026-05-31",
                          "lastPublishedAt": "2026-…", "asOf": "2026-…" }, … } }
```

The public response has **no** `pending`, `transfers` or account data. It also gives no count or amount that would
reveal unpublished entries.

### Exports

```http
GET /v1/admin/finance/exports/monthly?gramPanchayatId=…&financialYear=2026-27&format=csv
Authorization: Bearer <talati>
→ 200 text/csv; charset=utf-8
  Content-Disposition: attachment; filename="gp-finance-monthly-panchayat-01a2…-2026-04-01_2027-03-31-internal.csv"
  X-Report-Id: 4d18e469-…   X-Content-SHA256: 9f…

﻿Monthly financial report / માસિક નાણાકીય અહેવાલ
Gram Panchayat / ગ્રામ પંચાયત,Sample Gram
Financial year / નાણાકીય વર્ષ,2026-27
Period / સમયગાળો,01-04-2026 – 31-03-2027
Filters / ફિલ્ટર,None
Records included / સમાવેલ નોંધો,Posted records (internal)
…
Details / વિગતો
Month / મહિનો,Opening balance (₹) / શરૂઆતની સિલક (₹),Receipts (₹) / આવક (₹),Expenses (₹) / ખર્ચ (₹),…
2026-04,1240500.00,1385000.00,450000.00,…
…
Total / કુલ,1240500.00,3270000.00,1528550.00,…

GET /v1/public/panchayats/:id/finance/exports/transactions?financialYear=2026-27&format=pdf&lang=gu
→ 200 application/pdf   (published records only, public columns only, Gujarati names, page footer on every page)

GET /v1/admin/finance/exports/transactions?gramPanchayatId=…&financialYear=2026-27&page=2&pageSize=5000
→ 200 text/csv   X-Total-Count: <rows in the selection>   X-Page: 2   X-Total-Pages: <pages>
```

## 4. Calculations

- **Income** = posted grant releases (on `receivedOn`) + posted own-revenue receipts (on `receivedOn`). Sanctions
  (allocations) are never income.
- **Expenses** = posted expenses on `paymentDate`. A reversal is a negative line on the reversal's own date, so
  "net posted expenses" already reflects corrections. An adjustment is a normal positive line.
- **Transfers** between the Panchayat's own accounts are neither income nor expense. They move only account balances.
  At Panchayat level the in- and out-flows cancel, and the `TRANSFERS_BALANCE` check verifies this.
- **Opening balance** for a date = the INITIAL opening balance of each account started by then + all posted flows
  before that date. A closed year's carry-forward equals the prior year's closing.
  - Mode `ACCOUNTS` (no dimension filter): the sum over the selected accounts.
  - Mode `DIMENSION` (scheme): uses scheme-attributable balances.
  - Mode `NONE`: no opening is attributable, and the ratio carries the `OPENING_NOT_ATTRIBUTABLE` note.
- **Closing** = opening + income − expenses + transfers in − transfers out.
- **Fund utilisation (D6)** = net posted expenses ÷ (opening + receipts) × 100. It is rounded half-up to one decimal
  and returned with the numerator, the denominator, its parts and the formula. A zero denominator gives `percent: null`
  with note `NOT_APPLICABLE`. More than 100 % carries `OVER_100`. Public ratios carry `PUBLISHED_RECORDS_ONLY`.
- **Scheme utilisation** = scheme spent ÷ (scheme receipts + attributable opening + net transfers).
  **Sanction utilisation** = spent ÷ sanctioned.
- **Reconciliation identities**, asserted by the tests and the nightly job:
  - Σ days = Σ months = FY total = summary;
  - Σ accounts = Panchayat;
  - Σ Panchayats = taluka;
  - rollup table = ledger view = independent recalculation from the source tables.
- **Basis.** Admin = POSTED. Public = POSTED **and** PUBLISHED. Pending and rejected entries are never in any total.
  They appear only in the admin `pending` block.
- **Exports** calculate nothing. Every figure in a CSV or PDF is a value returned by the analytics service for the
  same context (§2.4). Daily and monthly totals also return the transfer totals (admin) and entry counts, so that the
  export's total row needs no addition of its own.

## 5. Error codes

| Code | HTTP | When |
|---|---|---|
| `SCHEME_FUNDS_EXCEEDED` | 422 | posting would exceed the scheme's available funds (D5) |
| `ACCOUNT_BALANCE_INSUFFICIENT` | 422 | posting would take an account below zero now or on any later date (D10) |
| `FINANCIAL_YEAR_CLOSED` | 409 | entry dated in a closed financial year |
| `FINANCIAL_YEAR_MISMATCH` | 422 | date outside the entry's financial year |
| `ENTRY_POSTED_IMMUTABLE` | 409 | edit or delete of a posted entry |
| `ENTRY_ALREADY_POSTED` | 409 | the entry was already posted (duplicate or concurrent post) |
| `WORKFLOW_TRANSITION_INVALID` | 409 | wrong state for the action (e.g. post before approval) |
| `SELF_APPROVAL_NOT_ALLOWED` | 403 | approving or verifying one's own submission |
| `FUND_ACCOUNT_NOT_PERMITTED` | 403 | D7: account outside the user's limit |
| `OUT_OF_SCOPE` | 403 | Panchayat outside the user's role scope |
| `FUND_ACCOUNT_NOT_USABLE`, `FUND_ACCOUNT_DEDICATED`, `FUND_ACCOUNT_NOT_EMPTY`, `FUND_ACCOUNT_IN_USE`, `OPENING_BALANCE_REQUIRED` | 422 | account rules (LEGACY, closed, before first FY, dedicated to another source or scheme…) |
| `SCHEME_NOT_APPLICABLE`, `SCHEME_MISMATCH`, `CATEGORY_INACTIVE`, `CATEGORY_IN_USE` | 422 | scheme and category restrictions |
| `RELEASE_EXCEEDS_SANCTION`, `ALLOCATION_NOT_POSTED` | 422 | releases |
| `REVERSAL_INVALID`, `REVERSAL_MISMATCH` | 422 | reversal of a non-posted entry, of a reversal, or a second reversal |
| `YEAR_CLOSING_BLOCKED`, `YEAR_CLOSING_MISMATCH` | 422 | closing with pending entries or an open previous year |
| `VALIDATION_FAILED` | 400 | DTO validation (e.g. amount not a 2-decimal string) |

`AllExceptionsFilter` maps the database's `CODE: …` rule messages through `finance-errors.ts`. The client receives only
the code, a plain message and parsed, safe `details`. The e2e suite asserts that no SQL text, table name, constraint
internals or stack trace ever appears in a response. A rule with no mapping is returned as `CONSTRAINT_VIOLATION`
with the constraint name only.

## 6. Nightly reconciliation

The job is a BullMQ job scheduler, `finance-reconciliation-nightly`. Its cron comes from
`FINANCE_RECONCILIATION_CRON` (default `30 1 * * *`, Asia/Kolkata; `off` disables it). It checks every Panchayat.
**The job is read-only.** It never writes to financial tables and every report has `modifiedData: false`.

| Check | What it compares |
|---|---|
| `ROLLUP_MATCHES_LEDGER` | `finance_daily_totals` vs the ledger view (posted and published) |
| `TOTALS_MATCH_SOURCE_TRANSACTIONS` | daily totals and counts recalculated straight from the source tables |
| `NO_NEGATIVE_BALANCE` | no account below zero on any day |
| `CLOSED_ACCOUNTS_EMPTY` | closed accounts hold zero |
| `CLOSINGS_CURRENT` | posted closings still equal the year's figures (later corrections make them OUT_OF_DATE) |
| `CLOSING_ARITHMETIC` | opening + income − expenses = closing in each closing record |
| `CARRY_FORWARDS_MATCH` | next year's carry-forward = the closing per account |
| `TRANSFERS_BALANCE` | transfer outflows = inflows |

- Each run is stored in the audit log (`finance.reconciliation.run`) with up to 500 discrepancies, and each
  discrepancy is logged as a warning.
- Admins read the reports at `GET /v1/admin/finance/reconciliation/runs`, or run a check on demand.
- Discrepancies need a human decision. There is deliberately no automatic repair.

**Decision of 2026-12-07:** automatic repair stays disabled. Reconciliation reports discrepancies only. A future
rollup rebuild must be a separate, explicitly authorised and audited operation, and posted transactions are never
changed automatically.

## 7. Test report (executed 2026-12-07, embedded PostgreSQL 17 test database)

`npm run verify` exited with code 0 after the export work. It ran these steps:

| Step | Result |
|---|---|
| typecheck (`tsc --noEmit`) | pass |
| lint (eslint) | pass |
| format check (prettier) | pass |
| unit tests | 14 suites, **85 / 85** pass (finance: `money`, `fiscal`, `finance-errors`, exception filter mapping, **exports**: 10) |
| e2e tests | 6 suites, **152 / 152** pass, including `test/finance.e2e-spec.ts` with **55 / 55** (44 earlier + 1 bulk-publication traceability + 10 exports) |
| build (`nest build`, fonts copied to `dist/assets/fonts`) | pass |
| smoke (compiled module graph loads) | pass; a PDF and a CSV were also rendered from the compiled `dist/` |

The one "Unhandled error" line in the e2e log is the auth suite's deliberately simulated SMS gateway failure.

**Export tests** (`financial exports: CSV and PDF from the dashboard calculations`, golden dataset after the
year-closing tests, so it includes two reversals and two adjustments):

| Test | What is asserted |
|---|---|
| totals rows = dashboard totals | for `daily`, `monthly`, `fund-accounts`, `fund-sources`, `schemes`, `expense-categories`, `projects`: every total in the CSV equals the dashboard endpoint's total for the same filters, and the PDF's total row (read back with pdf.js) contains the same amounts in INR format |
| rows = dashboard rows | every daily row, every category row (amount, share) and the SBM-G scheme row (available, spent, remaining, both utilisations) |
| yearly and balances | per-FY opening / receipts / expenses / closing / utilisation; period summary; same figures in the PDF |
| reversals and adjustments | reversal lines are negative on their own date, adjustments are their own lines; Σ lines by direction = dashboard receipts, expenses and transfers; the street-light category nets to 40,800.00 with one reversal; the PDF shows them |
| filters | month, fund account, funding source, scheme, category and a date range: export summary = dashboard summary, and the transaction export has exactly the dashboard's row count; filter names printed |
| pagination | page 2 of 3 rows: the same ids in the same order as the dashboard page, `X-Total-Count` / `X-Page` / `X-Total-Pages`, "Rows 4–6 / N"; `pageSize` 5,001 refused |
| Gujarati | CSV starts with the UTF-8 BOM and holds the Gujarati headings; the PDF embeds Noto Sans and Noto Sans Gujarati (regular and bold), its ActualText holds logical-order Gujarati (names, headings, month names) and its title metadata is bilingual |
| public privacy | all 9 public reports, CSV and PDF (visible text, ActualText and metadata): no payee, voucher, UTR, PFMS / receipt / slip references, fund account code or id, masked account number, unpublished amount or workflow state; labelled "Published records only" and "Published up to 31-05-2026"; public figures = public dashboard; column list fixed; `fund-accounts` 404 |
| access and audit | 401 without sign-in, 403 for a citizen, 400 for an unknown report or format; a finance manager limited to one account (D7) gets only that account's lines and balances and 403 for another account; the admin export is in the audit log with the report id and the file's SHA-256 |
| size | a full-year daily PDF (365 rows, several pages) renders in under 20 s in the test run |

Unit tests cover INR grouping, dates, month names, the CSV BOM / quoting / formula guard, script runs, Gujarati
shaping by the embedded font (the ક્ષ conjunct, reph, i-sign reordering), font embedding, page orientation, column
widths, and the verification policy default.

**Reconciliation after the exports.** The nightly-reconciliation tests run after the export tests on the same data
and pass every check (`ROLLUP_MATCHES_LEDGER`, `TOTALS_MATCH_SOURCE_TRANSACTIONS`, …), so exporting changed no
financial record.

The finance e2e suite enters the DESIGN §5.4 golden dataset through the API and asserts every figure. It covers:
- income and expense entries, and many entries on one date;
- the workflow, including self-approval refusal and rejected entries never being counted;
- reversals and adjustments;
- daily, monthly and yearly analytics, and the identities between them (Σ days = Σ months = FY);
- D6 utilisation (33.9 %, 41.9 %, 86.1 %…);
- transfers;
- scheme restrictions and the exact scheme boundary (one paisa over is refused, the exact amount is accepted);
- fund-account balances, statements and D7 limits;
- bulk publication: every published record listed in its batch, found from the entry's history (and older batches
  through the request id);
- year closing, carry-forward, refusal of entries into a closed year, OUT_OF_DATE after a correction and a v2
  re-closing;
- LEGACY entries and the 31 March / 1 April boundary;
- public privacy and coverage, and unpublishing;
- admin permissions;
- concurrent posting (scheme race, double post);
- every mapped error code, with no SQL leakage;
- CSV and PDF exports (above);
- reconciliation, both on consistent data and on deliberately corrupted rollup data, which is detected and not
  changed;
- Swagger coverage.

The suite needs nothing outside the repository. It runs against the embedded test database created by the e2e global
setup. No migration was run against any other database, and no production data was read or changed.

## 8. Decisions of 2026-12-07, remaining roadmap and known limits

### 8.1 Decisions on the Stage 7 review

| # | Topic | Decision | Implemented as |
|---|---|---|---|
| 1 | Reconciliation repair | Automatic repair stays **disabled**; reconciliation reports only. A future rollup rebuild must be an explicit, authorised and audited operation. Posted transactions are never changed automatically. | Unchanged read-only job (§6); no repair endpoint exists. |
| 2 | Verification step | **Optional in Release 1**; the existing approval workflow is kept. The design must allow a state-level setting later. | Approval accepts SUBMITTED or VERIFIED. `FinanceVerificationPolicy.requiresVerification(place)` returns `false`; a state rule is added there only, and approval then accepts VERIFIED entries only. |
| 3 | Taluka / district / state analytics | Production-scale performance testing moves to **Stage 12 hardening**; current test-database validation is kept. | Requirements in §8.2. |
| 4 | Bulk publication audit | The batch entry plus the database's per-row audit entries are accepted; every affected transaction must be traceable to its batch; the existing history is kept. | `batchId` and per-kind `entryIds` in the batch entry; `publicationBatches` in each entry's history (§1, Auditing). No audit row was changed or removed. |
| 5 | CSV / PDF exports | Implement now. | §2.4, tested in §7. |

### 8.2 Performance testing to do in Stage 12 (taluka, district and state scope)

Taluka, district and state figures (analytics and exports) group the daily rollup across many Panchayats. They are
correct on the test database (the e2e suite asserts Σ Panchayats = taluka), but their speed has not been measured on
production-sized data. Stage 12 must:

1. Load a production-sized synthetic dataset: every Panchayat of the largest state in scope (Gujarat has roughly 14,000
   Gram Panchayats; use the current count), 5 financial years, and a realistic count of entries per Panchayat per year (estimate: 2,000–5,000)
   including reversals, adjustments and transfers.
2. Measure p50 / p95 / p99 latency and the database plan of `summary`, `daily`, `monthly`, `yearly`, `sources`,
   `scheme-utilization`, `expense-categories`, `project-expenditure` and `transactions` at each scope level, cold and
   warm, and of each export (CSV and PDF, including a 5,000-row transaction page).
3. Set and check targets (proposed: Panchayat p95 < 300 ms, taluka p95 < 1 s, district / state p95 < 3 s for JSON;
   a 5,000-row PDF < 10 s), and the memory of a PDF render.
4. If a target is missed, add per-scope pre-aggregated rollups (taluka / district / state per day and dimension),
   maintained the same way as `finance_daily_totals` and covered by the nightly reconciliation, and/or move large
   exports to `reports` queue jobs (FINANCE-DASHBOARD §5.4 "Exports"). The single calculation path must be kept:
   the dashboard and exports must keep returning identical figures.
5. Run the nightly reconciliation on the same dataset and record its duration.

### 8.3 Remaining roadmap and known limits

1. **Exports are synchronous** and limited to 5,000 transaction rows per file (daily ≤ 366 rows; the other reports
   are bounded by the number of accounts, sources, schemes, categories or works). Queue-based exports for very large
   selections belong to Stage 11 / 12 (see §8.2).
2. **Gujarati report labels — required before production release:** a Gujarati-speaking finance officer must review
   and sign off every label in `export/report-model.ts` (decision of 2026-12-07; data names come from the database),
   and the visual Gujarati rendering of the generated PDFs must be checked again on the reviewed labels.
3. **PDF text extraction.** Gujarati glyphs are stored in visual order (normal for shaped Indic text); copy and search
   use the `/ActualText` of each run. Viewers that ignore ActualText (for example pdf.js text extraction) return
   visual order for words with a reph or the i-sign.
4. **Next stages**, which have not been started as instructed: the Next.js admin website and the React Native app,
   both built on these APIs.
