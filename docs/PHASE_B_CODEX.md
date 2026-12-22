# SKU POS: Accounting Phase B handover

This document is for an AI coding agent (Codex) continuing the work. Read it fully before you write any code.

## 1. The project and its owner

- **What it is:** SKU POS is a point-of-sale and inventory system for one Bangladeshi superstore that sells groceries, phones, clothes and shoes. Money is in Taka (Tk). The shop takes cash, bKash, Nagad, cards and baki (customer credit).
- **Stack:**
  - Client: React, TypeScript and Vite, with plain CSS in `client/src/style.css`.
  - Server: Express 5 and TypeScript, with zod for validation.
  - Database: PostgreSQL, called `sku_pos`. Tests use `sku_pos_test`.
- **About the owner:** they have no ERP or accounting experience and rely fully on the agent's recommendations.
  - Discuss and plan in plain language before building anything. Ask for approval, then build.
  - On screen, write in plain shop words: "money in", "what you owe", "baki". Never show words like "debit", "credit" or "accrual" in the UI.
- **What the owner expects:** design for growth (more staff, more shops later); never delete a posted document; every number must be traceable to the document behind it.

## 2. Commands

| Task | Command |
|---|---|
| Tests (wipes and reseeds `sku_pos_test`) | `npm test` (from the repo root) |
| Reset the sample shop | `npm run db:reset` |
| Build the client | `npm run build` |
| Typecheck | `npx tsc --noEmit -p client`, and `npx tsc --noEmit -p .` inside `server` |
| Run the app | `cd server && npx tsx --env-file=.env src/index.ts`, then open http://localhost:4000 |

Never print or commit the contents of `.env`. This is not a git repository.

## 3. Work done so far

- **Phases 1 to 4:**
  - stock ledger (`stock_movements`; every change goes through `moveStock()` in `server/src/stock.ts`);
  - weighted average cost;
  - document numbers in the form PREFIX-YYYY-NNNNN, from `nextNo()`;
  - purchase orders, goods receipts, supplier bills with a three-way match, supplier payments (oldest bill first), debit notes;
  - batches and expiry, sold first-expiry-first-out;
  - stock count;
  - a Rules page.
- **Phase 5** (IMEI tracking, logins, multiple locations) was postponed by the owner.
- **Accounting Phase A is done and tested.** All accounting code lives in `server/src/accounting/`:
  - `schema.sql`: the chart of accounts, customers, expenses, transfers, owner entries, drawer sessions, opening balances, `journal_entries` and `journal_lines`. Two database triggers protect the books: debits must equal credits (a deferred constraint), and posted entries can't be changed.
  - `engine.ts`: `post()` and `reverse()`. Amounts are handled in paisa. The drawer guard blocks cash postings while the drawer is closed. Cash, bKash/Nagad and the card machine can't go below zero; a bank account can.
  - `postings.ts`: one posting rule per document type. `postDoc()` posts a document, `voidDoc()` cancels it with a mirror entry, and `rebuildBooks()` reposts the whole history.
  - `controller.ts`: every `/api/accounts`, `/transfers`, `/expenses`, `/customers`, `/customer-receipts`, `/owner`, `/drawer`, `/opening` and `/accounting/*` route.
  - Client: `client/src/Money.tsx` (Today's cash, Expenses, Cash & bank, Owner's money, Profit & Loss, Opening balances) and `client/src/Customers.tsx`. Baki at the till is in `Sell.tsx`.
- **Owner's rule:** everything related to accounting stays in the separate engine and controller. Other modules only call `postDoc` or `voidDoc` inside their own transaction.

## 3a. Menu modules: where each page belongs

The menu is defined in `NAV` in `client/src/main.tsx`. Each page goes in exactly one group, and every page has its own `#key` address.

