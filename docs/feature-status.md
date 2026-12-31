# SKU POS — feature status

What the system has, what it is missing, and how far each part is. Updated after every piece of work.

**Last updated:** 29 Dec 2026

**Status marks**
- ✅ **built** — working and tested
- 🟡 **partly built** — the basics work, something is still missing
- ❌ **missing** — not built yet
- ⏸ **on hold** — planned and agreed, paused by choice

**Labels on missing features**
- **Next** — worth building soon for a Bangladesh superstore
- **Later** — needed when going abroad or growing big
- **Maybe never** — big-chain features (Tesco scale)

The percentages are estimates: how much of what a strong retail ERP has in that area is already built.

## Overall

| Area | Done |
|---|---|
| 1. Selling (till) | 90% |
| 2. Returns and exchanges | 85% |
| 3. Customers, credit, installments, loyalty | 85% |
| 4. Offers and pricing | 55% |
| 5. Products (catalog) | 65% |
| 6. Stock (inventory) | 70% |
| 7. Buying (purchasing) | 75% |
| 8. Money and accounting | 85% |
| 9. Reports | 70% |
| 10. Branches, stores, counters | 90% |
| 11. Setup, rules, backups | 88% |
| 12. Hardware and payments | 50% |
| 13. Security, users, fraud control | 55% |
| 14. Working offline, speed, scale | 10% |
| 15. International (time, money, tax, language) | 25% |
| 16. Online selling and apps | 0% |
| **Whole system** | **about 63%** |

For a single-country superstore (areas 1–11 only), it is **about 75%** done.

---

## 1. Selling (till) — 90%

