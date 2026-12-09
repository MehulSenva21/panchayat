# Financial dashboard and chart analytics — proposal

Status: **D1–D9 all approved (D1, D5, D6, D7, D9 with changes, see §7); follow-up questions resolved (§7.7).**
The complete Stage 7 design — schema, ER diagram, database rules, API contracts, calculations, migration and test
plan — is in [`stage7-review/DESIGN.md`](stage7-review/DESIGN.md). D10–D13 (raised in that review) are approved as
recommended; the final schema was approved on 2026-12-07. **Implemented and verified on the test database
(2026-12-07):** the API layer, analytics, error mapping, nightly reconciliation and tests are described in
[`FINANCE-BACKEND.md`](FINANCE-BACKEND.md).

Scope: the backend builds the ledger rules and analytics APIs in Stage 7. The Next.js admin dashboard and the React
Native citizen charts use those APIs in the client phase. This document fixes the screens, chart types, API
contracts and calculation rules now, so both clients and the backend share one design.

---

## 0. How it fits the existing finance design

The finance tables already exist (v0.2). Each money movement is recorded **once**:

| Movement | Table | Date used on the charts |
|---|---|---|
| Grant money received (15th FC, schemes, state grants) | `fund_releases` (against a `fund_allocations` sanction) | `receivedOn` (credited to the Panchayat account) |
| Own-source revenue (taxes, fees, rent) | `revenue_receipts` (aggregate, no taxpayer data) | receipt date (see decision D2) |
| Payments | `expenses` | `paymentDate` |
| Sanctions (not money yet) | `fund_allocations` | used only for "sanctioned vs released vs spent" |

Published rows can't be changed. Corrections are REVERSAL rows (amount counted negative) plus a new ORIGINAL row.

**No new copy of any transaction is created.** The analytics read one SQL **view**, `finance_ledger_entries`, which is a
`UNION ALL` of the three tables above. Each line of the view holds the date, direction (INCOME / EXPENSE), signed amount, fund
source, fund account, category, scheme, project and status. It's a view, not a table, so no data is duplicated.
For speed at taluka / district / state level, a rollup table of daily totals is kept (section 5). It holds derived
totals only and is checked against the source every night.

### Gaps in the current schema that the dashboard needs (additive migration in Stage 7)

| # | Gap | Proposal |
|---|---|---|
| G1 | No opening balance, and no notion of a **fund account** (the PFMS / bank / cash account money sits in) | `fund_accounts` (Panchayat, name, kind BANK / PFMS / CASH, linked fund source, masked account number) and `fund_account_opening_balances` (account, financial year, amount, evidence document, workflow status). `fundAccountId` added to releases, receipts and expenses (required). Rows entered before fund accounts existed are moved to one LEGACY account per Panchayat, "Unassigned (before fund accounts)", which takes no new entries (decision D12, approved). |
| G2 | `revenue_receipts` holds a period (`periodStart`–`periodEnd`), but daily charts need one date | Add `receivedOn` (date credited); rows migrated from v0.2 use `periodEnd`. The same rule applies to grant releases: `fund_releases.receivedOn` is required to post (D2). |
| G3 | Expense categories don't match the requirement (no Road construction, Drainage, Village development) | Make categories a **configurable, bilingual master** (`expense_categories`, platform plus state-specific, like locality types), seeded with: Road construction, Water supply, Drainage, Street lighting, Sanitation, Village development, Administrative expenses, Education, Health, Social welfare, Maintenance, Salaries and honorarium, Other. Existing enum values are mapped one-to-one; `CIVIL_WORKS` goes to "Village development" unless reclassified by an admin, with history kept as for departments. |
| G4 | Allocations / releases can't be linked to a scheme (only projects can) | Optional `schemeId` on `fund_allocations` (releases inherit it); scheme spending = expenses on projects of that scheme plus expenses tagged with the scheme directly (`expenses.schemeId`, optional). |
| G5 | `financialYear` on an expense could disagree with its `paymentDate` | CHECK: `financialYear` = Indian FY of `paymentDate` (same for receipts with `receivedOn`). Charts always derive the FY from the date. |

---

## 1. Proposed dashboard layout