| Group | Pages today | Rule for what goes here |
|---|---|---|
| Dashboard | Dashboard | Summary cards only, each linking to its page |
| POS (Sell) | The till | Selling only |
| Returns & exchanges | Customer returns | Goods coming back from customers |
| **Sales** | Sales history, Customers | Customers, their dues and statements |
| **Purchasing** | Purchase orders, Quick purchase, Goods received, Supplier bills, Return to supplier, Suppliers & payments | Everything to do with suppliers |
| **Inventory** | Products, Stock count, Expiry, Stock history | Goods and stock quantities |
| **Accounts** (route key `money`) | Today's cash, Expenses, Cash & bank, Owner's money, Profit & Loss | Daily money work and money reports |
| **Setup** | Shop details, Product structure, Rules, Opening balances | Settings and one-time setup. **Every shop rule or setting goes on the Rules page** (`Setup.tsx`, tab `rules`), inside a card for its area: Sales, Purchasing, Accounts, and so on. Never put a setting on a working page. |

**Every page that exists today**

Client files are in `client/src/`. Server files are in `server/src/`.

| Group | Page (address) | Client file | Server file | What it does |
|---|---|---|---|---|
| Dashboard | Dashboard (`#dashboard`) | Dashboard.tsx | app.ts `/dashboard`, accounting `/accounting/summary` | Today's sales and profit, 7-day chart, orders waiting, supplier dues, stock value, expiry, cash drawer, month profit, customer dues, items to reorder |
| POS | POS (Sell) (`#sell`) | Sell.tsx, Receipt.tsx | app.ts `/sales`, `/lookup` | Barcode and tile selling, units and packs, discount, VAT, Cash/bKash/Card/Baki, customer picker, expired-stock rule, exchange checkout, printed receipt |
| Returns | Returns & exchanges (`#returns`) | Returns.tsx | app.ts `/returns` | Return against a bill, refund or exchange, reason, return slip. A credit sale's return first comes off what the customer owes |
| Sales | Sales history (`#sales`) | Sales.tsx | app.ts `/sales` | Bills list, reprint, cancel a bill |
| Sales | Customers (`#customers`, `#customers/ID`) | Customers.tsx | accounting `/customers`, `/customer-receipts` | Customer list (phone, group, credit limit), what each owes, overdue, statement with print and WhatsApp, take a payment |
| Purchasing | Purchase orders (`#purchase-orders`) | Purchasing.tsx | purchasing.ts | Order from suppliers, order from low stock, send, A4 print, cancel |
| Purchasing | Quick purchase (`#quick-purchase`) | Receive.tsx | purchasing.ts | Receive goods with no order |
| Purchasing | Goods received (`#goods-received`) | Receive.tsx | purchasing.ts | Delivery against an order: damaged, missing and extra; batch and expiry; price check against the minimum margin; GRN print; cancel |
| Purchasing | Supplier bills (`#supplier-bills`) | Payables.tsx | payables.ts | Bill checked against the order and the delivery (three-way match), cancel |
| Purchasing | Return to supplier (`#supplier-returns`) | Payables.tsx | payables.ts | Send goods back, choose the batch, debit note, cancel |
| Purchasing | Suppliers & payments (`#suppliers`) | Payables.tsx | payables.ts | Supplier statement, pay (oldest bill first, choose the account it was paid from), advances, refunds from the supplier |
| Inventory | Products (`#products`) | Products.tsx | app.ts | Products, variants, SKUs, barcodes, units and packs, prices, reorder level, batch tracking on or off |
| Inventory | Stock count (`#stock-count`) | StockCount.tsx | app.ts `/adjustments` | Count, the difference with a reason, per batch, "+ Batch not listed" |
| Inventory | Expiry (`#expiry`) | Batches.tsx | batches.ts | Expired and soon-to-expire batches, fix dates |
| Inventory | Stock history (`#stock-history`) | History.tsx | app.ts | Every stock movement (the permanent stock ledger) |
| Accounts | Today's cash (`#cash`) | Money.tsx `Drawer` | accounting `/drawer` | Open the drawer, the amount that should be there, move cash to the safe, count notes at closing, Z-report, past days |
| Accounts | Expenses (`#expenses`) | Money.tsx | accounting `/expenses`, `/recurring-expenses` | Add, pay later, staff advance, monthly expenses, cancel |
| Accounts | Cash & bank (`#accounts`, `#accounts/ID`) | Money.tsx | accounting `/accounts`, `/transfers` | Account balances, statement, move money with a fee, add an account or stop using one |
| Accounts | Owner's money (`#owner`) | Money.tsx | accounting `/owner`, app.ts `/adjustments` | Money in or out, goods taken home |
| Accounts | Profit & Loss (`#profit-loss`) | Money.tsx | accounting `/accounting/pl`, `/journal`, `/check` | Month compared with the month before, drill-down to the documents, books self-check |
| Setup | Shop details (`#shop`) | Setup.tsx | app.ts `/settings` | Name, address, phone, receipt footer |
| Setup | Product structure (`#structure`) | Setup.tsx | app.ts | Categories, attributes, units |
| Setup | Rules (`#rules`) | Setup.tsx | app.ts `/settings` | Sales card (VAT %, expired-sale rule), Purchasing card (over-delivery rule and limit, minimum margin), Accounts card (drawer required, cash shortage flag, credit-limit rule, credit days) |
| Setup | Opening balances (`#opening`) | Money.tsx | accounting `/opening` | One-time first-day balances |

