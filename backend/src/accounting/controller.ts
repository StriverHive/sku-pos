import { fmtMoney } from '../core/util.js';
// Accounting controller: money accounts, today's cash, expenses, customers and credit, owner's money,
// opening balances and reports. Every write goes through the engine (postings.ts → engine.ts).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx, shopToday } from '../core/db.js';
import { nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, id, money } from '../core/util.js';
import { accountId, balance, customerBalance, moneyAccount } from './engine.js';
import { currentTill, mustTill } from '../core/till.js';
import { branchUnpaid, holdsAtDayEnd, tillHolds } from '../sales/holds.js';
import { unpaidRules } from '../settings/features.js';
import { pinIfSet } from '../settings/foundation.js';
import { postDoc, voidDoc } from './postings.js';
import { registerReconcile } from './reconcile.js';
import { registerClose } from './close.js';
import { startIfAllClosed } from '../catalog/prices.js';
import { registerVat } from './vat.js';
import { registerCustomerAdjustments } from './customer-adjust.js';
import { registerLoansAndIncome } from './loans.js';
import { registerDepartments } from './departments.js';
import { balanceSheet, balanceSheetDetails, balanceSheetRows } from './balance-sheet.js';
import { cashFlow, cashFlowDetails } from './cash-flow.js';
import { accountHistory, ledgerCsv, ledgerParties, trialBalance } from './accountant.js';
import { aging } from './aging.js';
import { pointBalance } from '../customers/points.js';

const tk = (paisa: number) => fmtMoney(paisa / 100);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');
const positive = money.refine((n) => n > 0, 'Amount must be more than 0');
const text = (max: number) => z.string().trim().max(max).default('');
const today = async (c: Db) => (await c.query('SELECT current_date::text AS d')).rows[0].d as string;

const BAL = `COALESCE((SELECT sum(l.debit - l.credit) FROM journal_lines l WHERE l.account_id = a.id), 0)`;

// Customer balance and, paying oldest bills first, the date of the oldest bill still unpaid.
export async function customerDues(c: Db, ids?: number[]) {
  const rows = (await c.query(`
    SELECT cu.*, COALESCE((SELECT sum(l.debit - l.credit) FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
      WHERE a.code = '1500' AND l.party_type = 'customer' AND l.party_id = cu.id), 0) AS owes
    FROM customers cu WHERE ($1::bigint[] IS NULL OR cu.id = ANY($1)) ORDER BY cu.name`, [ids ?? null])).rows;
  // Kisti bills have their own due dates (customers/kisti.ts), so they never make the customer 'overdue' here.
  const sales = (await c.query(`SELECT customer_id, on_credit + kisti_charge AS on_credit, created_at, EXISTS (SELECT 1 FROM kisti_plans k WHERE k.sale_id = sales.id) AS kisti
    FROM sales WHERE on_credit > 0 AND voided_at IS NULL
    AND ($1::bigint[] IS NULL OR customer_id = ANY($1)) ORDER BY created_at DESC`, [ids ?? null])).rows;
  const days = (await c.query('SELECT credit_days FROM shop_settings')).rows[0].credit_days;
  return rows.map((cu) => {
    let left = cents(cu.owes);
    let oldest: string | null = null;
    for (const s of sales) if (s.customer_id === cu.id && left > 0) { left -= cents(s.on_credit); if (!s.kisti) oldest = s.created_at; }
    const age = oldest ? Math.floor((Date.now() - new Date(oldest).getTime()) / 86400000) : 0;
    return { ...cu, oldest_unpaid: cents(cu.owes) > 0 ? oldest : null, overdue: cents(cu.owes) > 0 && age > days, over_limit: cu.owes > cu.credit_limit && cu.owes > 0 };
  });
}

// Recurring expenses (rent, salary) appear as unpaid on their day each month.
async function makeRecurring() {
  await tx(async (c) => {
    const due = (await c.query(`SELECT * FROM recurring_expenses WHERE is_active
      AND (last_month IS NULL OR last_month < date_trunc('month', current_date)::date)
      AND extract(day FROM current_date) >= day_of_month FOR UPDATE SKIP LOCKED`)).rows;
    for (const r of due) {
      const no = await nextNo(c, 'EXP');
      const e = (await c.query(`INSERT INTO expenses (exp_no, expense_date, category_id, amount, paid_on_create, payee, note, recurring_id, prepared_by)
        VALUES ($1, current_date, $2, $3, false, $4, 'Monthly', $5, 'Auto') RETURNING id`, [no, r.category_id, r.amount, r.payee, r.id])).rows[0];
      await postDoc(c, 'expense', e.id, { guard: false });
      await c.query(`UPDATE recurring_expenses SET last_month = date_trunc('month', current_date)::date WHERE id = $1`, [r.id]);
    }
  });
}

async function drawerState(c: Db) {
  const t = await mustTill(c);
  const s = (await c.query('SELECT * FROM drawer_sessions WHERE till_id = $1 ORDER BY id DESC LIMIT 1', [t.id])).rows[0] ?? null;
  const drawer = t.cash_account_id;
  const expected = await balance(c, { accountId: drawer });
  const open = s && !s.closed_at ? s : null;
  // What moved the drawer since it was opened, by kind of document.
  const flows = open ? (await c.query(`SELECT e.doc_type, sum(l.debit - l.credit) AS amount, count(*)::int AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
    WHERE l.account_id = $1 AND e.id > (SELECT max(id) FROM journal_entries WHERE doc_type = 'drawer_open' AND doc_id = $2) GROUP BY e.doc_type ORDER BY 2 DESC`,
    [drawer, open.id])).rows : [];
  const settings = (await c.query('SELECT drawer_required, cash_short_flag, drawer_float, cash_notes, currency_symbol FROM shop_settings')).rows[0];
  const unpaid = open && (await unpaidRules(c)) ? await tillHolds(c, t.id) : [];
  return { unpaid, unpaid_rule: (await unpaidRules(c))?.on_close ?? null, till: { id: t.id, name: t.name, code: `${t.branch_code}${t.code}`, cash_code: t.cash_code }, open, last: s, expected: expected / 100, flows, stale: open ? shopToday(new Date(open.opened_at)) !== shopToday() : false, ...settings };
}

