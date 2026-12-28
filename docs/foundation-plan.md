# Foundation plan: company → branch → warehouse → till

Agreed 2026-12-25. Built in phases; each phase is tested and committed on its own.

## Decisions
- One database per company. All its branches, warehouses and tills live in it.
- Stock kept per warehouse; `variants.stock_quantity` stays the company total.
- Average cost, company-wide, to start. Tables ready for FIFO, per-item (IMEI) and per-warehouse cost later.
- Shared warehouse stock is company-owned (Way 1). An owner column exists from the start so branch-owned
  stock with debts between branches (Way 2) can be switched on later.
- Bill numbers per till (INV-M1-2026-00042): no clashes between counters, ready for offline tills.
- Customers, credit limits and points are company-wide. Returns and exchanges at any till or branch (a Setup rule);
  the refund comes from the till doing it and the stock goes into its warehouse.
- Transfers: request (priority, needed by) → in transit → received, with damaged-on-arrival.
- Every choice is a Setup setting. Foundation choices (costing, ownership, numbering) are locked: they need
  approval, take effect from a date, take a backup first and revalue stock if needed.
- Approvals by limits set in Setup (always for foundation changes and unlocking months). Until login exists the
  approver types a name and a manager PIN; roles replace the PIN later.
- A setup wizard asks new companies a few plain questions; a small shop never sees the extra screens.

## Phases
0. Numbered migrations (`database/migrations/`) and `settings_history`. ✅
1. Branches, warehouses, tills; move existing data to Main branch / Main store / Counter 1; foundation settings; ✅
   setup wizard; manager PIN.
2. Stock per warehouse, transfers with priority and tracking, approvals table and rules. ✅
3. Till per device, cash account and drawer per till, bill numbers per till. ✅
   (browser sends x-till-id, `core/till.ts`; migration 004; returns follow `returns_at`)
4. Branch tag on documents and journal lines, reports per branch and till, debts between branches (Way 2). ✅
   (journal_lines.branch_id, P&L branch filter, Reports → Branches & counters, account 1700 Between branches; migration 005)
5. Branch settings: receipt header, time zone, VAT per branch. ✅
6. Full branch clock: each branch's own day (branch_day for documents, request clock per counter). ✅
   (migration 006; empty = the shop's; time zone used on receipts, reports still use the shop's day)

Later, on this foundation: tax engine per country, languages, offline till with sync, login with users per branch and till.