Shared client code: `api.ts` (API calls, types, `tk()`, `day()`) and `Docs.tsx` (A4 document layout). Shared server code: `stock.ts`, `db.ts`, `util.ts`, `migrate.ts`, `seed.ts`.

**Where the Phase B features go**

| Feature | Menu group | Page |
|---|---|---|
| B1 Balance sheet | Accounts | New page "Balance sheet" |
| B2 Cash flow | Accounts | New page "Cash flow" |
| B3 Trial balance and general ledger | Accounts | New page "Accountant view", placed last in the group |
| B4 Customer aging | Sales | A tab on the Customers page |
| B4 Supplier aging | Purchasing | A tab on Suppliers & payments |
| B5 Reconciliation and cheques | Accounts | Inside the Cash & bank page: a "Match statement" action on each account, plus a "Cheques" tab |
| B6 Month close | Setup | Page "Close month" (lock, reopen, year close and history all on it) |
| B7 VAT summary | Accounts | New page "VAT". The input VAT field goes on the Supplier bill form (Purchasing) |
| B8 Write-off and credit note | Sales | Actions on the customer statement |
| B9 Budgets | Accounts | A "Budget" column and button on Expenses. The budget amounts are set there too, because they are working data, not rules |
| B10 Fixed assets | Accounts | New page "Equipment" |
| Every new setting (lock rule, VAT rates, depreciation years) | Setup | The Rules page, Accounts card |

If the Accounts group grows past about 8 pages, split it into **Accounts** (daily work) and **Reports** (P&L, Balance sheet, Cash flow, VAT, Accountant view). Ask the owner before you do this.

## 3b. Phase B progress (updated 2026-12-21)

Phase B is being built by more than one agent: Codex, and Claude while Codex's token limit was used up. Before you continue, read this section, then the files it names.

