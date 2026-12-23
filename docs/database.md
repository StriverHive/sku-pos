# SKU POS database guide

How the database is built, what every table is for, how the tables connect, and the rules that keep the data safe.
Written for the owner and for developers joining the project. Table names are in `code`.

- Engine: **PostgreSQL** (version 18 on the shop PC)
- Databases: `sku_pos` (the shop's real data) and `sku_pos_test` (wiped and rebuilt on every test run)
- **64 tables** in 8 groups (every column: [database-tables.md](database-tables.md)), one SQL file per group in [`database/schema/`](../database/schema/)
- Connection string: `DATABASE_URL` in `backend/.env`

---

## 1. The big picture

```
                 ┌──────────────┐
                 │   SETTINGS   │  shop details, rules, currency, time zone, document numbers
                 └──────────────┘
┌──────────┐   ┌──────────────┐   ┌──────────┐   ┌───────────┐
│ CATALOG  │──▶│  INVENTORY   │◀──│  SALES   │◀──│ CUSTOMERS │
│ products │   │ stock moves, │   │ bills,   │   │ dues,     │
│ variants │   │ batches      │   │ returns  │   │ points,   │
└──────────┘   └──────────────┘   └──────────┘   │ installm. │
      ▲               ▲                ▲          └───────────┘
      │        ┌──────────────┐  ┌──────────┐
      └────────│  PURCHASING  │  │  OFFERS  │
               │ POs, delivery│  │ discounts│
               │ supplier dues│  │ codes    │
               └──────────────┘  └──────────┘
                        │              │
                        ▼              ▼
                 ┌─────────────────────────┐
                 │       ACCOUNTING        │  every money event becomes a balanced journal entry
                 └─────────────────────────┘
```

Three ideas run through the whole design:

1. **Documents, then effects.** A user makes a *document*: a sale, a delivery, an expense. The system then writes its
   *effects*: stock moves in `stock_movements` and money in `journal_entries` / `journal_lines`. Screens and reports read
   the effects, so everything adds up the same way everywhere.
2. **Nothing important is deleted.** Documents are *cancelled* (`voided_at` set), and the cancel writes reversing
   effects. Stock history and the books are permanent: database triggers refuse any edit or delete.
3. **One currency unit in storage, whole cents in calculations.** Amounts are stored as `NUMERIC(12,2)`
   (e.g. 1450.00). The code turns them into whole cents (145000) before adding or multiplying, so rounding never drifts.

---

## 2. How the tables are created and upgraded

| Step | When | What runs |
|---|---|---|
| New database | `npm run db:setup` / `db:reset` | `catalog` → `settings` → `purchasing` → `sales` → `inventory` (this order, because later tables point at earlier ones), then a sample shop |
| Every start | `npm run dev` / `npm start` | `accounting` → `customers` → `offers`. These only add what is missing (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`). An existing shop picks up new features this way without losing data |
| First start of an old shop | automatic | the accounting engine posts the shop's whole history into the books once |

Code: [`backend/src/migrate.ts`](../backend/src/migrate.ts) and `installAccounting` in
[`backend/src/accounting/postings.ts`](../backend/src/accounting/postings.ts).

> Known limit: there are no numbered migration files yet. Fine for one shop; needed before updating many shops (see the audit, C3).

---

## 3. Settings (`settings.sql`)

| Table | What it holds |
|---|---|
| `shop_settings` | **One row**: name, address, phone, VAT %, receipt footer, currency symbol and number style, **time zone**, and every rule from Setup → Rules (over-delivery, expired stock, minimum profit, cash drawer, credit limits, points, reminders, installments, offers). Many engines add their own columns here |
| `doc_counters` | The last number used per document type and year: `INV` 2026 → 123 means the next bill is `INV-2026-00124`. The row is locked while a number is taken, so two tills never get the same one |

Document prefixes: `INV` bill, `RET` customer return, `PO` purchase order, `GRN` delivery received, `BILL` supplier bill,
`PAY` supplier payment, `DN` return to supplier, `ADJ` stock adjustment, `EXP` expense, `CLS` drawer day, `RCV` customer payment,
`TRF` transfer, `KST` installment plan, and others.

---

## 4. Catalog (`catalog.sql`): what the shop sells

```
categories (tree: Electronics › Phones › Smartphones)
   │ 1 ─── * 
products (Samsung Galaxy A16)
   │ 1 ─── *
variants (6 GB / 128 GB / Black · SKU XS-SPH-A16-6-128-BLK · stock · cost)
   │ 1 ─── *                      │ * ─── * (via variant_values)
variant_units (Piece Tk 22,999)   attribute_values (6 GB, 128 GB, Black) ── attributes (RAM, Storage, Colour)
   │ * ─── 1
units (Piece, Carton, Kg)
```

| Table | What it holds |
|---|---|
| `categories` | The product tree, up to 3 levels (`parent_id` points at the parent). `code` goes into the SKU. `dept_id` = which department its profit counts in |
| `products` | One product: name, category, usual supplier, "track batches and expiry?", "warn N days before expiry" |
| `attributes` | The kinds of options: RAM, Storage, Colour, Size. `position` sets their order in the SKU |
| `attribute_values` | The options themselves: 8 GB, Black, XL, each with a short code for the SKU |
| `variants` | **The thing that is stocked**: one exact version of a product, with its SKU, `stock_quantity` (always in the smallest unit), average `cost_price` and reorder level |
| `variant_values` | Which option values a variant has (6 GB + 128 GB + Black) |
| `units` | Ways of selling: Piece, Bottle, Carton, Kg |
| `variant_units` | **What the till sells**: a variant in a unit, with how many smallest units it holds (a carton = 24 bottles), the selling price and the barcode |

Why two levels (variant and unit): a carton and a bottle of the same water share **one** stock. Selling 1 carton takes
24 from the bottle count. Prices and barcodes belong to the unit; stock and cost belong to the variant.

---

## 5. Inventory (`inventory.sql`): where stock comes from and goes

| Table | What it holds |
|---|---|
| `stock_movements` | **Every stock change ever**: +240 received, −2 sold, +1 returned, −3 damaged. Each row stores the stock and average cost *after* it, and which document caused it. **Permanent**: a trigger refuses edits and deletes |
| `batches` | For products with expiry: each batch's number, expiry date, quantity left and cost. Sales take the soonest-expiring good batch first (FEFO) |
| `adjustments` / `adjustment_lines` | Stock counts and corrections (damaged, lost, found, expired), with the reason and the count before |
| `price_changes` | History of selling-price changes per unit: old, new, why, who |

`variants.stock_quantity` is the fast "how many now". `stock_movements` is the full history that explains it.
Every change goes through one function, `moveStock`, which locks the variant row, refuses to go below zero and writes both.

---

## 6. Purchasing (`purchasing.sql`): buying from suppliers

```
suppliers
  │
  ├── purchase_orders ── purchase_order_lines        (what you ordered)
  │        │
  ├── receipts (GRN) ── receipt_lines                (what actually arrived → stock in)
  │        │ many deliveries can be billed together
  ├── supplier_bills                                  (what the supplier charges → you owe)
  ├── supplier_payments                               (what you paid)
  ├── supplier_refunds                                (money the supplier gave back)
  └── supplier_returns ── supplier_return_lines       (goods sent back → stock out, debt down)
```

| Table | What it holds |
|---|---|
| `suppliers` | Name, phone, address |
| `purchase_orders` / `purchase_order_lines` | Orders: draft → sent → partly received → received or closed. Lines track ordered, received and rejected quantities. `is_quick` = a quick purchase made without ordering first |
| `receipts` / `receipt_lines` | Deliveries received (GRN): quantity in the unit received and in smallest units, rejected quantity and why, and the cost. This is what adds stock |
| `supplier_bills` | The supplier's invoice: amount, due date, input VAT, linked to one or more deliveries (`receipts.supplier_bill_id`) |
| `supplier_payments` | Payments to a supplier, and from which money account |
| `supplier_refunds` | Money a supplier paid back |
| `supplier_returns` / `supplier_return_lines` | Goods returned to a supplier (debit note) |

What you owe a supplier is not stored anywhere as one number. It is worked out from the books (account 2000), so it can never disagree with them.

---

## 7. Sales (`sales.sql`): selling to customers

| Table | What it holds |
|---|---|
| `sales` | One bill: number, subtotal, discount (offers + manual), VAT, total, payment method, cash received and change, the customer, the part on credit, points earned and used, the installment charge. `voided_at` = cancelled |
| `sale_lines` | Each item: which unit, quantity, quantity in smallest units, price, **cost at the moment of sale** (so profit stays right even when costs change later), its share of the discount, and the offer name |
| `sale_line_batches` | For expiry items: which batches each line took from, and how many have come back |
| `returns` / `return_lines` | Customer returns and exchanges: what came back, whether it goes back on the shelf, the refund and how it was paid, points taken back. An exchange links to the new bill (`exchange_sale_id`) |

---

## 8. Customers (`customers.sql`)

| Table | What it holds |
|---|---|
| `customers` | Name, phone, address, ID number, group (Walk-in / Regular / Wholesale), credit limit, a personal discount (% and cap, optionally only for some departments) |
| `customer_receipts` | Payments a customer makes on what they owe (cash, mobile, bank, cheque) |
| `customer_adjustments` | Corrections to a customer's balance: write off a bad debt, add an old due |
| `customer_reminders` | Every reminder sent on WhatsApp: when, how much was owed, which message |
| `kisti_plans` / `kisti_installments` | **Installment plans**: the bill, down payment, amount financed, charge %, months, guarantor, phone IMEI; and the schedule of monthly due dates and amounts |
| `point_expiries` | Loyalty points that expired, per customer |
| `point_revalues` | When the value of one point changed, and how many points that touched |

Like suppliers, **what a customer owes is worked out from the books** (account 1500, per customer), not stored.
Points are worked out from the bills (earned − used − expired).

---

## 9. Offers (`offers.sql`)

| Table | What it holds |
|---|---|
| `offers` | One offer: kind (% off, amount off, special price, buy X get Y, bill offer), value, dates, days of the week, hours, who gets it, limits per bill and in total, promo code settings, whether it combines with other offers |
| `offer_targets` | Which items it applies to: a variant, a product, a category or a department |
| `offer_audience` | Who may get it, when it is not everyone: chosen customers or groups |
| `offer_codes` | Personal promo codes: one per customer, with an expiry |
| `customer_groups` / `customer_group_members` | Groups like "VIP" and who is in them |
| `sale_offers` | **Which offers each bill really got**: amount and pieces. This is how limits ("only 5 pieces") and the offer report are counted |

The price itself is worked out by `priceCart` in [`backend/src/offers/engine.ts`](../backend/src/offers/engine.ts), the same code for the till preview and the saved bill.

---

## 10. Accounting (`accounting.sql`): the books

This is the heart of the money side. It is **double-entry bookkeeping**: every event moves money *from* one account *to* another, so the two sides always balance.

```
ledger_accounts (the list of accounts: Cash drawer, Bank, Stock, Sales, Rent…)
      │ 1 ─── *
journal_lines  (Debit Tk 500 Cash drawer / Credit Tk 500 Sales)
      │ * ─── 1
journal_entries (one per document: INV-2026-00123, 23 Dec, "Sale")
```

| Table | What it holds |
|---|---|
| `ledger_accounts` | The **account list** (Setup → Account list): code, name, type (asset, liability, equity, income, expense), whether it is a money account (cash / bank / mobile / card) and which till payment lands in it |
| `journal_entries` | One entry per document event: date, document type and number, and `reverses_id` when it cancels an earlier entry. **Permanent** |
| `journal_lines` | The debit and credit lines of an entry: account, amount, and optionally which customer or supplier (`party_type`, `party_id`) and department. **Permanent**, and a trigger refuses any entry whose debits and credits differ |
| `departments` | Profit groups (Grocery, Phones…). Usually **automatic**: each top category gets its own and follows its name (`auto_category_id`) |
| `drawer_sessions` | Each day of the cash drawer: opened by, counted at opening, expected and counted at closing, the notes counted, left for tomorrow, sent to the safe, why it was short or over |
| `transfers` | Money moved between your own accounts: drawer → safe, bank → bKash, with a fee if any |
| `expenses` | Rent, salary, tea…: category, amount, paid now or later, from which account, department |
| `recurring_expenses` | Expenses that repeat every month (rent on the 1st); the system creates them by itself |
| `other_income` | Money in that is not a sale: scrap, display rent, bank interest |
| `owner_entries` | The owner putting money in or taking it out (or taking goods home) |
| `loans` / `loan_moves` | Money borrowed, repayments of principal and interest |
| `vat_payments` | VAT paid to the government, per month |
| `opening_balances` | The starting balances entered once on day one |
| `reconciliations` / `recon_marks` | Matching a bank, bKash or card statement against the books: which entries were ticked off |
| `cheque_bounces` | Cheques that bounced, so the payment is reversed and the debt comes back |
| `period_log` | Every lock and unlock of past months ("books locked to 30 Nov") |
| `year_closes` | Closed financial years and their profit |

### The main accounts

| Code | Account | Type | Meaning |
|---|---|---|---|
| 1000 | Cash drawer | asset | cash at the counter |
| 1010 | Safe | asset | cash kept back |
| 1100 | Bank account | asset | |
| 1200 / 1210 | bKash / Nagad | asset | mobile wallets |
| 1300 | Card machine | asset | card money not yet in the bank |
| 1400 | Stock | asset | stock at cost |
| 1500 | Customer dues | asset | what customers owe you |
| 2000 | Supplier dues | liability | what you owe suppliers |
| 2100 | Goods received, not billed | liability | delivered but no supplier bill yet |
| 2300 | VAT payable | liability | VAT collected, not yet paid |
| 2400 | Loans to repay | liability | |
| 3000 / 3100 / 3200 | Owner capital / drawings / past profit | equity | |
| 4000 / 4100 / 4200 | Sales / returns / discounts | income | |
| 5000 | Cost of goods sold | expense | cost of what was sold |
| 5100 / 5900 | Stock losses / cash short or over | expense | |

### What one sale writes

A cash sale of a Tk 1,450 charger that cost Tk 1,150, with 5% VAT:

| Account | Debit | Credit |
|---|---|---|
| 1000 Cash drawer | 1,522.50 | |
| 4000 Sales | | 1,450.00 |
| 2300 VAT payable | | 72.50 |
| 5000 Cost of goods sold | 1,150.00 | |
| 1400 Stock | | 1,150.00 |

Plus one `stock_movements` row: −1 charger. Cancelling the bill writes the exact opposite entry; nothing is erased.

All postings are made by `postDoc` in [`backend/src/accounting/postings.ts`](../backend/src/accounting/postings.ts).
The **books check** (Reports → Profit & Loss) re-adds everything and confirms that stock, dues and cash all agree.

---

## 11. Rules the database enforces by itself

| Rule | How |
|---|---|
| Debits always equal credits | trigger `journal_balanced` on `journal_lines` |
| The books can't be edited or deleted | triggers `journal_entries_permanent`, `journal_lines_permanent` |
| Stock history can't be edited or deleted | trigger `stock_movements_permanent` |
| A new top category gets its own department, and a rename follows | triggers `category_department`, `category_department_follow` |
| No two bills share a number, SKU, barcode or promo code | `UNIQUE` constraints |
| A product can't point at a category that doesn't exist, etc. | foreign keys (`REFERENCES`) |
| Prices, quantities and percentages stay in range | `CHECK` constraints |
| Stock never goes below zero | `moveStock` locks the variant row and checks |
| Two tills can't both take the last offer piece | a transaction lock while an offer-using bill is saved |

---

## 12. Time, money and numbers

- **Time zone**: every connection is switched to the shop's zone (Setup → Shop details), so "today" in SQL
  (`current_date`) matches the screens. Timestamps are stored as `TIMESTAMPTZ` (an exact moment); plain dates as `DATE`.
- **Money**: `NUMERIC(12,2)`, calculated in whole cents in code.
- **Quantities**: whole numbers in the smallest unit (bottles, pieces, grams if sold by weight).
- **Numbers**: `BIGINT` ids generated by the database.

---

## 13. Backups and restore

- A full copy (`pg_dump`, custom format) is made **every day** while the app runs, into `backend/backups/`; the newest 30 are kept.
- Setup → Backups shows them, has "Back up now", and allows download on the shop PC only.
- Restore: stop the app, then `npm run db:restore -- <file>`. Today's data is saved first.
- The `.dump` file is for restoring, not for opening; it is not readable in Excel.

---

## 14. Known limits and what comes next

| Limit now | Planned |
|---|---|
| One shop only (`shop_settings` is one row; no company or branch) | company → branch → warehouse → till |
| One VAT % on the whole bill | per-item tax rules, prices that include tax |
| Schema files re-run on start, no version numbers | numbered migrations |
| One cash drawer | one drawer per counter (planned) |
| "Prepared by" is a typed name | users and logins (last) |

---

## 15. Quick lookup: which table answers which question

| Question | Look in |
|---|---|
| How many of this item do we have? | `variants.stock_quantity`; history in `stock_movements` |
| What did this item cost us? | `variants.cost_price` (average); per sale in `sale_lines.cost_price` |
| What's the barcode / price? | `variant_units` |
| What did we sell today? | `sales` + `sale_lines` where `voided_at IS NULL` |
| What does Rahim owe? | journal lines on account 1500 with `party_id` = Rahim |
| What do we owe a supplier? | journal lines on account 2000 with that supplier |
| Which offers were used? | `sale_offers` |
| When does this batch expire? | `batches` |
| What was in the drawer yesterday? | `drawer_sessions` |
| Who changed a price? | `price_changes` |
| Are the books right? | Reports → Profit & Loss → books check |