| Feature | Status | Note |
|---|---|---|
| Sell page with search, barcode scan, product tiles, categories | ✅ | |
| Sell in packs (bottle, carton) | ✅ | |
| Cash, mobile and card payment, change worked out | ✅ | |
| Keyboard keys (F8 hold, F9 charge) | ✅ | |
| Hold bill, recall at any counter, hold slip with barcode | ✅ | |
| Receipt printing with branch header | ✅ | Test on the real printer |
| Full-screen till | ✅ | |
| Promo code and extra discount | ✅ | |
| Sell on credit or installments | ✅ | |
| Blocks expired stock | ✅ | Block or warn, set in Rules |
| Bill numbers per counter | ✅ | |
| Split payment (up to 4 parts, change only from cash) | ✅ | |
| Payment methods you manage (bKash, Nagad, each card machine, bank transfer) with reference no. | ✅ | Setup → Payment methods |
| Money accounts: delete if never used, else archive (blocked while it holds money or a method pays into it), restore; "+ New account" inside a payment method | ✅ | Money → Bank & wallets, Setup → Payment methods |
| Manager approval at the till (Off / Light / Full / Custom) | ✅ | Big discount, remove item, clear bill, cancel sale, delete hold, credit over limit, expired goods |
| Unpaid bill control: long-waiting held bills flagged, drawer closing warns or blocks, every cancelled bill recorded with a reason, dashboard tile | ✅ | Setup → Features, on in Warn mode |
| Restricted items: age check (cigarettes), prescription (medicines), buyer recorded (chemicals), limit per bill or per customer per day, selling hours, cashier note; set on a category or a product; refusals and checks kept in Approvals; presets Superstore / Pharmacy / Hardware | ✅ | Setup → Features, off by default |
| Customer display: second screen facing the customer (live items, savings, total, big payment QR (set on each payment method, also shown small on the till), thank-you with change; waiting screen with welcome line and today's offers); opens from the till or Setup | ✅ | Setup → Features, off by default; tablet display comes with the kiosk stage |
| Bill panel with no scrollbar: rows shrink as the bill grows, the oldest fold into one row, View all (F6) shows the whole bill; newest on top; discount and promo behind a link | ✅ | |
| Take a customer's Credit or installment payment at the till (cash into the drawer, split, receipt) | ✅ | Setup → Features → Customer payments |
| Weighing scale: sold by kg/m/litre, scale sticker barcodes (weight or price), hand-written weight with manager rule, live scale (Web Serial), Weigh & label printing, Weighing report | ✅ | Setup → Features, off by default; first version |
| Age check flag (cigarettes) | ❌ | Next, small; switch ready in Setup → Features |
| Shift handover (cashier changes mid-day) | ❌ | Next |
| Scan as you shop: shop scanners or customers' own phones (web page from the entrance poster, camera or typed code, English/Bangla/Arabic), basket opened at the till by its barcode, number or phone; spot or full check decided by trust level (New, Normal, Trusted, Watch); mismatches recorded in Approvals; category marks counter only / security tag / high theft; Scan & go report | ✅ | Setup → Features, off by default; needs Approved devices |
| Self-checkout kiosk (customer scans and pays at a kiosk; an attendant answers calls for age checks, removals, unknown items and payments) | ⏸ | On hold by your choice (2026-12-29); full plan agreed in chat: kiosk counter and device, Attendant page, payment connectors (attendant confirm first), optional bag scale, Kiosks report |
| Exit check at the door (guard scans the receipt QR: Paid, Not paid, Already used, Old; bag check recorded) and one Unpaid & abandoned report (held bills never finished, cleared bills, removed items, abandoned baskets, unsold stickers, failed exit checks) | ⏸ | On hold by your choice (2026-12-29); stage 8, explained in chat |

## 2. Returns and exchanges — 85%

| Feature | Status | Note |
|---|---|---|
| Find an old bill and return items | ✅ | |
| Exchange (return plus new sale) | ✅ | |
| Restock or don't restock | ✅ | |
| Refund in cash, mobile or to credit | ✅ | |
| Points taken back on a return | ✅ | |
| Return window and where returns are allowed (set in Rules) | ✅ | |
| Manager PIN or record for refunds (over an amount you set) | ✅ | |
| Return without a receipt | ❌ | Later; would use the same PIN |

## 3. Customers, credit, installments, loyalty — 85%

| Feature | Status | Note |
|---|---|---|
| Customer list, phone search, quick add at the till | ✅ | |
| Credit limit, overdue days | ✅ | |
| Customer payments by method (cash, bKash, card, split), at the till or back office | ✅ | More than owed: advance, ask or change |
| One bKash / card reference used only once | ✅ | On by default |
| Payments to check (bKash/Nagad ticked against the merchant app; not received → Credit or counter shortage) | ✅ | Off by default |
| Cancel a customer payment with manager approval | ✅ | |
| Installments with plans, down payment, NID, guarantor | ✅ | |
| WhatsApp due reminders (Bangla or English) | ✅ | |
| Loyalty points: earn, spend, expire, per department | ✅ | |
| Customer report | ✅ | |
| Member prices (cheaper price only for members) | ❌ | Later |
| Personal one-use coupons | ❌ | Later |
| SMS sending built in | ❌ | Later, WhatsApp text is ready to send by hand |

## 4. Offers and pricing — 55%

| Feature | Status | Note |
|---|---|---|
| Offers and promo codes | ✅ | |
| Selling price change with history | ✅ | |
| Minimum profit warning when costs go up | ✅ | |
| Price per branch | ❌ | Later |
| Price per currency | ❌ | Later, multi-country |
| Happy hour (time-based offers) | 🟡 | Depends on how offers are set up |
| Price labels and barcode label printing: price stickers, shelf labels (price per kg / L, offer price with old price, MRP), hang tags, carton labels; label roll or A4 sheets with "start at label"; in-store EAN-13 barcodes for items without one; Labels to print list (price changed, offer started or ended, new item, delivery); print record | ✅ | Setup → Features → Labels, on by default; Stock → Labels to print |

## 5. Products (catalog) — 65%

| Feature | Status | Note |
|---|---|---|
| Products with variants, attributes, SKU, barcodes | ✅ | |
| Departments and categories (product structure) | ✅ | |
| Pack sizes (piece, carton) | ✅ | |
| Batch and expiry tracking per product | ✅ | |
| Reorder level | ✅ | |
| One shared product list for all branches | ✅ | |
| Size and colour grid (enter a whole shoe size run at once) | ❌ | Next, planned |
| IMEI and serial numbers for phones | ❌ | Next, planned |
| Products from a spreadsheet (bulk import) | ✅ | See Product import and export |
| Product photos | ❌ | Later |
| "Sold at" branches (hide products a branch doesn't sell) | ❌ | Later |
| Repacking (a 50 kg rice sack becomes 1 kg packs) | ❌ | Next |

## 6. Stock (inventory) — 75%

| Feature | Status | Note |
|---|---|---|
| Stock per store or warehouse | ✅ | |
| Stock count and adjustments with reasons | ✅ | |
| Transfers between stores (requested → sent → received, with damage) | ✅ | |
| Expiry list | ✅ | |
| Stock history (every movement) | ✅ | |
| Stock value (average cost) | ✅ | |
| Low stock shown | ✅ | Dashboard and products |
| Automatic re-order suggestions (make the purchase order for me) | ✅ | Buying → What to buy: from sales speed (sold-out days left out, recent days weigh more), delivery and order days, safety stock, packs, short-life limit; min / max for slow and new items; skips; "expect more sales" boost per category; each store separately; Dashboard card; Reports → Suggested vs ordered |
| New prices wait for drawer closing | ✅ | A new price waits while any drawer is open and starts when the last one closes; an item with no stock in any store starts it with the next delivery; lower prices at once (rule); Start now with manager PIN; Stock → Prices waiting, Dashboard card, note on the closing screen, "next" badge on Products. Bills keep the price charged |
| Stock reserved for delivery or online orders | ❌ | Later |
| Bin or shelf locations | ❌ | Later |

## 7. Buying (purchasing) — 80%

| Feature | Status | Note |
|---|---|---|
| Purchase orders | ✅ | |
| Receive deliveries (delivery note), part deliveries, over-delivery rule | ✅ | |
| Quick purchase (local market) | ✅ | |
| Supplier bills and payments | ✅ | |
| Returns to suppliers | ✅ | |
| Who buys: central or each branch | ✅ | |
| Supplier ordering terms (delivery days, order days, smallest order) | ✅ | In What to buy |
| Price check on cost change at receiving | ✅ | Asks on rises over a % (default 2%) and always below the minimum profit; optional on falls; suggestion keeps the old profit, rounded, never above MRP; PO editor notes dearer lines; Buying → Cost changes records every changed cost and what was done |
| Delivery split between warehouse and branches | ✅ | Receiving shows Where does it go? (by need, fixed share, or keep all; the receiving store's own need counts); shares leave as transfers marked sent, linked to the delivery, first expiry first; branch confirms (or not, by rule); on the way counts as coming in What to buy; undo returns unconfirmed shares. Later: planned split on the PO (buyer's push) |
| Stock by location on Products | ✅ | Click the stock number (pin icon) on a row, or Stock by location in product details: Shop or Warehouse type, stock in every location and warehouse (zeros too), Low / Out of stock, value at cost, batch expiry, what is on the way; Move stock opens a transfer prefilled. Till sells and shows its own store only, with "+N in Warehouse" |
| Product import and export (spreadsheet) | ✅ | Stock → Products → Import / Export. Free template made from your own categories, units, stores and suppliers (dropdowns, notes, examples, How to fill sheet). The server checks every row first: New / Update / Needs a decision / Mistake / Skipped; same barcode refused, same SKU = update, same item already there = skip or update, "same name, different SKU" asks, same row twice refused; missing categories, options and suppliers can be created with one tick. Opening stock per store as an Opening stock adjustment (owner capital). Loading bars while uploading, checking, saving and downloading. Export uses the same columns plus stock per store, value, margin, status and next price, and can be imported again. Import history with rows not imported. Setup → Features → Product import. Later: undo an import (stock history is permanent, so reverse with Stock count and Stop selling), more than one pack per row, product photos |
| Offline till (steps 1–5) | ✅ | When the server can't be reached the Sell page keeps selling (cash, or one card / mobile payment with its reference) at the prices it last loaded. Each bill gets an offline number from a block the server hands out in advance (e.g. M1BP-F-00001), is kept twice on the counter and sent by itself when the server answers; the same bill is never counted twice (also online: bill id). The server saves it as charged; short stock goes to a shortfall list, price / VAT / late-drawer differences become notes, broken bills are kept as problems. Waiting bills window with Send now and Save to file. F5 is stopped while offline. Setup → Features → Offline till. Sales → Offline bills: To check (bills not saved, with Try again / Close with a note; saved bills with notes, Checked), Missing numbers (numbers before the last one received, Mark lost with a reason; the money is in the drawer count), Sold without stock (Sorted after a count), Offline activity (when each counter went quiet, for how long, whether others were online, bills made). Load bills from a file, Enter paper bill (own numbers …PB-P-00001, paper number in the notes, VAT from the counter's rate). Dashboard card when there is something to check. Step 4: offline barcode scan from the counter's copy, label-scale EAN stickers read on the counter (numbered W stickers still need the server), discounts up to the till's no-PIN limit, Phone for points (matched to the customer when the bill arrives), one till tab per browser, drawer close refused while bills wait on that counter, bill ids made without https. Skipped: manager PIN after 10 min offline (a PIN can't be checked on the counter without giving it away; the review page, missing numbers and activity cover it). Step 5: Setup → Features → Offline till limits (offline for at most 4 / 8 / 24 / 48 h, bills waiting 100 / 300 / 500), Download counter shortcut (a .bat that opens Sell in its own Chrome window trusting the server's address, so the page is kept by a service worker and F5 or a power cut while offline opens the till again), staff guide with a 10-minute practice drill (/docs/offline-till.html). Later: https with login (then no shortcut needed), stock copy after an offline reload shows the last server numbers (the server still lists shortfalls) |
| Supplier price lists and comparison | ❌ | Later |
| Auto-send orders to suppliers (email / WhatsApp / SMS) | ❌ | FUTURE: add after messaging is built. The automation engine already has the place for it: today a rule's action is only "Tell me" or "Make draft orders"; add a "send" action that sends the draft and marks it sent |
| Approval for large purchase orders | 🟡 | The approvals table exists; the screens are not all wired |

## 8. Money and accounting — 85%

| Feature | Status | Note |
|---|---|---|
| Double-entry books, done automatically | ✅ | |
| Cash drawer per counter: open, count, close, shortage | ✅ | |
| Safe, bank and wallets, moving money between them | ✅ | |
| Expenses, bills to pay, every-month expenses | ✅ | |
| Other income, owner in and out, loans | ✅ | |
| Starting balances | ✅ | |
| Lock past months, year close (with manager PIN) | ✅ | |
| VAT report | ✅ | |
| Between branches (who owes whom, settle) | ✅ | |
| For your accountant (export) | ✅ | |
| Bank statement matching | 🟡 | Reconcile exists; no file import |
| Budgets | ❌ | Later |
| Fixed assets and depreciation (fridges, AC) | ❌ | Later |
| Staff salary sheet (payroll) | 🟡 | Salary is paid as an expense; no payroll sheet |

## 9. Reports — 70%

| Feature | Status | Note |
|---|---|---|
| Dashboard | ✅ | |
| Profit and Loss, per branch | ✅ | |
| Profit by department | ✅ | |
| Balance sheet, cash flow | ✅ | |
| Branches and counters report | ✅ | |
| Held bills report | ✅ | |
| Best and worst sellers, slow-moving stock | ❌ | Next |
| Cashier performance | ❌ | Next, needs login |
| Hourly sales (busy hours) | ❌ | Later |
| Export any report to Excel | 🟡 | The accountant export only |

## 10. Branches, stores, counters — 90%

| Feature | Status | Note |
|---|---|---|
| Many branches, stores and central warehouses | ✅ | |
| Many counters, each PC picks its counter | ✅ | |
| Cash, bill numbers and books per counter and branch | ✅ | |
| Branch receipt name, footer, VAT number, VAT % | ✅ | |
| Branch owns its stock, or the company does | ✅ | |
| Full branch time zone (each branch's own day) | ✅ | |

## 11. Setup, rules, backups — 85%

| Feature | Status | Note |
|---|---|---|
| Setup wizard on first run | ✅ | |
| Rules page (every rule changeable) | ✅ | |
| Settings change history | ✅ | |
| Manager PIN | ✅ | |
| Daily automatic backup, second copy folder, restore | ✅ | |
| Database updates (migrations) with a backup first | ✅ | |
| Automations (rules that run by themselves: when, what to look at, what to do; Try it, Run now, record; stops after 3 failures) | ✅ | Setup → Automations. First job: re-order. Other parts can plug in jobs later |
| Cloud backup built in | ❌ | Later; a Google Drive or OneDrive folder works today |

## 12. Hardware and payments — 50%

| Feature | Status | Note |
|---|---|---|
| Receipt printer, barcode scanner | ✅ | Test at the shop |
| Cash drawer kick (drawer opens when printing) | ❌ | Next |
| Weighing scale | ✅ | Live scale via Web Serial (Chrome/Edge), sticker labels EAN-13 / Code128 |
| Label printer | ✅ | Any label printer or office printer through the print window; offset per computer. Direct printer language (ZPL/TSPL) later |
| Card machine connected (the amount is sent to the machine) | ❌ | Later |
| bKash or Nagad connected (automatic check) | ❌ | Later |

## 13. Security, users, fraud control — 55%

| Feature | Status | Note |
|---|---|---|
| Manager PIN for risky actions | ✅ | Books and restore only |
| "Prepared by" name on documents | ✅ | |
| Backups and restore only from the shop PC | ✅ | |
| Login and users | ❌ | Planned **last**, as agreed |
| Roles (cashier, manager, accountant) and permissions per branch | ❌ | With login |
| Full audit log (who changed what) | ❌ | With login |
| Manager approval at the till, with report | ✅ | One shared PIN until login |
| Approved devices: only computers and scanners the shop approves open the system (6-digit code, revoke, reset command) | ✅ | Setup → Features → Approved devices, Setup → Devices |

## 14. Working offline, speed, scale — 10%

| Feature | Status | Note |
|---|---|---|
| Runs on the shop PC network | ✅ | |
| Till keeps selling when the network or server is down, then syncs | ❌ | Next, big work |
| Branches in different cities syncing to one head office online | ❌ | Later |

## 15. International — 25%

| Feature | Status | Note |
|---|---|---|
| Branch time zone on receipts | ✅ | |
| Foundations ready (branches, per-branch settings) | ✅ | |
| Time engine (each branch's own day) | ✅ | Reports, books, drawer, expiry, holds, bill year |
| Many currencies and exchange rates | ❌ | Later |
| Tax engine (GST, UK VAT, per product tax) | ❌ | Planned |
| Languages (Bangla, English, others) | ❌ | Later |

## 16. Online selling and apps — 0%

| Feature | Status | Note |
|---|---|---|
| Online shop or website orders | ❌ | Later |
| Home delivery orders | ❌ | Later |
| Owner's mobile app | ❌ | Later |
| Customer app or loyalty card on the phone | ❌ | Maybe never |

---

## Suggested next 10, in order
1. ~~Supervisor PIN at the till~~ ✅
2. ~~Split payment~~ ✅
2b. ~~Setup → Features and customer payments by method~~ ✅ (stages 0 and 1)
2c. ~~Unpaid bills at drawer closing~~ ✅ (stage 2)
2d. ~~Age check, customer display, weighing scale, scan as you shop~~ ✅ (stages 3–6); kiosk (stage 7) and exit check + Unpaid & abandoned report (stage 8) on hold
3. Size and colour grid
4. IMEI and serial numbers
5. ~~Weighing scale and scale barcodes~~ ✅
6. ~~Barcode and price label printing~~ ✅
7. ~~Automatic re-order suggestions~~ ✅ (with the automation engine; auto-send waits for email / WhatsApp / SMS)
8. Best sellers and slow stock report
9. Bulk product import from a spreadsheet
10. Offline till

After those: login and users, as agreed.