| Feature | Status | Where it is |
|---|---|---|
| B1 Balance sheet | Done and accepted | `server/src/accounting/balance-sheet.ts`, `client/src/BalanceSheet.tsx`, Accounts → Balance sheet |
| B2 Cash flow | Done and accepted | `cash-flow.ts`, `CashFlow.tsx`, Accounts → Cash flow |
| B3 Accountant view | Done and accepted | `accountant.ts`, `Accountant.tsx`, Accounts → Accountant view |
| B4 Aging reports | Done and accepted | `aging.ts`, `Aging.tsx`. Customers page → "Who owes you by due date" (`#customers/aging`). Suppliers & payments → "What you owe by due date" (`#suppliers/aging`) |
| B5 Reconciliation and cheques | Done (built by Claude) | `reconcile.ts`, `Reconcile.tsx`. Cash & bank → an account → **Match statement** (`#accounts/ID/match`); Cash & bank → **Cheques** (`#accounts/cheques`). Marks are kept in `recon_marks`, keyed by (account, doc_type, doc_id, reversal), never by journal line id, so they survive `rebuildBooks`. A bounce cancels the payment through `voidDoc` and is recorded in `cheque_bounces`. A cheque can't bounce once it's ticked on a statement. Only the latest matching of an account can be undone. Cash is counted, not matched. |
| B6 Month close and year-end close | Done (built by Claude) | `close.ts`, `CloseBooks.tsx`, Setup → **Close month** (`#close-month`). One lock date `shop_settings.books_locked_to`; `post()` refuses any entry dated on or before it unless `guard:false`. Reopening needs a reason, is logged in `period_log`, and is refused inside a closed year. Year ends 30 June (Bangladesh tax year); the closing entry `year_close` (doc no `YE-2026`) empties income/expense into **3200 Profit from past years**, is replayed by `rebuildBooks` from `year_closes`, and is left out of Profit & Loss. A year close can't be undone. |
| B7 VAT summary | Done (built by Claude) | `vat.ts`, `Vat.tsx`, Accounts → **VAT** (`#vat`). All VAT lives in 2300: sales/returns = output VAT, supplier bills carry `input_vat` (debit 2300; the 3-way check compares the bill *without* VAT to the goods received), `vat_payments` (VAT-2026-00001, period month, challan) pay it from a money account and can be cancelled. P&L's VAT line counts only sales and returns. Cash flow shows "VAT paid to the government". Debit notes to suppliers don't split VAT yet. |
| B8 Write-off and credit note | Done (built by Claude) | `customer-adjust.ts`, `AdjustModal` in `Customers.tsx`. Buttons **Credit note** and **Write off** on the customer statement. Table `customer_adjustments` (WO-/CN- numbers, reason required, cancel needs a reason). Write-off: Dr 5300 Bad debts written off / Cr 1500, never more than owed. Credit note: Dr 4200 Discounts given / Cr 1500; past the debt it becomes an advance. Customer-dues books check includes them. No link to a specific sale and no separate printed slip (reason text covers it). |
| B9 Budgets | **Postponed by the owner (2026-12-21)** | Nice-to-have for a shop; build later. Plan: monthly budget per expense category set on Expenses, carried forward month to month (a change applies from that month on), budget vs actual panel counted like P&L, a non-blocking warning on the expense form, one dashboard line |
| B10 Fixed assets | **Postponed by the owner (2026-12-21)** | Plan: Accounts → Equipment; cost spread straight-line over its life (computers 3 y, fridge/AC/generator 5 y, furniture 10 y), monthly wear posted automatically at month close (never twice), sell/scrap with gain or loss, items under Tk 5,000 stay expenses (setting in Rules). Balance sheet line "Equipment (after wear)", P&L "Equipment wear", cash flow "Bought equipment" |
| Loans and Other income | Done (built by Claude, 2026-12-21) | `loans.ts`, `Loans.tsx`. Accounts → **Loans** (`#loans`): `loans` + `loan_moves` (LOAN-…; borrow = Dr money / Cr 2400 Loans to repay; repay = Dr 2400 principal + Dr 5400 Loan interest / Cr money; borrowing can't be cancelled while repayments exceed it). Accounts → **Other income** (`#other-income`): `other_income` (INC-…) into income categories 4500–4880 (`is_category`, type income; `/accounts?kind=income`; `kind=category` now excludes income). P&L has an "Other income" section added to net profit; balance sheet row "Loans to repay"; cash flow "Loans received/repaid" in the owner group (renamed "Owner and loans") and "Other income" in trading; books check "Loans = borrowed − repaid". |
| Chart of accounts and cost centers | Done (built by Claude, 2026-12-21) | Setup → **Chart of accounts** (`ChartOfAccounts` in `Departments.tsx`; grouped by type, add/rename/hide own accounts, system ones locked). Cost centers: `departments` table; `categories.dept_id` (a top-level category gets its own department by trigger; others inherit via `dept_of_category()`); `journal_lines.dept_id` (NULL = Shared) set by the sale, return, adjustment and expense posting rules (`byShare`/`exact` in postings.ts split amounts so totals stay exact); `expenses.dept_id` (Department select on Expenses). Changing a category's department runs `rebuildBooks`, so history moves; upgrading an old database rebuilds once. Reports → **Profit by department** (`/api/accounting/departments`) spreads Shared by share of net sales; its total equals P&L. The menu is now split: **Accounts** (daily work) and **Reports**. |
| Phase B | **Finished** for now | B1–B8 done; B9 and B10 on the future list (3c) |

Decisions already made during B1–B4. Keep them.
- **Money format:** `tk()` shows 2 decimals for amounts that aren't whole taka, and no decimals for whole taka. Zero shows as "—" in report tables.
- **Report pattern:**
  - A title row with Print on the right.
  - A date picker, or From/To pickers.
  - A comparison column for the previous period or previous month-end.
  - A balance check, green when OK and a red difference when not.
  - Click-through to the entries behind a number. Links underline only on hover; totals aren't links.
  - Screenshots are saved outside the project folder.
- **Advances:** a supplier advance counts as something the shop has. A customer advance counts as something the shop owes. Never show either as a negative line.
- **Unknown accounts:** an account with a balance that has no line of its own appears under "Other". A report never hides an amount.
- **Books check:** `/api/accounting/check` now also checks "No cash, bKash/Nagad or card account below zero on any day". In the sample data, opening stock and stock bills are paid from the bank.
- **Aging rules:**
  - Suppliers are aged by the bill's due date. Customers are aged from the sale date plus `credit_days`.
  - Payments, returns and debit notes clear the oldest bills first. A cancellation clears its own bill first (a fix Claude added).
  - The total minus advances equals the Balance sheet figure on every day (there is a test for this).
- **Tests:** 24 pass. Every report has a test that it adds up on every day of the sample month, and `/api/accounting/check` must stay OK.
- **Sample data note:** sample supplier bills fall due 5 days after the bill date, so most supplier dues show as overdue. That is correct for the data. Real suppliers usually give 15–30 days.
- **Owner's request for later (B6):** also add a year-end close that moves each year's profit into the owner's share, so sales and expenses start again from zero each year.

## 3c. Future list (agreed with the owner, not scheduled)

- **B9 Budgets** (see 3b).
- **Login, registration, users and permissions.** Today there is no login, only a "your name" box. Needed: sign in per person, roles (owner, manager, cashier), and owner-only actions such as write-offs, reopening a closed month, closing the year, cancelling sales and changing prices.
- **B10 Fixed assets** (see 3b).
- **Backups:** one-click database backup to a file, plus an automatic daily copy.

## 4. Phase B scope (recommended order)

Phase B turns the books into the reports an owner, a bank and the tax office ask for.

| # | Feature | Notes |
|---|---|---|
| B1 | **Balance sheet** | What the shop owns, owes and is worth, on any date. Must balance. |
| B2 | **Cash flow report** | Money in and out by kind (sales, suppliers, expenses, owner) for a period, for each account and in total. |
| B3 | **Trial balance and general ledger** | An "Accountant view", hidden behind a toggle. Export to CSV/Excel for an outside accountant. |
| B4 | **Aging reports** | What customers owe and what you owe suppliers, split into 0–30, 31–60, 61–90 and 90+ days. One page per party, with print and WhatsApp. |
| B5 | **Bank and wallet reconciliation** | The owner types or imports the statement balance and ticks entries that cleared. Track cheques: issued → cleared or bounced. A bounced cheque reverses the payment. |
| B6 | **Period close (lock)** | When a month is closed, nothing can be posted with a date inside it. Corrections are posted in an open period. Unlocking needs a reason and is logged. |
| B7 | **VAT summary** | Output VAT from sales and input VAT from supplier bills, by month, for the Bangladesh VAT returns (Mushak). Phase A only shows output VAT on the P&L. Bills need an input VAT field; account 2300 needs an input VAT account beside it. |
| B8 | **Customer credit notes and write-off** | Write off bad debt with a reason (posted to an expense account). Give a credit note without a return of goods, for example a price correction. |
| B9 | **Budgets per expense category** | Budget against actual, month by month, on the Expenses page. |
| B10 | **Small fixed assets** | Fridge, shelves, generator: buy them as an asset and depreciate them monthly with an automatic posting (straight-line). |

Leave these out (level 3, wait for the owner): multiple shops and branches, multiple currencies, payroll, a full Mushak export file, an audit-trail user interface (this one needs logins from Phase 5).

## 5. Rules for building Phase B

1. **The books are only written through the engine.** Every new document gets:
   - a table and a document number (`nextNo` with a new prefix);
   - a rule in `RULES` in `postings.ts`;
   - an entry in the `HISTORY` union, so `rebuildBooks` replays it;
   - its void handled by `voidDoc`.
2. **Post in the same database transaction** as the document. Never fix the books with UPDATE or DELETE; post a reversal instead.
3. **Reports read `journal_lines`** joined to `journal_entries`; they do not recompute from documents. The self-check (`/api/accounting/check`) compares the two. Add a check for every new sub-ledger, for example input VAT and fixed assets.
4. **Dates and money:**
   - Postgres DATE values come back as strings (type parser 1082 in `db.ts`). Keep it that way, or dates shift by a day in UTC+6.
   - NUMERIC values come back as JS numbers. Do money arithmetic in paisa (`cents()` in `util.ts`).
5. **Period lock (B6) goes inside `post()`** in `engine.ts`, not in every controller, so no document type can skip it. The one exception is `rebuildBooks`, which posts with `guard:false`.
6. **Keep the database installable on an existing shop:** use `IF NOT EXISTS` and `ALTER ... ADD COLUMN IF NOT EXISTS`. `installAccounting` runs at startup.
7. **UI:**
   - Follow the existing patterns in `Money.tsx`: `card`, `stack` labels, the `pair` grid, the `ledger pl` tables and `tk()` formatting.
   - Use plain words, no emoji and no exclamation marks.
   - Every report has print, and a drill-down to the documents behind each number.
8. **Seed:** `server/src/seed.ts` builds a realistic month of trading and calls `rebuildBooks` at the end. Extend it so every new feature has sample data: a cleared and a bounced cheque, a closed month, a written-off customer, one fixed asset.

## 5a. UI design rules

The owner's standing rule: plan every UI change first and show the plan, then build it.

Claude used two design skills on this project, "unslop" and "ui-ux-pro-max". You don't have them, so their rules are written out below. Follow them on every new page.

**Look**
- Use the existing style only: the dark sidebar, a light grey page, white cards, and the one green accent (`--accent` in `style.css`). Don't add new colors, gradients, glows, coloured shadows or emoji.
- Use the green accent only for the main button, the selected item and the one important number. Red means a problem, amber means a warning, green text means OK.
- Icons come from the existing line-icon set in `main.tsx`: one size and one stroke.
- Spacing is in steps of 4px (4, 8, 12, 16, 24). Things that are the same have the same size. Numbers line up on the right and use tabular figures.
- Type: weights 400–600 only, sentence case, no labels in all capitals, no italic.

**Words**
- Use plain shop English. A heading names the page or the period, for example "December 2026". No exclamation marks and no full stop at the end of short labels.
- Format money the same way everywhere, with `tk()`. Every change shows what it is compared with, for example "vs last month".
- An empty list explains what to do next. When a button is disabled, a short hint next to it says why.

**Layout**
- A page has a title row, with at most one main action button on the right. Below that is the content, as cards and tables.
- Put forms in a side card (the `.cols` layout) or in a modal. Labels sit above their fields (`.stack`), and two short fields share a row (`.pair`).
- A report has: a period picker, a print button, a comparison with the previous period, and a click on any number to see the documents behind it.
- Stat cards hold only a label, a number and one muted line. No mini charts inside them.
- Show one main chart per page at most, with one accent colour; everything else in it is neutral grey.

**Usability and accessibility**
- Every field has a visible label. Every button with only an icon has an `aria-label`.
- Use the native date input. The keyboard must work everywhere. Modals can be closed and use `role="dialog"`.
- Ask for confirmation before any cancel or void, and ask for the reason.
- Show errors next to the problem, and say both the cause and the fix.
- Click targets are at least 32px tall. Text contrast is at least 4.5:1.
- Motion: only quick colour changes on hover, nothing that loops or bounces.

**Check before you hand it over**
- Take a screenshot of the page at 1440px wide.
- Compare it with Today's cash or Profit & Loss: it should look like part of the same app.
- If it looks like a generic template or a different product, fix it.

## 6. Testing and trying it out

- Add one integration test per feature to `server/src/app.test.ts`. Use the same style as the existing "money: …" test, which calls the real HTTP API against `sku_pos_test`.
- Every test must end by calling `/api/accounting/check` and asserting `ok === true`.
- **Must-pass scenarios:**
  - **Balance sheet:** it balances on every date in the seeded month. Assets = liabilities + equity + profit to date.
  - **Period lock:** posting into a closed month → 409. A void of an old document posts on today's date.
  - **Bounced cheque:** the supplier's or customer's balance comes back exactly.
  - **Input VAT:** a supplier bill with VAT. VAT payable = output − input.
  - **Depreciation:** it runs once per month only. Running it again does nothing.
  - **Rebuild:** running `rebuildBooks` gives the same balances as live posting. Compare the trial balance before and after.
- Afterwards, run in this order: `npm test`, `npm run db:reset`, `npm run build`. Then open each new page in a browser and compare the numbers with the P&L and the dashboard.
- **Rounding:** check edge cases with VAT on discounted bills. The stock check has a tolerance of Tk 50 because the average cost is kept to 4 decimals.

## 7. Choosing the AI model and reasoning effort

| Work | Model and effort |
|---|---|
| Engine changes, posting rules, period lock, VAT logic, test design | The strongest reasoning model available, at **high** reasoning effort. Mistakes here corrupt money. |
| Report SQL (balance sheet, aging, cash flow) | A strong model at medium to high effort. Check every result against the self-check. |
| UI pages, CSS, copy, seed data | A faster model at medium effort is fine. |
| Code review before handing work to the owner | A separate pass at high effort, looking only at money paths and transactions. |

Think before coding on anything that touches `engine.ts` or `postings.ts`. For each document type, write down its debit and credit lines and its void before writing the code.

## 8. Advice

- **Build one feature at a time:** B1–B4 first (read-only reports, low risk), then B6 (lock), then B5 and B7–B10. Show the owner a screenshot after each one.
- **Read-only reports are safe; postings are not.** Spend your care on new posting rules.
- **Before changing anything, read** `engine.ts`, `postings.ts` and the money test in full.
- **Don't add libraries.** Use CSV export with a plain Blob download, and the browser's print for PDFs.
- **Explain each finished feature to the owner** in 3–5 plain sentences: what it shows and when to use it.