### 1.1 Admin website (Next.js) — desktop

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ Finance dashboard                                          [ગુજરાતી | English]  As of 14:05 │
│ Scope: [Gujarat ▾] [Anand ▾] [Borsad ▾] [Sample Gram Panchayat ▾]  (only what you may see)  │
│ FY: [2026-27 ▾]  Dates: [01-04-2026 → 31-03-2027]  Fund source: [All ▾]  Account: [All ▾]  │
│ Category: [All ▾]                                                     [Reset] [Export CSV] │
├──────────────┬──────────────┬──────────────┬──────────────┬──────────────────────────────┤
│ Opening      │ Total income │ Total        │ Available    │                              │
│ balance      │              │ expenses     │ balance      │                              │
│ ₹12,40,500   │ ₹48,75,000   │ ₹31,20,250   │ ₹29,95,250   │                              │
├──────────────┼──────────────┼──────────────┼──────────────┤                              │
│ Govt grants  │ Fund         │ Pending      │ Pending      │                              │
│ received     │ utilisation  │ income       │ expense      │                              │
│ ₹42,10,000   │ 51.0 %       │ 3 · ₹2,10,000│ 7 · ₹4,85,300│                              │
├──────────────┴──────────────┴──────────────┴──────────────┴──────────────────────────────┤
│ Income and expenses     ( Daily | Monthly | Year comparison )             [Chart | Table] │
│  ▇ Income  ▇ Expenses  ─ Net / closing balance                                             │
│  ████  ▆▆                                                                                  │
│  ████  ▆▆   ███ ▆▆▆   ...                        (click a bar → transaction list)          │
├─────────────────────────────────────────────┬────────────────────────────────────────────┤
│ Where the money came from (donut)            │ Central vs Gujarat vs own funds (bar)       │
│  15th FC tied / untied, schemes, own revenue │  received · spent · balance per group       │
├─────────────────────────────────────────────┼────────────────────────────────────────────┤
│ Scheme utilisation (grouped bar)             │ Project-wise expenditure (horizontal bar)   │
│  sanctioned · released · spent · remaining   │  top 10 by spending, estimate marker        │
├─────────────────────────────────────────────┼────────────────────────────────────────────┤
│ Expenses by category (donut + ranked table)  │ Pending approvals (list, links to queue)    │
└─────────────────────────────────────────────┴────────────────────────────────────────────┘
```

* **Tablet:** filters fold into a "Filters" drawer; cards become 2 × 4; chart pairs stack into one column.
* **Mobile browser:** cards in one column (the four most important first); each chart card opens as a table by default.
* Every chart card has: title; a one-line note on what it counts ("Posted transactions only"); a chart / table toggle;
  CSV download of exactly the plotted data; separate loading skeleton, empty state ("No posted transactions in this
  period") and error state with retry.
* The scope pickers list only the states / districts / talukas / Panchayats the user's `finance.read` scope covers.
  A Panchayat official sees their Panchayat preselected and cannot change it.
* Pending-approval cards and the pending list appear only for users holding `finance.approve` or `finance.create`.

### 1.2 Citizen app (React Native)

```
┌───────────────────────────────┐
│ Sample Gram Panchayat  [FY ▾] │
│ ┌───────────────────────────┐ │
│ │ Published balance         │ │
│ │ ₹29,95,250                │ │
│ │ Income ₹48.75 L · Spent   │ │
│ │ ₹31.20 L                  │ │
│ └───────────────────────────┘ │
│ ( Year | Month | Day )        │
│ ▇▆ ▇▆ ▇▆ ▇▆ …  (tap a bar)    │
│ ─ tooltip: Jun 2026           │
│   Income ₹6,20,000            │
│   Spent  ₹3,85,400            │
│ [Show as table]               │
│                               │
│ Schemes                       │
│ 15th FC – Tied   ███████░ 78% │
│ SBM-G            ████░░░░ 52% │
│                               │
│ Development works             │
│ Road, Patel Falia  ₹8.4 L ›   │
│ Water tank         ₹5.1 L ›   │
└───────────────────────────────┘
```

* Gujarati by default (the app language), English on request.
* Simplified: no fund-account filter, no pending figures, no drill-down into individual transactions beyond the
  public fields. Scheme utilisation is shown as progress bars (easier to read on a phone than a chart).
* Only **published** records. Never shown: payee names, voucher / UTR numbers, bank account numbers, bills, who
  entered or approved what, pending or rejected items.

---

## 2. Chart types and their purposes

| # | Chart | Type | Purpose | Admin | Citizen |
|---|---|---|---|---|---|
| 1 | Summary cards | KPI tiles | Position at a glance (8 cards, definitions in §3.1) | ✓ | balance, income, spent only |
| 2 | Daily income and expenses | Grouped bars (income, expense) + net line | Activity per day; many transactions on one day are summed; hover shows totals, count and top items; click opens the transaction list | ✓ | ✓ (last 90 days) |
| 3 | Monthly income and expenses | Grouped bars + closing-balance line (second axis) | All 12 months April → March, zero-filled; net and closing balance per month | ✓ | ✓ |
| 4 | Financial-year comparison | Grouped bars (income, expense) + line (closing balance); utilisation % in the table | Compare up to 5 years (e.g. 2024-25, 2025-26, 2026-27) | ✓ | ✓ (income / expense only) |
| 5 | Fund sources | Donut | Share of money received by source (15th FC tied, untied, SFC, schemes, own revenue …) | ✓ | ✓ |
| 6 | Central vs Gujarat vs own | Grouped bars | Received, spent and balance per funding level (from the fund-source type) | ✓ | — |
| 7 | Finance Commission grants | Grouped bars | Tied / untied, central / state FC: sanctioned, released, spent | ✓ | — |
| 8 | Scheme utilisation | Grouped horizontal bars | Sanctioned, released, spent and remaining per scheme; utilisation % | ✓ | progress bars |
| 9 | Project expenditure | Horizontal bars with an estimate marker | Spending per work against its estimated cost (top 10, rest in table) | ✓ | list with progress |
| 10 | Expense categories | Donut + ranked table | Distribution by category; filter by FY, month, category, fund account | ✓ | ✓ |

Rules: a donut is used only for parts of one total (≤ 7 slices; smaller ones grouped as "Other"); comparisons use
bars; time trends use bars for amounts and a line for balances. No 3-D or stacked donuts, and no animation beyond a
short initial fade.

---

## 3. API design and response examples

### 3.1 Endpoints

The admin and public audiences get separate paths, following the API conventions (different permissions, caching
and fields), but the **response shapes are identical**, so one client component serves both.

| Admin (`finance.read`, scoped; includes pending figures) | Public (anonymous; published only) |
|---|---|
| `GET /api/v1/admin/finance/analytics/summary` | `GET /api/v1/public/panchayats/{id}/finance/analytics/summary` |
| `GET /api/v1/admin/finance/analytics/daily` | `…/finance/analytics/daily` |
| `GET /api/v1/admin/finance/analytics/monthly` | `…/finance/analytics/monthly` |
| `GET /api/v1/admin/finance/analytics/yearly` | `…/finance/analytics/yearly` |
| `GET /api/v1/admin/finance/analytics/fund-distribution` | `…/finance/analytics/fund-distribution` |
| `GET /api/v1/admin/finance/analytics/expense-categories` | `…/finance/analytics/expense-categories` |
| `GET /api/v1/admin/finance/analytics/scheme-utilization` | `…/finance/analytics/scheme-utilization` |
| `GET /api/v1/admin/finance/analytics/project-expenditure` | `…/finance/analytics/project-expenditure` |
| `GET /api/v1/admin/finance/transactions` (drill-down, paginated) | `GET /api/v1/public/panchayats/{id}/finance/transactions` (public fields only) |

These are the requested `/finance/analytics/*` endpoints, placed under the existing `admin` / `public` audiences.

**Common query parameters:**
- `financialYear=2026-27` or `from=2026-04-01&to=2026-06-30` (max 366 days for daily)
- `fundSourceId`, `fundAccountId` (admin only), `categoryCode`, `schemeId`
- scope (admin only): `scopeLevel=PANCHAYAT|TALUKA|DISTRICT|STATE` and `scopeId`
- yearly only: `years=2024-25,2025-26,2026-27`

The server refuses a scope the caller's `finance.read` doesn't cover (`OUT_OF_SCOPE`).

### 3.2 Common envelope

```json
{
  "data": { "...chart-specific..." },
  "meta": {
    "scope": { "level": "PANCHAYAT", "id": "019…", "name": "નમૂના ગ્રામ પંચાયત" },
    "filters": { "financialYear": "2026-27", "fundSourceId": null, "categoryCode": null },
    "period": { "from": "2026-04-01", "to": "2027-03-31" },
    "basis": "POSTED",
    "coverage": null,
    "currency": "INR",
    "language": "gu",
    "asOf": "2026-12-06T08:35:00.000Z",
    "ledgerVersion": "gp:019…:1842"
  }
}
```

* **Money is always a decimal string** with two decimals (`"4875000.00"`), never a JSON number.
* Percentages are strings computed on the server (`"51.0"`).
* Labels are resolved in the request language (`Accept-Language`); every item also carries its stable `code` / `id`.
* `basis` says which records the totals include (D1): admin responses are `POSTED` (every posted transaction,
  published or not) and add a separate `pending` block for items not yet posted, never mixed into the totals. Public
  responses are `PUBLISHED` and carry a `coverage` block, e.g.
  `{ "publishedThrough": "2026-11-30", "note": "Includes transactions published up to 30 Nov 2026" }`, so a
  citizen can see that the figures cover published records only.
* `ledgerVersion` changes whenever a transaction is posted in that scope (clients and caches use it to refresh).

### 3.3 Examples

**Summary** (admin):

```json
{
  "data": {
    "openingBalance": "1240500.00",
    "totalIncome": "4875000.00",
    "totalExpenses": "3120250.00",
    "availableBalance": "2995250.00",
    "governmentGrantsReceived": "4210000.00",
    "fundUtilization": {
      "percent": "51.0",
      "numerator": { "label": "Net posted expenses", "amount": "3120250.00" },
      "denominator": { "label": "Total available funds = opening balance + posted receipts", "amount": "6115500.00",
                       "parts": { "openingBalance": "1240500.00", "receipts": "4875000.00" } },
      "formula": "NET_EXPENSES / (OPENING_BALANCE + RECEIPTS) × 100", "basis": "POSTED",
      "includesOpeningBalance": true, "notes": []
    },
    "pending": {
      "income": { "count": 3, "amount": "210000.00" },
      "expenses": { "count": 7, "amount": "485300.00" }
    }
  },
  "meta": { "…": "…" }
}
```

How each card is calculated:

| Card | Definition |
|---|---|
| Opening balance | opening balance of the FY, summed over the fund accounts in the filter (§4.3) |
| Total income | posted grant releases (`receivedOn` in period) plus posted own-source receipts (`receivedOn` in period), reversals subtracted |
| Total expenses | posted expenses (`paymentDate` in period), reversals subtracted |
| Available balance | opening + income − expenses (to the end of the period, or today) |
| Govt grants received | income from fund sources of type CENTRAL_* / STATE_* |
| Fund utilisation | net posted expenses ÷ (opening balance + net posted receipts) × 100 (D6); the response carries the numerator, denominator, formula and basis, and clients show them |
| Pending income / expense approvals | count and sum of SUBMITTED / VERIFIED / APPROVED rows not yet posted (admin only) |

The public summary has the same fields without `pending`.

**Daily:**

```json
{
  "data": {
    "days": [
      { "date": "2026-06-01", "income": "0.00", "expense": "0.00", "net": "0.00", "incomeCount": 0, "expenseCount": 0 },
      { "date": "2026-06-02", "income": "620000.00", "expense": "185400.00", "net": "434600.00", "incomeCount": 1, "expenseCount": 3,
        "drillDown": "/api/v1/admin/finance/transactions?gramPanchayatId=019…&date=2026-06-02" }
    ],
    "totals": { "income": "620000.00", "expense": "185400.00", "net": "434600.00" }
  },
  "meta": { "period": { "from": "2026-06-01", "to": "2026-06-30" }, "…": "…" }
}
```

Every day in the range is returned (zero-filled), so the axis has no gaps. Hover shows the day's totals and counts.
The transaction details for a day are fetched only when needed, from the drill-down endpoint (first 10, then paginated),
so chart payloads stay small. `drillDown` is present only for users allowed to open transactions.

**Monthly** (always 12 rows, April → March):

```json
{
  "data": {
    "financialYear": "2026-27",
    "openingBalance": "1240500.00",
    "months": [
      { "month": "2026-04", "label": "એપ્રિલ 2026", "income": "1520000.00", "expense": "240000.00", "net": "1280000.00", "closingBalance": "2520500.00" },
      { "month": "2026-05", "label": "મે 2026", "income": "0.00", "expense": "395000.00", "net": "-395000.00", "closingBalance": "2125500.00" }
    ],
    "totals": { "income": "4875000.00", "expense": "3120250.00", "net": "1754750.00", "closingBalance": "2995250.00" }
  }
}
```

**Yearly:**

```json
{
  "data": {
    "years": [
      { "financialYear": "2024-25", "openingBalance": "310000.00", "income": "3950000.00", "expense": "3605000.00", "closingBalance": "655000.00", "utilizationPercent": "84.6" },
      { "financialYear": "2025-26", "openingBalance": "655000.00", "income": "4420000.00", "expense": "3834500.00", "closingBalance": "1240500.00", "utilizationPercent": "75.6" },
      { "financialYear": "2026-27", "openingBalance": "1240500.00", "income": "4875000.00", "expense": "3120250.00", "closingBalance": "2995250.00", "utilizationPercent": "51.0", "isCurrent": true }
    ]
  }
}
```

**Fund distribution:**

```json
{
  "data": {
    "sources": [
      { "fundSourceId": "019…", "code": "15FC-TIED", "label": "15મું નાણાપંચ – બંધાયેલ ગ્રાન્ટ", "type": "CENTRAL_FINANCE_COMMISSION",
        "fundingLevel": "CENTRAL", "sanctioned": "2400000.00", "received": "2400000.00", "spent": "1872000.00", "balance": "528000.00", "sharePercent": "49.2" }
    ],
    "byFundingLevel": [
      { "level": "CENTRAL", "label": "કેન્દ્ર સરકાર", "received": "3100000.00", "spent": "2210000.00", "balance": "890000.00" },
      { "level": "STATE", "label": "ગુજરાત સરકાર", "received": "1110000.00", "spent": "640250.00", "balance": "469750.00" },
      { "level": "OWN", "label": "પોતાની આવક", "received": "665000.00", "spent": "270000.00", "balance": "395000.00" }
    ]
  }
}
```

Funding level comes from the fund-source type:
- CENTRAL_FINANCE_COMMISSION and CENTRAL_SCHEME → CENTRAL
- STATE_FINANCE_COMMISSION and STATE_SCHEME → STATE
- OWN_SOURCE_REVENUE → OWN
- DONATION and OTHER → OTHER

Centrally sponsored schemes with a state share are recorded as two releases (central share, state share), so the split is exact.

**Expense categories:**

```json
{
  "data": {
    "categories": [
      { "code": "ROAD_CONSTRUCTION", "label": "રસ્તા બાંધકામ", "amount": "1240000.00", "sharePercent": "39.7", "count": 6 },
      { "code": "WATER_SUPPLY", "label": "પાણી પુરવઠો", "amount": "685000.00", "sharePercent": "22.0", "count": 9 }
    ],
    "total": "3120250.00"
  }
}
```

**Scheme utilisation:**

```json
{
  "data": {
    "schemes": [
      { "schemeId": "019…", "label": "સ્વચ્છ ભારત મિશન (ગ્રામીણ)", "sanctioned": "800000.00", "released": "600000.00",
        "spent": "412000.00", "remaining": "188000.00", "utilizationPercent": "68.7" }
    ]
  }
}
```

Definitions (D5, D6 as approved): available = opening balances of accounts dedicated to the scheme + posted releases
and receipts linked to it (+ transfers into its dedicated accounts); remaining = available − spent; utilisation =
spent ÷ available. Each scheme row also carries `attributableOpening` and a `utilization` basis object, and the list
ends with a "Not linked to a scheme" row so the rows add up to the Panchayat totals.

**Project expenditure:** `{ projectId, workCode, label, status, estimatedCost, spent, percentOfEstimate }` per project.

**Drill-down transactions (admin):**
- Fields: `{ id, kind: "EXPENSE"|"GRANT_RECEIPT"|"OWN_REVENUE", date, amount, entryType, category, fundSource, fundAccount, scheme, project, description, voucherNumber, status }`, paginated.
- The public version leaves out voucher, payee, references, account and status.

---

## 4. Financial accuracy rules

1. **Posting and publication are separate** (decision D1).
   * **Posting** makes a transaction an official accounting record. From POSTED it can never be edited or deleted;
     corrections are reversal or adjustment entries.
   * **Publication** only controls what the public sees, and only a POSTED transaction can be published.
   * Admin totals, year-end closing and carry-forward include **every posted** transaction.
   * Public totals include **published** transactions only and say so (`basis` / `coverage`).
   * Anything not yet posted appears only in the admin "pending" block. A rejected item returns to DRAFT and is never
     counted.
2. **Reversals** count negative; a corrected transaction therefore nets to its corrected value on every chart.
3. **Opening balance:**
   - It is entered once per fund account, for the first financial year kept on the platform (with an evidence
     document, through the maker–checker workflow).
   - After that, every year's opening balance is the previous year's computed closing balance. It is never typed again,
     so years cannot disagree.
   - Differences found by audit are corrected with entries, not by editing balances.
4. **Indian financial year:** April 1 to March 31, by the transaction's own date (cash basis, as Panchayat
   receipts-and-payments accounts are kept). Dates are calendar dates (`date`), so there are no time-zone shifts.
5. **No floating-point money:**
   - All sums are calculated in PostgreSQL `numeric` and returned as strings.
   - Clients never add amounts. Tooltips, tables and cards show the server's strings.
   - Charts convert a string to a number only to place a bar on the axis, where a fraction of a paisa cannot matter.
6. **One calculation, everywhere:**
   - Cards, every chart, CSV export and the reports stage use the same ledger view and the same aggregation functions.
   - Tests assert that the sum of daily totals equals the monthly totals, which equal the yearly figure, which equals the summary.
   - The monthly closing balance in March must equal the yearly closing balance.
7. **Scope:** every query is filtered by the Panchayats the caller's `finance.read` covers, then by the fund accounts
   the caller may see in that Panchayat (D7). Public endpoints serve only active Panchayats.

---

## 5. Performance and aggregation strategy

| Layer | Approach |
|---|---|
| Source | `finance_ledger_entries` view over the three tables; indexes on `(gramPanchayatId, contentStatus, <date>)` and on fund source / category / project. One Panchayat has a few thousand transactions a year, so Panchayat-level charts query the view directly (well under 50 ms). |
| Rollup | `finance_daily_totals` (Panchayat × day × direction × account / source / scheme / category / project) holds posted and published sums and counts. A trigger updates it in the same transaction that posts, publishes or unpublishes an entry, reading the entry's lines from the ledger view. Posted rows never change, so posted totals only grow (reversals add negative amounts). **Every** analytics total, at every level, is summed from this table — one calculation path for daily, monthly, yearly and summary figures. |
| Reconciliation | Nightly BullMQ job recomputes each Panchayat's totals from the source and compares them with the rollup; any difference is logged, alerted and repaired from the source. |
| Cache | Redis, keyed by scope + filters + `ledgerVersion`; posting a transaction bumps the version for its Panchayat (and its ancestors), so a cache entry is never stale. Public responses also get `Cache-Control: public, max-age=300` and an ETag. |
| Limits | Daily range ≤ 366 days; yearly ≤ 5 years per request; drill-down paginated (≤ 100 rows); statement timeout on analytics queries. |
| Payload | Zero-filled series only where the axis needs it (daily, monthly); everything else returns non-empty groups only; no transaction lists inside chart responses. |
| Exports | Implemented in Stage 7 (2026-12-07) as synchronous downloads using the same aggregation functions (FINANCE-BACKEND §2.4), transaction exports paged at ≤ 5,000 rows per file. Queue-based exports for very large selections remain for Stage 11 / 12 if the Stage 12 measurements need them. |

---

## 6. Chart libraries

Chart code is **not** shared between web and mobile. Shared code lives in a small TypeScript package used by both
clients:
- the API response types (generated from the OpenAPI document)
- INR formatting
- FY helpers
- category colours
- the bilingual chart labels

| Client | Recommendation | Why |
|---|---|---|
| Next.js admin | **Recharts** | React components, SVG (crisp, printable, screen-reader friendly), keyboard-accessible tooltips, small enough for these data sizes (≤ 366 points per series), handles bars, lines, combined bar + line with two axes and donuts. Rendered as client components. Alternative if very large state-level charts are wanted later: Apache ECharts (canvas, heavier). |
| React Native app | **react-native-gifted-charts** (on `react-native-svg`) | Native, works with Expo, bar / grouped bar / line / donut with tap-to-show tooltips, light. Alternative: Victory Native (Skia-based) if the app adopts Skia anyway. Web chart libraries such as Recharts do **not** run in React Native. |

### Formatting and accessibility (both clients)

- **INR formatting.** Indian digit grouping (`₹12,40,500.00`) comes from a shared formatter written in TypeScript, because
  `Intl` support varies on React Native's Hermes engine. Axis ticks are abbreviated (`₹12.4 L`, `₹1.2 Cr`); tooltips
  and tables show exact amounts. Latin digits are the default; Gujarati digits (૧૨,૪૦,૫૦૦) are an option.
- **Colour.** The palette is safe for colour-blind users (Okabe–Ito): income in blue, expenses in orange, balance as a
  dark line. Meaning never depends on colour alone: legends, direct labels and patterns are used. Text contrast is
  at least 4.5:1.
- **Tables and screen readers.** Every chart has a table view with the same numbers. Chart containers carry an ARIA
  summary on web and an `accessibilityLabel` on mobile (e.g. "June 2026: income ₹6,20,000, expenses ₹3,85,400").
- **Motion.** Animations are limited to a short fade and are switched off when the device asks for reduced motion.

---

## 7. Decisions

| # | Topic | Status |
|---|---|---|
| D1 | Posting vs publication | **Approved with modification**: separate concepts (§7.1) |
| D2 | Date of own-source revenue | **Approved**; applies to every income receipt, grant releases included (§7.2) |
| D3 | Opening balances, carry-forward | **Approved** (§7.3) |
| D4 | Expense categories | **Approved** (§7.3) |
| D5 | Linking money to schemes | **Approved with modification**: overspending a scheme is **blocked** (§7.4) |
| D6 | Fund utilisation definitions | **Approved with clarification**: formula and basis below (§7.5) |
| D7 | Fund-account permissions | **Approved with modification**: per-account permissions inside the Panchayat; fund transfers (§7.6) |
| D8 | Payee privacy | **Approved** (§7.3) |
| D9 | Cash basis | **Approved with additions**: invoice, sanction and transaction dates kept separately (§7.6) |

### 7.1 D1 — posting and publication (approved design)

Each transaction (grant receipt, own-source receipt, expense, fund transfer, opening balance) gets two independent
statuses instead of the single `contentStatus`:

| Status | Values | Meaning |
|---|---|---|
| `postingStatus` | DRAFT → SUBMITTED → [VERIFIED] → APPROVED → **POSTED** | Accounting workflow (maker–checker; the submitter can't approve). POSTED = official record: immutable (DB trigger), `postedAt` / `postedById` recorded. |
| `publicationStatus` | UNPUBLISHED / PUBLISHED | Public visibility only. Allowed only when POSTED. Unpublishing is allowed with a reason (recorded) and never changes accounting totals. |

* Every transition writes `verification_records` and the audit log, as today.
* The immutability trigger moves from "published" to "posted".
* Migration of v0.2 rows: PUBLISHED becomes POSTED + PUBLISHED; DRAFT, SUBMITTED, VERIFIED and APPROVED keep their
  workflow state and become UNPUBLISHED.
* Public lists show only transactions that are both POSTED and PUBLISHED, with public fields only (D8).

### 7.2 D2 — date of own-source revenue (approved)

**Approved as recommended, extended:** the actual received date is kept separate from the entry date (`createdAt`,
kept for audit), drives the day, month and financial year of every report, and applies to every income receipt —
own-source receipts and grant releases (`fund_releases.receivedOn`, required to post). Expected, sanctioned or
otherwise unreceived revenue is never counted. The original proposal follows for reference.

**Problem.** `revenue_receipts` stores own-source revenue as an aggregate for a period (`periodStart`–`periodEnd`,
e.g. "property tax collected in June"). Cash basis (D9) and the daily chart need the date the money was actually
received.

**Recommended default.**

1. Add **`receivedOn`** (date) to `revenue_receipts`: the date the collected amount was received into a Panchayat fund
   account (cash book or bank). One row per deposit or remittance, as entered in the Panchayat's cash book. The period
   fields stay as the *collection period* for information ("tax for June, deposited 3 July").
2. Rules (DB CHECK):
   * `receivedOn` is required for new rows.
   * `receivedOn` ≥ `periodStart` (money cannot arrive before collection starts).
   * `financialYear` = Indian FY of `receivedOn`.
3. Cash collected over the counter and deposited to the bank later is recorded as a receipt into the **CASH** fund account on the
   collection date, and a **fund transfer** (§7.6) to the bank account on the deposit date. That matches how
   cash books are kept, and the total balance is not counted twice.
4. **Existing rows:** `receivedOn` = `periodEnd`, flagged `receivedOnEstimated = true`.
   * The admin dashboard lists these for confirmation.
   * Charts show them on that date with an "estimated date" marker in tooltips and tables.
   * Since posted rows are immutable, an estimated date is corrected with a reversal plus a new entry (audited).
5. **Not chosen:** recording each taxpayer's payment. It would bring taxpayer-level personal data into the platform
   (the approved design publishes aggregates only), and the volume would be large.

**Effect on charts.** Own-source revenue appears on the day it was received. Monthly and yearly totals follow the
receipt date, not the collection period.

### 7.3 D3, D4, D8 (approved as proposed)

* **D3 — opening balances:**
  * Entered and verified once per fund account for its first FY on the platform (with an evidence document, through the posting workflow).
  * Each later FY's opening is the previous FY's closing, stored as a **carry-forward record**: account, FY, amount, a reference to the previous year's closing, and the time computed.
  * A carry-forward is created only when the previous year is closed (all its transactions posted). It is never silently overwritten.
  * If a posted correction later changes a closed year, a new carry-forward version is created with the reason, and the history keeps every version.
* **D4 — expense categories:**
  * A configurable master with English and Gujarati names and descriptions, managed by authorised administrators (add, edit, deactivate, reorder).
  * Platform-level and state-level categories.
  * A deactivated category can't be chosen for new expenses but stays on historical ones.
  * Seeded with: road construction, drainage, water supply, sanitation, street lighting, village development, administrative expenses (plus education, health, social welfare, maintenance, salaries and honorarium, other).
  * Existing enum values are mapped, and reclassification is recorded in history.
* **D8 — payee privacy:**
  * Public APIs never return payee names, personal data, bank details, voucher numbers, UTR / cheque references, bills or internal workflow details.
  * Public lists show date, amount, category, description, project, scheme and fund source.
  * Finance administrators see the full record according to their permissions.

### 7.4 D5 — linking money to schemes (approved with modification)

**Approved, with one change to item 6 below:** spending beyond a scheme's available funds is **blocked**, not
flagged. Available funds = opening balances of accounts dedicated to the scheme + posted releases and receipts linked
to it (+ transfers into its dedicated accounts) − posted expenses linked to it. Posting is refused with
`SCHEME_FUNDS_EXCEEDED` (DB rule under a lock, so parallel postings cannot overspend). Receipts can also be linked to
a scheme; expenses for unrestricted funds need no scheme; deactivating a scheme keeps all historical links. Details
and tests: [`stage7-review/DESIGN.md`](stage7-review/DESIGN.md) §4, §5.5, §8.

**Problem.** Today grants link only to a *fund source* (where money comes from, e.g. "SBM-G central share"), and only
projects link to a *scheme* (the programme, e.g. "Swachh Bharat Mission (Grameen)"). Scheme-wise allocation, spending
and remaining balance need a link from the money itself.

**Recommended default.**

1. **Sanctions:** optional `schemeId` on `fund_allocations`. Releases belong to an allocation, so they inherit its scheme.
   The scheme is not stored again on the release (no duplication).
2. **Expenses:** optional `schemeId` on `expenses`. The scheme of an expense is its own `schemeId`, or failing that the
   scheme of its project. If both are set they must match (DB trigger).
3. **Validity:** the scheme must be active and available in the Panchayat's state (central schemes everywhere, state
   schemes in their state, Panchayat schemes in that Panchayat).
4. **Fund source vs scheme:**
   * One scheme can be funded by several sources. For example, a centrally sponsored scheme has a central share and a state share, recorded as two allocations with different fund sources and the same scheme. The scheme chart shows the total; the fund-source chart shows the split.
   * A fund source without a scheme (e.g. 15th FC untied grant) is fine.
5. **Figures per scheme** (for the selected FY, or cumulative for multi-year schemes):
   * sanctioned = posted allocations
   * released = posted releases received
   * spent = posted expenses linked to the scheme
   * remaining = released − spent (cash available for the scheme)
   * pending release = sanctioned − released (shown separately; per D9 it never affects available cash)
6. ~~Spent more than released is allowed and flagged.~~ **Superseded by the approval: blocked** (see above).
7. **Untagged money:** expenses with no scheme appear as "Not linked to a scheme". Old rows have no scheme. Posted rows
   are immutable, so a scheme is added by reversal and re-entry, not by editing.

### 7.5 D6 — fund utilisation (approved with clarification)

**Approved formula:** Overall utilisation (%) = Net posted expenses ÷ Total available funds × 100, where Total
available funds = Opening balance + Actual posted receipts. Only money actually received and posted counts (sanctioned
but unreceived funds are excluded); reversals and adjustments are netted; actual posted payments only. Source-wise
utilisation uses current-year receipts where opening balances cannot be attributed, and includes the opening balance
of a single-source dedicated account. Every percentage is returned with its numerator, denominator, formula, basis and
notes (the limitation is stated in reports), never as a bare number. Scheme utilisation uses the same "available
funds" as the D5 block. Worked values: [`stage7-review/DESIGN.md`](stage7-review/DESIGN.md) §5.3–5.4.
The original proposal follows for reference; where it differs, the text above applies.

All percentages are computed on the server in `numeric`, rounded half-up to one decimal, and returned as strings. A
zero denominator returns `null`, shown as "Not applicable", never 0 % or an error. Values above 100 % are shown as they
are and flagged, never capped. Reversals are included net.

| Measure | Formula | Shown on |
|---|---|---|
| **Overall utilisation** (Panchayat, period) | posted expenses in period ÷ (opening balance + posted income in period) | "Fund utilisation" card, yearly chart |
| **Fund-source utilisation** | posted expenses charged to the source ÷ posted receipts from the source, in the selected FY | fund-source and central / state / own charts |
| **Scheme utilisation** | spent ÷ released (§7.4), for the selected FY or cumulative | scheme chart, citizen scheme bars |
| **Sanction utilisation** (secondary) | spent ÷ sanctioned | scheme table column only |

Why "spent ÷ released" for sources and schemes:
* Utilisation certificates for grants report expenditure against funds actually received, so the dashboard matches
  the figures Panchayats already report.
* Sanctions not yet released are not cash (D9).

**Limitation:** opening balances are kept per fund account, not per source. Fund-source utilisation therefore uses
this year's receipts only. Where a fund account holds exactly one source (e.g. a 15th FC tied-grant account), the
dashboard also shows utilisation including that account's opening balance.

Example: opening ₹12,40,500 + income ₹48,75,000 = ₹61,15,500 available; expenses ₹31,20,250 → overall utilisation
51.0 %.

### 7.6 D7 and D9 — approved, with what they add to the design

**D7 — fund-account permissions inside the Panchayat:**
* Permissions stay scoped to the Panchayat (RBAC). Within it, a finance role assignment can optionally be limited to
  certain fund accounts (`role_assignment_fund_accounts`; none listed = all accounts of that Panchayat).
* Every finance query and action checks both levels.
* Managing receipts, expenses, approvals and fund transfers needs the finance permissions (`finance.create`,
  `finance.approve`, `finance.post`, `finance.publish`, `finance.transfer`). Only administrators with
  `finance.accounts.manage` create or close fund accounts.
* **Fund transfers** (new): money moved between two accounts of the same Panchayat (e.g. cash deposited to the bank).
  * Recorded once in `fund_transfers`, with the same posting workflow.
  * Changes the two account balances but is **not** income or expense, so totals are not inflated.
  * Shown in the account view and in the drill-down, not in the income / expense charts.
* Bank account numbers are stored and shown masked (last 4 digits), and never returned by public APIs.
* All finance actions go to the audit log.

**D9 — cash basis, extra dates:**
* Income counts on the date received (`receivedOn`), expenses on the payment date (`paymentDate`). Sanctions and
  unpaid bills never affect available cash.
* Dates kept separately where they exist: sanction date (`fund_allocations.orderDate`), release date
  (`releasedOn`), receipt date (`receivedOn`), invoice / bill date and number (new optional `invoiceDate`,
  `invoiceNumber` on expenses), payment date.
* Reconciliation tests: opening + Σ daily = monthly closing; Σ monthly = annual; annual closing = next year's
  carry-forward opening.
* An expense row records a payment. A register of **unpaid bills** (liabilities) is not part of release 1; see the
  open question below.

### 7.7 Questions resolved (approved)

1. **No unpaid bills register in release 1.**
   * Release 1 records actual receipts and actual payments only.
   * Pending or unpaid bills never reduce available cash, never count as paid expenses, and never affect closing
     balances or carry-forward.
   * Extensibility: a future `bills` (liabilities) table can be added on its own, with an optional link from a
     payment to the bill it settles (`expenses.billId`, nullable). Existing posted transactions need no change, and
     cash figures stay based on payments only.
2. **Public coverage note: no unpublished counts or amounts.** Public dashboards and APIs:
   * show published records only
   * carry the label "Published records only" / "માત્ર પ્રકાશિત નોંધો" on every summary and chart
   * show the last publication date (`coverage.publishedThrough`) and the time the data was generated (`asOf`)
   * never describe published totals as the Panchayat's complete accounting balance (the card is titled
     "Published balance", not "Available balance")

   Admin reports continue to include all posted transactions.

## 8. Delivery plan (Stage 7, Finance)

The detailed migration and test plan is [`stage7-review/DESIGN.md`](stage7-review/DESIGN.md) §7–8. Item 1 below starts
only after explicit approval of that design.

1. Additive migration: G1–G5, separate posting / publication statuses (D1), carry-forward records (D3), category
   master (D4), per-account permissions and fund transfers (D7), extra dates (D9), the ledger view, the rollup table
   with its trigger, and CHECKs. It comes with DB tests,
   including reversals, FY boundaries (31 March / 1 April), and rollup = source.
2. Finance entry APIs (allocations, releases, receipts, expenses, opening balances, fund accounts) with the existing
   maker–checker workflow.
3. Analytics service and the admin + public endpoints above. Tests check that the totals agree with each other, that
   scope is enforced, that pending rows never appear in totals, that public responses carry no private fields, that
   Gujarati labels are returned, and that money is always a string.
4. Nightly reconciliation job; cache with `ledgerVersion`.
5. OpenAPI types published for the client phase; Next.js dashboard and React Native charts built on them.