export function registerAccounting(app: Express) {
  registerReconcile(app);
  registerClose(app);
  registerVat(app);
  registerCustomerAdjustments(app);
  registerLoansAndIncome(app);
  registerDepartments(app);
  // ---------- money accounts ----------
  app.get('/api/accounts', async (req, res) => {
    const kind = req.query.kind; // money | category (expense) | income | all
    res.json((await pool.query(`SELECT a.*, ${BAL} AS balance,
        (SELECT string_agg(p.name, ', ' ORDER BY p.position) FROM payment_methods p WHERE p.account_id = a.id AND p.is_active) AS methods,
        NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.account_id = a.id) AS unused
      FROM ledger_accounts a
      WHERE ($1::text IS NULL OR ($1 = 'money' AND a.money_type IS NOT NULL) OR ($1 = 'category' AND a.is_category AND a.type <> 'income') OR ($1 = 'income' AND a.is_category AND a.type = 'income')) ORDER BY a.code`,
      [kind === 'money' || kind === 'category' || kind === 'income' ? kind : null])).rows);
  });

  app.post('/api/accounts', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(60), kind: z.enum(['cash', 'bank', 'mobile', 'card', 'expense', 'income']) }).parse(req.body);
    const out = await tx(async (c) => {
      const range = { cash: ['1000', '1099'], bank: ['1100', '1199'], mobile: ['1200', '1299'], card: ['1300', '1399'], expense: ['6000', '6989'], income: ['4500', '4880'] }[b.kind];
      const last = (await c.query('SELECT max(code::int) AS m FROM ledger_accounts WHERE code BETWEEN $1 AND $2', range)).rows[0].m;
      const code = String((last ?? Number(range[0]) - 10) + 10);
      if (code > range[1]) fail(409, 'No more room for accounts of that kind');
      if ((await c.query('SELECT 1 FROM ledger_accounts WHERE lower(name) = lower($1)', [b.name])).rowCount) fail(409, `"${b.name}" already exists`);
      return (await c.query(`INSERT INTO ledger_accounts (code, name, type, money_type, is_category) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [code, b.name, b.kind === 'expense' || b.kind === 'income' ? b.kind : 'asset', b.kind === 'expense' || b.kind === 'income' ? null : b.kind, b.kind === 'expense' || b.kind === 'income'])).rows[0];
    });
    res.status(201).json(out);
  });

  app.post('/api/accounts/:id', async (req, res) => {
    const aid = id.parse(req.params.id);
    const b = z.object({ name: z.string().trim().min(1).max(60).optional(), is_active: z.boolean().optional() }).parse(req.body);
    const a = (await pool.query('SELECT * FROM ledger_accounts WHERE id = $1', [aid])).rows[0] ?? fail(404, 'Account not found');
    if (b.is_active === false && a.pay_method) fail(409, `${a.name} takes ${a.pay_method} payments at the till and cannot be switched off`);
    if (b.is_active === false && (await pool.query('SELECT 1 FROM payment_methods WHERE account_id = $1 AND is_active', [a.id])).rowCount)
      fail(409, `${a.name} takes payments at the till. Switch its payment method off first (Setup → Payment methods)`);
    if (b.is_active === false && (await pool.query('SELECT 1 FROM tills WHERE cash_account_id = $1', [a.id])).rowCount) fail(409, 'A counter uses this cash drawer, so it stays in use');
    if (b.is_active === false) {
      const bal = Number((await pool.query(`SELECT ${BAL} AS b FROM ledger_accounts a WHERE id = $1`, [aid])).rows[0].b);
      if (Math.abs(bal) >= 0.005) fail(409, `${a.name} still holds Tk ${bal.toLocaleString('en-US')}. Move the money out first, then archive it`);
    }
    res.json((await pool.query('UPDATE ledger_accounts SET name = COALESCE($2, name), is_active = COALESCE($3, is_active) WHERE id = $1 RETURNING *',
      [aid, b.name ?? null, b.is_active ?? null])).rows[0]);
  });

  // Delete only an account that was never used; anything with history is archived instead.
  app.post('/api/accounts/:id/delete', async (req, res) => {
    const aid = id.parse(req.params.id);
    await tx(async (c) => {
      const a = (await c.query('SELECT * FROM ledger_accounts WHERE id = $1 FOR UPDATE', [aid])).rows[0] ?? fail(404, 'Already deleted');
      const used = 'has money history, so it can only be archived';
      if (a.pay_method || a.code === '1000') fail(409, `${a.name} is a built-in account and stays`);
      if ((await c.query('SELECT 1 FROM journal_lines WHERE account_id = $1 LIMIT 1', [aid])).rowCount) fail(409, `${a.name} ${used}`);
      if ((await c.query('SELECT 1 FROM payment_methods WHERE account_id = $1', [aid])).rowCount) fail(409, `A payment method pays into ${a.name}. Point it at another account first`);
      if ((await c.query('SELECT 1 FROM tills WHERE cash_account_id = $1', [aid])).rowCount) fail(409, 'A counter uses this cash drawer, so it stays');
      try { await c.query('DELETE FROM ledger_accounts WHERE id = $1', [aid]); }
      catch (e) { if ((e as { code?: string }).code === '23503') fail(409, `${a.name} ${used}`); throw e; }
    });
    res.status(204).end();
  });

  app.get('/api/accounts/:id/statement', async (req, res) => {
    const aid = id.parse(req.params.id);
    const q = z.object({ from: date.optional(), to: date.optional() }).parse(req.query);
    const a = (await pool.query(`SELECT a.*, ${BAL} AS balance FROM ledger_accounts a WHERE id = $1`, [aid])).rows[0] ?? fail(404, 'Account not found');
    const from = q.from ?? '1900-01-01', to = q.to ?? '2999-12-31';
    const opening = (await pool.query(`SELECT COALESCE(sum(l.debit - l.credit), 0) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE l.account_id = $1 AND e.entry_date < $2`, [aid, from])).rows[0].b;
    const lines = (await pool.query(`SELECT e.id AS entry_id, e.entry_date, e.doc_type, e.doc_no, e.memo, e.reverses_id IS NOT NULL AS reversal, l.debit, l.credit
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = $1 AND e.entry_date BETWEEN $2 AND $3
      ORDER BY e.entry_date, e.id LIMIT 2000`, [aid, from, to])).rows;
    let run = cents(opening);
    res.json({ account: a, opening, lines: lines.map((l) => { run += cents(l.debit) - cents(l.credit); return { ...l, balance: run / 100 }; }) });
  });

  // ---------- transfers ----------
  app.get('/api/transfers', async (_req, res) => {
    res.json((await pool.query(`SELECT t.*, f.name AS from_name, d.name AS to_name FROM transfers t JOIN ledger_accounts f ON f.id = t.from_id
      JOIN ledger_accounts d ON d.id = t.to_id ORDER BY t.id DESC LIMIT 200`)).rows);
  });

  app.post('/api/transfers', async (req, res) => {
    const b = z.object({ from_id: id, to_id: id, amount: positive, fee: money.default(0), note: text(200) }).parse(req.body);
    if (b.from_id === b.to_id) fail(400, 'Choose two different accounts');
    if (b.fee >= b.amount) fail(400, 'The fee must be less than the amount');
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const from = await moneyAccount(c, b.from_id);
      await moneyAccount(c, b.to_id);
      if (from.money_type !== 'bank' && (await balance(c, { accountId: from.id })) < cents(b.amount))
        fail(400, `${from.name} holds only ${tk(await balance(c, { accountId: from.id }))}`);
      const no = await nextNo(c, 'TRF');
      const t = (await c.query(`INSERT INTO transfers (trf_no, from_id, to_id, amount, fee, note, prepared_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [no, b.from_id, b.to_id, b.amount, b.fee, b.note, by])).rows[0];
      await postDoc(c, 'transfer', t.id, { by });
      return t;
    });
    res.status(201).json(out);
  });

  app.post('/api/transfers/:id/void', async (req, res) => {
    const tid = id.parse(req.params.id);
    await tx(async (c) => {
      (await c.query('UPDATE transfers SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id', [tid])).rows[0] ?? fail(409, 'Transfer not found or already cancelled');
      await voidDoc(c, 'transfer', tid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });

  // ---------- expenses ----------
  app.get('/api/expenses', async (req, res) => {
    await makeRecurring();
    const q = z.object({ from: date.optional(), to: date.optional() }).parse(req.query);
    res.json((await pool.query(`SELECT e.*, a.name AS category, p.name AS paid_from, dp.name AS department, br.name AS branch FROM expenses e JOIN ledger_accounts a ON a.id = e.category_id
      LEFT JOIN departments dp ON dp.id = e.dept_id LEFT JOIN branches br ON br.id = e.branch_id
      LEFT JOIN ledger_accounts p ON p.id = e.paid_account_id
      WHERE ($1::date IS NULL OR e.expense_date >= $1) AND ($2::date IS NULL OR e.expense_date <= $2) ORDER BY e.expense_date DESC, e.id DESC LIMIT 500`,
      [q.from ?? null, q.to ?? null])).rows);
  });

  app.post('/api/expenses', async (req, res) => {
    const b = z.object({
      expense_date: date.optional(), category_id: id, amount: positive, advance: money.default(0),
      paid_from_id: id.nullish(), payee: text(100), note: text(200), receipt_ref: text(50), dept_id: id.nullish(), branch_id: id.nullable().optional(),
    }).parse(req.body);
    if (b.advance > b.amount) fail(400, 'The advance cannot be more than the expense');
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const cat = (await c.query('SELECT * FROM ledger_accounts WHERE id = $1', [b.category_id])).rows[0];
      if (!cat?.is_category || !cat.is_active) fail(400, 'Choose an expense category');
      const d = b.expense_date ?? await today(c);
      if (d > await today(c)) fail(400, 'The date cannot be in the future');
      if (cat.code === '1600' && b.advance) fail(400, 'A staff advance cannot deduct another advance');
      if (b.advance) {
        const held = await balance(c, { accountId: await accountId(c, '1600') });
        if (cents(b.advance) > held) fail(400, `Staff advances given are only ${tk(held)}`);
      }
      if (b.paid_from_id) {
        const from = await moneyAccount(c, b.paid_from_id);
        const net = cents(b.amount) - cents(b.advance);
        if (from.money_type !== 'bank' && (await balance(c, { accountId: from.id })) < net) fail(400, `${from.name} holds only ${tk(await balance(c, { accountId: from.id }))}`);
      }
      const no = await nextNo(c, 'EXP');
      const e = (await c.query(`INSERT INTO expenses (exp_no, expense_date, category_id, amount, advance, paid_on_create, paid_account_id, paid_at, payee, note, receipt_ref, prepared_by, dept_id, branch_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $6 THEN now() END, $8, $9, $10, $11, $12, $13) RETURNING *`,
        [no, d, b.category_id, b.amount, b.advance, !!b.paid_from_id, b.paid_from_id ?? null, b.payee, b.note, b.receipt_ref, by, b.dept_id ?? null,
          b.branch_id !== undefined ? b.branch_id : (await currentTill(c))?.branch_id ?? null])).rows[0];
      await postDoc(c, 'expense', e.id, { by });
      return e;
    });
    res.status(201).json(out);
  });

  app.post('/api/expenses/:id/pay', async (req, res) => {
    const eid = id.parse(req.params.id);
    const b = z.object({ account_id: id }).parse(req.body);
    const by = preparedBy(req);
    await tx(async (c) => {
      const from = await moneyAccount(c, b.account_id);
      const e = (await c.query('SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [eid])).rows[0] ?? fail(404, 'Expense not found');
      if (e.voided_at) fail(409, 'That expense was cancelled');
      if (e.paid_account_id) fail(409, 'Already paid');
      const net = cents(e.amount) - cents(e.advance);
      if (from.money_type !== 'bank' && (await balance(c, { accountId: from.id })) < net) fail(400, `${from.name} holds only ${tk(await balance(c, { accountId: from.id }))}`);
      await c.query('UPDATE expenses SET paid_account_id = $2, paid_at = now() WHERE id = $1', [eid, b.account_id]);
      await postDoc(c, 'expense_pay', eid, { by });
    });
    res.status(204).end();
  });

  app.post('/api/expenses/:id/void', async (req, res) => {
    const eid = id.parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(1, 'Give a reason').max(100) }).parse(req.body);
    const by = preparedBy(req);
    await tx(async (c) => {
      (await c.query('UPDATE expenses SET voided_at = now(), void_reason = $2 WHERE id = $1 AND voided_at IS NULL RETURNING id', [eid, reason])).rows[0]
        ?? fail(409, 'Expense not found or already cancelled');
      await voidDoc(c, 'expense', eid, { by });
      await voidDoc(c, 'expense_pay', eid, { by });
    });
    res.status(204).end();
  });

  app.get('/api/recurring-expenses', async (_req, res) => {
    res.json((await pool.query(`SELECT r.*, a.name AS category FROM recurring_expenses r JOIN ledger_accounts a ON a.id = r.category_id ORDER BY r.id`)).rows);
  });

  app.post('/api/recurring-expenses', async (req, res) => {
    const b = z.object({ category_id: id, amount: positive, payee: text(100), day_of_month: z.coerce.number().int().min(1).max(28).default(1) }).parse(req.body);
    const cat = (await pool.query('SELECT is_category FROM ledger_accounts WHERE id = $1', [b.category_id])).rows[0];
    if (!cat?.is_category) fail(400, 'Choose an expense category');
    res.status(201).json((await pool.query(`INSERT INTO recurring_expenses (category_id, amount, payee, day_of_month, last_month) VALUES ($1, $2, $3, $4, date_trunc('month', current_date)::date) RETURNING *`,
      [b.category_id, b.amount, b.payee, b.day_of_month])).rows[0]);
  });

  app.post('/api/recurring-expenses/:id', async (req, res) => {
    const b = z.object({ is_active: z.boolean().optional(), amount: positive.optional() }).parse(req.body);
    const r = (await pool.query('UPDATE recurring_expenses SET is_active = COALESCE($2, is_active), amount = COALESCE($3, amount) WHERE id = $1 RETURNING *',
      [id.parse(req.params.id), b.is_active ?? null, b.amount ?? null])).rows[0] ?? fail(404, 'Not found');
    res.json(r);
  });

  // ---------- customers & credit (profiles and the customer list live in customers/) ----------
  app.get('/api/customers/:id/statement', async (req, res) => {
    const cid = id.parse(req.params.id);
    const cu = (await customerDues(pool, [cid]))[0] ?? fail(404, 'Customer not found');
    const lines = (await pool.query(`SELECT e.entry_date, e.doc_type, e.doc_no, e.memo, e.reverses_id IS NOT NULL AS reversal, l.debit, l.credit, e.created_at
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
      WHERE a.code = '1500' AND l.party_type = 'customer' AND l.party_id = $1 ORDER BY e.entry_date, e.id`, [cid])).rows;
    let run = 0;
    const sales = (await pool.query(`SELECT id, invoice_no, total, on_credit, created_at, voided_at FROM sales WHERE customer_id = $1 ORDER BY id DESC LIMIT 100`, [cid])).rows;
    res.json({ customer: cu, lines: lines.map((l) => { run += cents(l.debit) - cents(l.credit); return { ...l, balance: run / 100 }; }), sales });
  });

  // ---------- owner's money ----------
  app.get('/api/owner', async (_req, res) => {
    res.json((await pool.query(`SELECT o.*, a.name AS account FROM owner_entries o JOIN ledger_accounts a ON a.id = o.account_id ORDER BY o.id DESC LIMIT 200`)).rows);
  });

  app.post('/api/owner', async (req, res) => {
    const b = z.object({ kind: z.enum(['in', 'out']), account_id: id, amount: positive, note: text(200) }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const acc = await moneyAccount(c, b.account_id);
      if (b.kind === 'out' && acc.money_type !== 'bank' && (await balance(c, { accountId: acc.id })) < cents(b.amount))
        fail(400, `${acc.name} holds only ${tk(await balance(c, { accountId: acc.id }))}`);
      const no = await nextNo(c, 'OWN');
      const o = (await c.query(`INSERT INTO owner_entries (own_no, kind, account_id, amount, note, prepared_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [no, b.kind, b.account_id, b.amount, b.note, by])).rows[0];
      await postDoc(c, 'owner', o.id, { by });
      return o;
    });
    res.status(201).json(out);
  });

  app.post('/api/owner/:id/void', async (req, res) => {
    const oid = id.parse(req.params.id);
    await tx(async (c) => {
      (await c.query('UPDATE owner_entries SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id', [oid])).rows[0] ?? fail(409, 'Not found or already cancelled');
      await voidDoc(c, 'owner', oid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });

  // ---------- today's cash ----------
  app.get('/api/drawer', async (_req, res) => { res.json(await drawerState(pool)); });

  app.get('/api/drawer/history', async (_req, res) => {
    res.json((await pool.query(`SELECT d.*, d.counted - d.expected AS difference, t.name AS till FROM drawer_sessions d JOIN tills t ON t.id = d.till_id ORDER BY d.id DESC LIMIT 60`)).rows);
  });

  // Every counter's drawer at a glance: open or not, and the cash it should hold.
  app.get('/api/drawers', async (_req, res) => {
    res.json((await pool.query(`SELECT t.id, t.name, b.code || t.code AS code, b.name AS branch, t.is_active, d.opened_at, d.opened_by, d.cls_no,
        (SELECT COALESCE(sum(debit - credit), 0) FROM journal_lines WHERE account_id = t.cash_account_id) AS expected
      FROM tills t JOIN branches b ON b.id = t.branch_id LEFT JOIN drawer_sessions d ON d.till_id = t.id AND d.closed_at IS NULL
      WHERE t.is_active ORDER BY t.branch_id, t.id`)).rows);
  });

  app.post('/api/drawer/open', async (req, res) => {
    const b = z.object({ counted: money, reason: text(200) }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const t = await mustTill(c);
      await c.query('SELECT 1 FROM tills WHERE id = $1 FOR UPDATE', [t.id]);
      if ((await c.query('SELECT 1 FROM drawer_sessions WHERE closed_at IS NULL AND till_id = $1', [t.id])).rowCount) fail(409, 'The drawer is already open. Close it first');
      const expected = await balance(c, { accountId: t.cash_account_id });
      if (cents(b.counted) !== expected && !b.reason)
        fail(409, `The drawer should hold ${tk(expected)} from the last closing. Count again, or give a reason`, { expected: expected / 100, confirm: true });
      await startIfAllClosed(c);   // prices left waiting with every drawer closed start before the first one opens
      const no = await nextNo(c, 'CLS');
      const s = (await c.query(`INSERT INTO drawer_sessions (cls_no, opened_by, open_expected, open_counted, open_reason, till_id) VALUES ($1, $2, $3 / 100.0, $4, $5, $6) RETURNING *`,
        [no, by, expected, b.counted, b.reason, t.id])).rows[0];
      await postDoc(c, 'drawer_open', s.id, { by, guard: false });
      return s;
    });
    res.status(201).json(out);
  });

  app.post('/api/drawer/close', async (req, res) => {
    const b = z.object({
      notes: z.record(z.string().regex(/^\d+(\.\d{1,2})?$/), z.coerce.number().int().min(0)).default({}),
      counted: money.optional(), left_float: money, reason: text(200), unpaid_ok: z.boolean().default(false),
    }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const t = await mustTill(c);
      const s = (await c.query('SELECT * FROM drawer_sessions WHERE closed_at IS NULL AND till_id = $1 FOR UPDATE', [t.id])).rows[0] ?? fail(409, 'The drawer is not open');
      // Offline till: bills still on this counter hold cash the count would miss. Send them first.
      const offWait = Number((await c.query('SELECT offline_waiting FROM tills WHERE id = $1', [t.id])).rows[0]?.offline_waiting ?? 0);
      if (offWait > 0) fail(409, `${offWait} offline bill${offWait > 1 ? 's are' : ' is'} still waiting on this counter. Open Sell → Waiting bills → Send now, then close the drawer`);
      // Setup → Features → Unpaid bill control: this counter's held bills are charged or cancelled first (Block),
      // or the cashier confirms and it is recorded (Warn).
      const ur = await unpaidRules(c);
      const waiting = ur ? await tillHolds(c, t.id) : [];
      if (waiting.length) {
        const value = waiting.reduce((x, h) => x + cents(Number(h.total)), 0);
        const what = `${waiting.length} unpaid bill${waiting.length > 1 ? 's' : ''} (${tk(value)})`;
        if (ur!.on_close === 'block') fail(409, `This counter has ${what}. Charge or cancel them before closing`, { unpaid: true, block: true });
        if (!b.unpaid_ok) fail(409, `This counter has ${what}. Close anyway?`, { unpaid: true });
        await c.query(`INSERT INTO approvals (action, value, requested_by, approved_by, reason, status, till_id, branch_id, detail)
          VALUES ('close_unpaid', $1 / 100.0, $2, '', '', 'recorded', $3, $4, $5)`, [value, by, t.id, t.branch_id, waiting.map((h) => h.hold_no).join(', ').slice(0, 200)]);
      }
      const fromNotes = Object.entries(b.notes).reduce((t, [note, n]) => t + Math.round(Number(note) * 100) * n, 0);
      const counted = b.counted !== undefined ? cents(b.counted) : fromNotes;
      if (b.counted !== undefined && Object.keys(b.notes).length && fromNotes !== counted) fail(400, 'The notes do not add up to the amount counted');
      const expected = await balance(c, { accountId: t.cash_account_id });
      const diff = counted - expected;
      if (diff < 0 && !b.reason) fail(409, `The drawer is ${tk(-diff)} short. Write what happened`, { expected: expected / 100, short: -diff / 100, confirm: true });
      if (cents(b.left_float) > counted) fail(400, 'You cannot leave more than you counted');
      await c.query(`UPDATE drawer_sessions SET expected = $2 / 100.0, counted = $3 / 100.0, notes = $4, left_float = $5, to_safe = ($3 / 100.0) - $5, reason = $6, closed_by = $7 WHERE id = $1`,
        [s.id, expected, counted, JSON.stringify(b.notes), b.left_float, b.reason, by]);
      // No drawer guard: closing is how a drawer left open from an earlier day gets closed.
      await postDoc(c, 'drawer_close', s.id, { by, guard: false });
      const closed = (await c.query('UPDATE drawer_sessions SET closed_at = now() WHERE id = $1 RETURNING *, counted - expected AS difference', [s.id])).rows[0];
      // The last drawer closed: new prices waiting for it start now, for every counter at once.
      return { ...closed, holds_waiting: await holdsAtDayEnd(c, t.branch_id, by), prices_started: await startIfAllClosed(c) };
    });
    res.json(out);
  });

  // ---------- opening balances (first day) ----------
  app.get('/api/opening', async (_req, res) => {
    const done = (await pool.query('SELECT * FROM opening_balances')).rows[0] ?? null;
    const accounts = (await pool.query(`SELECT a.id, a.name, a.money_type, ${BAL} AS balance FROM ledger_accounts a WHERE a.money_type IS NOT NULL AND a.is_active ORDER BY a.code`)).rows;
    const books = (await pool.query(`SELECT a.code, ${BAL} AS balance FROM ledger_accounts a WHERE a.code IN ('1400', '2000')`)).rows;
    res.json({ done, accounts, stock: books.find((x) => x.code === '1400')?.balance ?? 0, suppliers: -(books.find((x) => x.code === '2000')?.balance ?? 0) });
  });

  app.post('/api/opening', async (req, res) => {
    const b = z.object({
      accounts: z.array(z.object({ account_id: id, amount: money })).default([]),
      customers: z.array(z.object({ customer_id: id, amount: positive })).default([]), pin: z.string().optional(),
    }).parse(req.body);
    const by = preparedBy(req);
    await tx(async (c) => {
      await pinIfSet(c, b.pin);
      await c.query('LOCK TABLE opening_balances IN EXCLUSIVE MODE');
      if ((await c.query('SELECT 1 FROM opening_balances')).rowCount) fail(409, 'Opening balances were already confirmed. Correct them with a transfer or owner entry');
      const lines: { account_id?: number; customer_id?: number; amount: number; diff: number }[] = [];
      for (const a of b.accounts) {
        await moneyAccount(c, a.account_id);
        lines.push({ account_id: a.account_id, amount: a.amount, diff: (cents(a.amount) - await balance(c, { accountId: a.account_id })) / 100 });
      }
      for (const cu of b.customers) {
        if (!(await c.query('SELECT 1 FROM customers WHERE id = $1', [cu.customer_id])).rowCount) fail(404, 'Customer not found');
        lines.push({ customer_id: cu.customer_id, amount: cu.amount, diff: cu.amount });
      }
      await c.query('INSERT INTO opening_balances (id, lines, prepared_by) VALUES (1, $1, $2)', [JSON.stringify(lines), by]);
      await postDoc(c, 'opening', 1, { by, guard: false });
    });
    res.status(201).json((await pool.query('SELECT * FROM opening_balances')).rows[0]);
  });

  // ---------- reports ----------
  const reportDate = date.refine((value) => {
    const parsed = new Date(value + 'T00:00:00Z');
    return value.slice(0, 4) !== '0000' && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Choose a valid report date');

  app.get('/api/accounting/aging/:kind', async (req, res) => {
    const kind = z.enum(['customer', 'supplier']).parse(req.params.kind);
    const { asOf } = z.object({ asOf: reportDate }).parse(req.query);
    res.json(await aging(pool, kind, asOf));
  });

  app.get('/api/accounting/balance-sheet', async (req, res) => {
    const { asOf } = z.object({ asOf: reportDate }).parse(req.query);
    res.json(await balanceSheet(pool, asOf));
  });

  app.get('/api/accounting/balance-sheet/details', async (req, res) => {
    const { asOf, row, account, offset } = z.object({
      asOf: reportDate, row: z.string().refine((value) => balanceSheetRows.includes(value)), account: id.optional(),
      offset: z.coerce.number().int().nonnegative().default(0),
    }).parse(req.query);
    res.json(await balanceSheetDetails(pool, asOf, row, account, offset));
  });

  const flowParams = z.object({ from: reportDate, to: reportDate, account: id.optional() });
  app.get('/api/accounting/cash-flow', async (req, res) => {
    const { account, ...period } = flowParams.parse(req.query);
    if (period.to < period.from) fail(400, 'The end date is before the start date');
    const report = await cashFlow(pool, period, account);
    if (account !== undefined && !report.current.accounts.some((a) => a.id === account)) fail(404, 'Money account not found');
    res.json(report);
  });

  app.get('/api/accounting/cash-flow/details', async (req, res) => {
    const { account, key, offset, ...period } = flowParams.extend({
      key: z.string().min(1).max(60), offset: z.coerce.number().int().nonnegative().default(0),
    }).parse(req.query);
    if (period.to < period.from) fail(400, 'The end date is before the start date');
    res.json(await cashFlowDetails(pool, period, key, account, offset));
  });

  const accountantPeriod = z.object({ from: reportDate, to: reportDate }).refine(
    (p) => p.from <= p.to, 'The end date is before the start date',
  );

  app.get('/api/accounting/trial-balance', async (req, res) => {
    res.json(await trialBalance(pool, accountantPeriod.parse(req.query)));
  });

  app.get('/api/accounting/ledger/parties', async (req, res) => {
    const { account } = z.object({ account: id }).parse(req.query);
    res.json(await ledgerParties(pool, account));
  });

  app.get('/api/accounting/ledger', async (req, res) => {
    const period = accountantPeriod.parse(req.query);
    const { account, party, offset } = z.object({
      account: id, party: id.optional(), offset: z.coerce.number().int().nonnegative().default(0),
    }).parse(req.query);
    res.json(await accountHistory(pool, { ...period, account, party }, offset));
  });

  app.get('/api/accounting/ledger.csv', async (req, res) => {
    const period = accountantPeriod.parse(req.query);
    const { account, party } = z.object({ account: id.optional(), party: id.optional() }).parse(req.query);
    const csv = await ledgerCsv(pool, { ...period, account, party });
    res.type('text/csv').attachment(`sku-pos-entries-${period.from}-to-${period.to}.csv`).send(csv);
  });

  app.get('/api/accounting/pl', async (req, res) => {
    // branch: one branch's books; 0 = only the company's own (head office) lines; left out = the whole company.
    const q = z.object({ from: date, to: date, prev_from: date.optional(), prev_to: date.optional(), branch: z.coerce.number().int().min(0).optional() }).parse(req.query);
    if (q.to < q.from) fail(400, 'The end date is before the start date');
    // Compare with the period given (last month, last year), or else the same number of days just before.
    const span = q.prev_from && q.prev_to ? { pf: q.prev_from, pt: q.prev_to }
      : (await pool.query(`SELECT ($1::date - ($2::date - $1::date) - 1)::text AS pf, ($1::date - 1)::text AS pt`, [q.from, q.to])).rows[0];
    const sums = async (from: string, to: string) => (await pool.query(`
      SELECT a.id, a.code, a.name, a.type, sum(l.debit - l.credit) AS net FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      JOIN ledger_accounts a ON a.id = l.account_id WHERE e.doc_type <> 'year_close' AND e.entry_date BETWEEN $1 AND $2 AND (a.type IN ('income', 'expense') OR (a.code = '2300' AND e.doc_type IN ('sale', 'return')))
        AND ($3::int IS NULL OR l.branch_id IS NOT DISTINCT FROM NULLIF($3::int, 0))
      GROUP BY a.id ORDER BY a.code`, [from, to, q.branch ?? null])).rows as { id: number; code: string; name: string; type: string; net: number }[];
    const build = (rows: Awaited<ReturnType<typeof sums>>) => {
      const v = (code: string) => -(rows.find((r) => r.code === code)?.net ?? 0); // income as a positive number
      const sales = v('4000'), returns = -v('4100'), discounts = -v('4200');
      const netSales = sales - returns - discounts;
      const cogs = -v('5000');
      const losses = -v('5100') - v('5150');
      const other = rows.filter((r) => r.type === 'income' && !['4000', '4100', '4200'].includes(r.code))
        .map((r) => ({ id: r.id, code: r.code, name: r.name, amount: -r.net }));
      const totalOther = other.reduce((t, e) => t + e.amount, 0);
      const expenses = rows.filter((r) => r.type === 'expense' && !['5000', '5100', '5150', '5900'].includes(r.code))
        .map((r) => ({ id: r.id, code: r.code, name: r.name, amount: r.net }));
      const short = -v('5900');
      const totalExp = expenses.reduce((t, e) => t + e.amount, 0);
      const r2 = (n: number) => Math.round(n * 100) / 100;
      return { sales: r2(sales), returns: r2(returns), discounts: r2(discounts), net_sales: r2(netSales), cogs: r2(cogs), gross: r2(netSales - cogs),
        stock_losses: r2(losses), expenses, total_expenses: r2(totalExp), cash_short: r2(short), other_income: other, total_other_income: r2(totalOther), net: r2(netSales - cogs - losses - totalExp - short + totalOther),
        vat: r2(v('2300')) };
    };
    res.json({ from: q.from, to: q.to, prev_from: span.pf, prev_to: span.pt, now: build(await sums(q.from, q.to)), prev: build(await sums(span.pf, span.pt)) });
  });

  // Sales per branch and counter for a period: bills, takings, returns, and the cash each counter should have taken.
  app.get('/api/reports/counters', async (req, res) => {
    const q = z.object({ from: date, to: date }).parse(req.query);
    res.json((await pool.query(`
      SELECT t.id, t.name, b.code || t.code AS code, b.id AS branch_id, b.name AS branch,
        count(s.id) FILTER (WHERE s.voided_at IS NULL)::int AS bills,
        COALESCE(sum(s.total) FILTER (WHERE s.voided_at IS NULL), 0) AS sales,
        COALESCE(sum((SELECT sum(p.amount) FROM sale_payments p JOIN payment_methods m ON m.id = p.method_id WHERE p.sale_id = s.id AND m.kind = 'cash'))
          FILTER (WHERE s.voided_at IS NULL), 0) AS cash_sales,
        (SELECT COALESCE(sum(r.amount), 0) FROM returns r WHERE r.till_id = t.id AND branch_day(r.created_at, r.branch_id) BETWEEN $1 AND $2) AS returns,
        (SELECT count(*) FROM returns r WHERE r.till_id = t.id AND branch_day(r.created_at, r.branch_id) BETWEEN $1 AND $2)::int AS return_count
      FROM tills t JOIN branches b ON b.id = t.branch_id
      LEFT JOIN sales s ON s.till_id = t.id AND branch_day(s.created_at, s.branch_id) BETWEEN $1 AND $2
      GROUP BY t.id, b.id ORDER BY b.id, t.id`, [q.from, q.to])).rows);
  });

  // Journal lines behind a P&L line or a document, for the "where does this number come from" view.
  app.get('/api/accounting/journal', async (req, res) => {
    const q = z.object({ account_id: id.optional(), from: date.optional(), to: date.optional(), doc_type: z.string().max(20).optional(), doc_id: id.optional(),
      branch: z.coerce.number().int().min(0).optional() }).parse(req.query); // as on the P&L: a branch, 0 = head office
    res.json((await pool.query(`SELECT e.*, json_agg(json_build_object('account', a.name, 'code', a.code, 'debit', l.debit, 'credit', l.credit,
        'party', CASE l.party_type WHEN 'customer' THEN (SELECT name FROM customers WHERE id = l.party_id) WHEN 'supplier' THEN (SELECT name FROM suppliers WHERE id = l.party_id) END) ORDER BY l.debit DESC, l.id) AS lines
      FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
      WHERE ($1::bigint IS NULL OR e.id IN (SELECT entry_id FROM journal_lines WHERE account_id = $1 AND ($6::int IS NULL OR branch_id IS NOT DISTINCT FROM NULLIF($6::int, 0))))
        AND ($2::date IS NULL OR e.entry_date >= $2) AND ($3::date IS NULL OR e.entry_date <= $3)
        AND ($4::text IS NULL OR e.doc_type = $4) AND ($5::bigint IS NULL OR e.doc_id = $5)
      GROUP BY e.id ORDER BY e.entry_date DESC, e.id DESC LIMIT 300`, [q.account_id ?? null, q.from ?? null, q.to ?? null, q.doc_type ?? null, q.doc_id ?? null, q.branch ?? null])).rows);
  });

  // Self-check: the books must agree with the documents they were posted from.
  app.get('/api/accounting/check', async (_req, res) => {
    const book = async (code: string) => (await pool.query(`SELECT COALESCE(sum(l.debit - l.credit), 0) AS b FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE a.code = $1`, [code])).rows[0].b;
    const one = async (sql: string) => Number(Object.values((await pool.query(sql)).rows[0])[0] ?? 0);
    const unbalanced = await one(`SELECT count(*) FROM (SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING sum(debit - credit) <> 0) x`);
    const lowestMoneyBalance = await one(`WITH daily AS (
      SELECT l.account_id, e.entry_date, sum(l.debit - l.credit) AS change
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      JOIN ledger_accounts a ON a.id = l.account_id
      WHERE a.money_type IN ('cash', 'mobile', 'card')
      GROUP BY l.account_id, e.entry_date
    ), balances AS (
      SELECT sum(change) OVER (PARTITION BY account_id ORDER BY entry_date) AS balance FROM daily
    )
    SELECT COALESCE(min(balance), 0) FROM balances WHERE balance < 0`);
    const stockDocs = await one(`SELECT COALESCE(sum(stock_quantity * cost_price), 0) FROM variants`);
    const supplierDocs = await one(`SELECT
      COALESCE((SELECT sum(amount) FROM supplier_bills WHERE voided_at IS NULL), 0) + COALESCE((SELECT sum(amount) FROM supplier_refunds WHERE voided_at IS NULL), 0)
      - COALESCE((SELECT sum(amount) FROM supplier_payments WHERE voided_at IS NULL), 0) - COALESCE((SELECT sum(amount) FROM supplier_returns WHERE voided_at IS NULL), 0)`);
    const customerDocs = await one(`SELECT COALESCE((SELECT sum(on_credit + kisti_charge) FROM sales WHERE voided_at IS NULL), 0) - COALESCE((SELECT sum(customer_credit) FROM returns), 0)
      - COALESCE((SELECT sum(amount) FROM customer_receipts WHERE voided_at IS NULL), 0)
      + COALESCE((SELECT sum(amount) FROM payment_misses WHERE customer_id IS NOT NULL), 0)
      - COALESCE((SELECT sum(amount) FROM customer_adjustments WHERE voided_at IS NULL), 0)
      + COALESCE((SELECT sum((x->>'diff')::numeric) FROM opening_balances, jsonb_array_elements(lines) x WHERE x ? 'customer_id'), 0)`);
    const checks = [
      { name: 'Every entry balances (debits = credits)', books: 0, documents: unbalanced, ok: unbalanced === 0 },
      { name: 'No cash, mobile wallet or card account below zero on any day', books: lowestMoneyBalance, documents: 0, ok: lowestMoneyBalance === 0 },
      // Average cost is kept to 4 decimals, so a few taka of rounding over thousands of movements is normal.
      { name: 'Stock value = stock list × average cost', books: Number(await book('1400')), documents: Math.round(stockDocs * 100) / 100, tolerance: 50 },
      { name: 'Supplier dues = bills − payments − debit notes + refunds', books: -Number(await book('2000')), documents: supplierDocs },
      { name: 'Points owed = points customers hold × point value', books: -Number(await book('2500')), documents: Number(await one(`SELECT round(${await pointBalance(pool, null)} * point_value, 2) FROM shop_settings`)) },
      { name: 'Loans = borrowed − repaid', books: -Number(await book('2400')), documents: Number(await one(`SELECT COALESCE(sum(CASE kind WHEN 'in' THEN principal ELSE -principal END), 0) FROM loan_moves WHERE voided_at IS NULL`)) },
      { name: 'Customer dues = credit sales − returns − payments − write-offs and credit notes', books: Number(await book('1500')), documents: customerDocs },
    ].map((x) => ({ ...x, ok: 'ok' in x ? x.ok : Math.abs(x.books - x.documents) <= ((x as { tolerance?: number }).tolerance ?? 0.009) }));
    res.json({ ok: checks.every((x) => x.ok), checks });
  });

  // Dashboard figures for the money side.
  app.get('/api/accounting/summary', async (_req, res) => {
    const dues = await customerDues(pool);
    const owing = dues.filter((d) => d.owes > 0);
    const month = (await pool.query(`SELECT date_trunc('month', current_date)::date::text AS f, current_date::text AS t`)).rows[0];
    const pl = (await pool.query(`SELECT COALESCE(-sum(l.debit - l.credit), 0) AS net FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      JOIN ledger_accounts a ON a.id = l.account_id WHERE e.doc_type <> 'year_close' AND e.entry_date BETWEEN $1 AND $2 AND a.type IN ('income', 'expense')`, [month.f, month.t])).rows[0].net;
    const unpaid = (await pool.query(`SELECT count(*)::int AS n, COALESCE(sum(amount - advance), 0) AS v FROM expenses WHERE voided_at IS NULL AND paid_account_id IS NULL`)).rows[0];
    res.json({
      customers: { owe: owing.reduce((t, d) => t + Number(d.owes), 0), count: owing.length, overdue: dues.filter((d) => d.overdue).reduce((t, d) => t + Number(d.owes), 0) },
      drawer: await drawerState(pool), month_profit: pl, unpaid_expenses: unpaid,
      unpaid_bills: (await unpaidRules(pool)) ? await branchUnpaid(pool, (await currentTill(pool))?.branch_id ?? null) : null,
    });
  });
}
