// Posting rules: which accounts each document moves. One function per document type, reading the saved document,
// so the same rules serve live posting and rebuilding the books from history.
import fs from 'node:fs';
import type { Db } from '../inventory/stock.js';
import { cents, fmtMoney } from '../core/util.js';
import { methodAccount, payAccount, post, reverse, tillCash, type Line } from './engine.js';

type Opts = { guard?: boolean; by?: string };
const day = (t: string | Date) => (t instanceof Date ? t.toLocaleDateString('en-CA') : String(t).slice(0, 10));
const row = async (c: Db, sql: string, id: number) => (await c.query(sql, [id])).rows[0];

// Value of the stock a document moved, from the stock history (signed, paisa).
const stockValue = async (c: Db, docType: string, docId: number, reason: string) =>
  Number((await c.query(`SELECT COALESCE(round(sum(change * unit_cost) * 100), 0)::bigint AS v FROM stock_movements
    WHERE doc_type = $1 AND doc_id = $2 AND reason = $3`, [docType, docId, reason])).rows[0].v);

const sup = (id: number) => ({ type: 'supplier' as const, id });
const cus = (id: number) => ({ type: 'customer' as const, id });


// ---------- departments (cost centers) ----------
type Weights = { d: number | null; w: number }[];
// Split `total` paisa in proportion to non-negative weights; the parts add up exactly.
function byShare(total: number, ws: Weights): { d: number | null; amount: number }[] {
  const sum = ws.reduce((t, x) => t + x.w, 0);
  if (!ws.length || !sum) return [{ d: ws[0]?.d ?? null, amount: total }];
  const parts = ws.map((x) => ({ d: x.d, amount: Math.round(total * x.w / sum) }));
  return fix(parts, total);
}
// Stock values per department (weights already in taka): each rounded, the rounding difference goes to the biggest part.
function exact(total: number, ws: Weights) {
  if (!ws.length) return [{ d: null, amount: total }];
  return fix(ws.map((x) => ({ d: x.d, amount: Math.round(x.w * 100) })), total);
}
function fix(parts: { d: number | null; amount: number }[], total: number) {
  const diff = total - parts.reduce((t, p) => t + p.amount, 0);
  if (diff) parts.reduce((a, b) => (Math.abs(b.amount) > Math.abs(a.amount) ? b : a)).amount += diff;
  return parts;
}
const weights = async (c: Db, sql: string, p: unknown[]): Promise<Weights> =>
  (await c.query(sql, p)).rows.map((r) => ({ d: r.d === null ? null : Number(r.d), w: Number(r.w) }));
const stockByDept = (c: Db, docType: string, docId: number, reason: string) => weights(c,
  `SELECT dept_of_variant(variant_id) AS d, sum(change * unit_cost) AS w FROM stock_movements WHERE doc_type = $1 AND doc_id = $2 AND reason = $3 GROUP BY 1 ORDER BY 1`,
  [docType, docId, reason]);
// One line per department for an account.
const perDept = (code: string, parts: { d: number | null; amount: number }[]): Line[] => parts.map((p) => ({ code, amount: p.amount, dept: p.d }));

// Where a bill's money went: one line per part (split payment), cash into its counter's drawer. Bills from before
// payment methods existed (or a rebuild before migration 012) use their single method.
const methodAccount2 = async (c: Db, methodId: number, tillId: number | null) => {
  const m = (await c.query('SELECT kind, account_id FROM payment_methods WHERE id = $1', [methodId])).rows[0];
  return m.kind === 'cash' ? tillCash(c, tillId) : m.account_id as number;
};
async function paidInto(c: Db, s: { id: number; payment_method: string; till_id: number | null }, paid: number): Promise<Line[]> {
  const parts = (await c.query(`SELECT to_regclass('sale_payments') IS NOT NULL AS t`)).rows[0].t
    ? (await c.query('SELECT method_id, amount FROM sale_payments WHERE sale_id = $1 ORDER BY id', [s.id])).rows : [];
  if (!parts.length) return paid ? [{ accountId: await payAccount(c, s.payment_method, s.till_id), amount: paid }] : [];
  return Promise.all(parts.map(async (p) => ({ accountId: await methodAccount2(c, p.method_id, s.till_id), amount: cents(p.amount) })));
}

const RULES: Record<string, (c: Db, id: number) => Promise<{ no: string; date: string; memo: string; lines: Line[]; branch?: number | null } | null>> = {
  async sale(c, id) {
    const s = await row(c, `SELECT *, branch_day(created_at, branch_id)::text AS d FROM sales WHERE id = $1`, id);
    const cogs = -(await stockValue(c, 'sale', id, 'sale'));
    const paid = cents(s.total) - cents(s.credit) - cents(s.on_credit) - cents(s.points_paid);
    const earned = Math.round(s.points_earned * Number(s.point_value) * 100);
    const rev = await weights(c, `SELECT dept_of_variant(variant_id) AS d, sum(line_total) AS w FROM sale_lines WHERE sale_id = $1 GROUP BY 1 ORDER BY 1`, [id]);
    // Discounts land in the departments whose items got them (offers can be on one department only).
    const off = await weights(c, `SELECT dept_of_variant(variant_id) AS d, sum(discount) AS w FROM sale_lines WHERE sale_id = $1 GROUP BY 1 ORDER BY 1`, [id]);
    const cost = (await stockByDept(c, 'sale', id, 'sale')).map((x) => ({ d: x.d, w: -x.w }));
    return { no: s.invoice_no, date: s.d, memo: 'Sale', branch: s.branch_id, lines: [
      ...perDept('4000', byShare(-cents(s.subtotal), rev)), ...perDept('4200', byShare(cents(s.discount), off.some((x) => x.w > 0) ? off : rev)), { code: '2300', amount: -cents(s.vat) },
      ...await paidInto(c, s, paid),
      { code: '1500', amount: cents(s.on_credit) + cents(s.kisti_charge), party: s.customer_id ? cus(s.customer_id) : undefined },
      { code: '4600', amount: -cents(s.kisti_charge) },
      { code: '2900', amount: cents(s.credit) },
      { code: '2500', amount: cents(s.points_paid) - earned }, { code: '5500', amount: earned },
      ...perDept('5000', exact(cogs, cost)), { code: '1400', amount: -cogs }] };
  },
  async return(c, id) {
    const r = await row(c, `SELECT r.*, branch_day(r.created_at, r.branch_id)::text AS d, s.vat, s.total, s.customer_id FROM returns r JOIN sales s ON s.id = r.sale_id WHERE r.id = $1`, id);
    const amount = cents(r.amount);
    const vat = r.total > 0 ? Math.round(amount * cents(r.vat) / cents(r.total)) : 0;
    const back = await stockValue(c, 'return', id, 'return');
    const refund = cents(r.refund_amount), owed = cents(r.customer_credit), backPaid = cents(r.points_back_paid);
    // Points given back are owed at today's value; points taken back stop being owed.
    const pv = Number(r.point_value), backOwed = Math.round(r.points_back * pv * 100), taken = Math.round(r.points_taken * pv * 100);
    const rev = await weights(c, `SELECT dept_of_variant(variant_id) AS d, sum(amount) AS w FROM return_lines WHERE return_id = $1 GROUP BY 1 ORDER BY 1`, [id]);
    return { no: r.return_no, date: r.d, memo: r.reason || 'Customer return', branch: r.branch_id, lines: [
      ...perDept('4100', byShare(amount - vat, rev)), { code: '2300', amount: vat },
      { accountId: r.refund_method_id ? await methodAccount2(c, r.refund_method_id, r.till_id) : await payAccount(c, r.refund_method, r.till_id), amount: -refund },
      { code: '1500', amount: -owed, party: r.customer_id ? cus(r.customer_id) : undefined },
      { code: '2900', amount: -(amount - refund - owed - backPaid) },
      { code: '2500', amount: taken - backOwed }, { code: '5500', amount: backOwed - backPaid - taken },
      { code: '1400', amount: back }, ...perDept('5000', exact(-back, (await stockByDept(c, 'return', id, 'return')).map((x) => ({ d: x.d, w: -x.w }))))] };
  },
  async points_expiry(c, id) {
    const e = await row(c, `SELECT e.*, branch_day(e.created_at, NULL)::text AS d, cu.name FROM point_expiries e JOIN customers cu ON cu.id = e.customer_id WHERE e.id = $1`, id);
    const v = Math.round(e.points * Number(e.point_value) * 100);
    return { no: `PTX-${e.id}`, date: e.d, memo: `${e.points} points expired: ${e.name}`, lines: [{ code: '2500', amount: v }, { code: '5500', amount: -v }] };
  },
  async points_revalue(c, id) {
    const r = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM point_revalues WHERE id = $1`, id);
    const v = Math.round(r.points * (Number(r.new_value) - Number(r.old_value)) * 100);
    return { no: `PTR-${r.id}`, date: r.d, memo: `Point value changed from ${fmtMoney(Number(r.old_value))} to ${fmtMoney(Number(r.new_value))}`, lines: [{ code: '5500', amount: v }, { code: '2500', amount: -v }] };
  },
  async receipt(c, id) {
    const r = await row(c, `SELECT grn_no, branch_day(created_at, (SELECT branch_id FROM warehouses w WHERE w.id = warehouse_id))::text AS d, (SELECT branch_id FROM warehouses WHERE id = warehouse_id) AS branch FROM receipts WHERE id = $1`, id);
    const v = await stockValue(c, 'receipt', id, 'receipt');
    return { no: r.grn_no, date: r.d, memo: 'Goods received', branch: r.branch, lines: [{ code: '1400', amount: v }, { code: '2100', amount: -v }] };
  },
  async supplier_bill(c, id) {
    const b = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM supplier_bills WHERE id = $1`, id);
    let grn = b.grn_value === null ? null : cents(b.grn_value);
    if (grn === null) { // first posting: remember what its deliveries were booked at (the link is dropped if the bill is cancelled)
      grn = 0;
      for (const r of (await c.query('SELECT id FROM receipts WHERE supplier_bill_id = $1', [id])).rows) grn += await stockValue(c, 'receipt', r.id, 'receipt');
      if (!grn) grn = cents(b.expected);
      await c.query('UPDATE supplier_bills SET grn_value = $2 / 100.0 WHERE id = $1', [id, grn]);
    }
    return { no: b.bill_no, date: b.d, memo: `Supplier bill ${b.supplier_ref}`.trim(), lines: [
      { code: '2100', amount: grn }, { code: '2300', amount: cents(b.input_vat) }, { code: '5150', amount: cents(b.amount) - cents(b.input_vat) - grn },
      { code: '2000', amount: -cents(b.amount), party: sup(b.supplier_id) }] };
  },
  async supplier_payment(c, id) {
    const p = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM supplier_payments WHERE id = $1`, id);
    return { no: p.pay_no, date: p.d, memo: 'Paid to supplier', lines: [
      { code: '2000', amount: cents(p.amount), party: sup(p.supplier_id) }, { accountId: await methodAccount(c, p.method, p.account_id), amount: -cents(p.amount) }] };
  },
  async supplier_refund(c, id) {
    const p = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM supplier_refunds WHERE id = $1`, id);
    return { no: p.rf_no, date: p.d, memo: 'Refund from supplier', lines: [
      { accountId: await methodAccount(c, p.method, p.account_id), amount: cents(p.amount) }, { code: '2000', amount: -cents(p.amount), party: sup(p.supplier_id) }] };
  },
  async supplier_return(c, id) {
    const d = await row(c, `SELECT *, branch_day(created_at, (SELECT branch_id FROM warehouses w WHERE w.id = warehouse_id))::text AS d, (SELECT branch_id FROM warehouses w WHERE w.id = warehouse_id) AS branch FROM supplier_returns WHERE id = $1`, id);
    const out = -(await stockValue(c, 'supplier_return', id, 'supplier_return'));
    return { no: d.dn_no, date: d.d, memo: `Returned to supplier: ${d.reason}`, branch: d.branch, lines: [
      { code: '2000', amount: cents(d.amount), party: sup(d.supplier_id) }, { code: '1400', amount: -out }, { code: '5150', amount: out - cents(d.amount) }] };
  },
  async adjustment(c, id) {
    const a = await row(c, `SELECT *, branch_day(created_at, (SELECT branch_id FROM warehouses w WHERE w.id = warehouse_id))::text AS d, (SELECT branch_id FROM warehouses w WHERE w.id = warehouse_id) AS branch FROM adjustments WHERE id = $1`, id);
    const v = await stockValue(c, 'adjustment', id, 'adjustment');
    // Goods taken home are the owner's drawings, not a loss of the shop.
    const own = a.reason === 'Own use / sample';
    // Opening stock (product import) is goods the owner brought into the business, like opening balances.
    const opening = a.reason === 'Opening stock';
    return { no: a.adj_no, date: a.d, memo: a.reason, branch: a.branch, lines: [{ code: '1400', amount: v },
      ...(opening ? [{ code: '3000', amount: -v }] : own ? [{ code: '3100', amount: -v }] : perDept('5100', exact(-v, (await stockByDept(c, 'adjustment', id, 'adjustment')).map((x) => ({ d: x.d, w: -x.w })))))] };
  },
  async expense(c, id) {
    const e = await row(c, `SELECT *, expense_date::text AS d FROM expenses WHERE id = $1`, id);
    const net = cents(e.amount) - cents(e.advance);
    return { no: e.exp_no, date: e.d, memo: e.payee || e.note || 'Expense', branch: e.branch_id, lines: [
      { accountId: e.category_id, amount: cents(e.amount), dept: e.dept_id === null ? null : Number(e.dept_id) }, { code: '1600', amount: -cents(e.advance) },
      e.paid_on_create ? { accountId: e.paid_account_id, amount: -net } : { code: '2200', amount: -net }] };
  },
  async expense_pay(c, id) {
    const e = await row(c, `SELECT *, branch_day(paid_at, branch_id)::text AS d FROM expenses WHERE id = $1`, id);
    const net = cents(e.amount) - cents(e.advance);
    return { no: e.exp_no, date: e.d, memo: `Paid: ${e.payee || 'expense'}`, branch: e.branch_id, lines: [{ code: '2200', amount: net }, { accountId: e.paid_account_id, amount: -net }] };
  },
  async customer_receipt(c, id) {
    const r = await row(c, `SELECT *, branch_day(created_at, (to_jsonb(customer_receipts) ->> 'branch_id')::int)::text AS d FROM customer_receipts WHERE id = $1`, id);
    return { no: r.rcv_no, date: r.d, memo: 'Payment from customer', branch: r.branch_id ?? null, lines: [
      { accountId: r.account_id, amount: cents(r.amount) }, { code: '1500', amount: -cents(r.amount), party: cus(r.customer_id) }] };
  },
  // A bill's mobile payment that never arrived: the customer owes it, or the counter is short (walk-in customer).
  async payment_miss(c, id) {
    const m = await row(c, `SELECT *, branch_day(created_at, branch_id)::text AS d FROM payment_misses WHERE id = $1`, id);
    const a = cents(m.amount);
    return { no: m.miss_no, date: m.d, memo: m.note, branch: m.branch_id, lines: [
      m.customer_id ? { code: '1500', amount: a, party: cus(m.customer_id) } : { code: '5900', amount: a }, { accountId: m.account_id, amount: -a }] };
  },
  // A write-off is an expense (bad debt); a credit note is money off the sale, like a discount given later.
  async customer_adjustment(c, id) {
    const a = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM customer_adjustments WHERE id = $1`, id);
    return { no: a.adj_no, date: a.d, memo: `${a.kind === 'writeoff' ? 'Written off' : 'Credit note'}: ${a.reason}`.slice(0, 200), lines: [
      { code: a.kind === 'writeoff' ? '5300' : '4200', amount: cents(a.amount) }, { code: '1500', amount: -cents(a.amount), party: cus(a.customer_id) }] };
  },
  async loan_move(c, id) {
    const m = await row(c, `SELECT m.*, branch_day(m.created_at, NULL)::text AS d, l.lender FROM loan_moves m JOIN loans l ON l.id = m.loan_id WHERE m.id = $1`, id);
    const p = cents(m.principal), i = cents(m.interest);
    return m.kind === 'in'
      ? { no: m.move_no, date: m.d, memo: `Loan from ${m.lender}`, lines: [{ accountId: m.account_id, amount: p }, { code: '2400', amount: -p }] }
      : { no: m.move_no, date: m.d, memo: `Loan repaid to ${m.lender}`, lines: [{ code: '2400', amount: p }, { code: '5400', amount: i }, { accountId: m.account_id, amount: -(p + i) }] };
  },
  async other_income(c, id) {
    const x = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM other_income WHERE id = $1`, id);
    return { no: x.inc_no, date: x.d, memo: x.payer || x.note || 'Other income', lines: [{ accountId: x.account_id, amount: cents(x.amount) }, { accountId: x.category_id, amount: -cents(x.amount) }] };
  },
  async transfer(c, id) {
    const t = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM transfers WHERE id = $1`, id);
    return { no: t.trf_no, date: t.d, memo: t.note || 'Transfer', lines: [
      { accountId: t.to_id, amount: cents(t.amount) - cents(t.fee) }, { code: '5200', amount: cents(t.fee) }, { accountId: t.from_id, amount: -cents(t.amount) }] };
  },
  async vat_payment(c, id) {
    const p = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM vat_payments WHERE id = $1`, id);
    return { no: p.pay_no, date: p.d, memo: `VAT paid for ${String(p.period instanceof Date ? p.period.toLocaleDateString('en-CA') : p.period).slice(0, 7)}${p.challan ? ` · ref ${p.challan}` : ''}`,
      lines: [{ code: '2300', amount: cents(p.amount) }, { accountId: p.account_id, amount: -cents(p.amount) }] };
  },
  async owner(c, id) {
    const o = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM owner_entries WHERE id = $1`, id);
    const a = cents(o.amount);
    return { no: o.own_no, date: o.d, memo: o.note || (o.kind === 'in' ? 'Owner put money in' : 'Owner took money out'),
      lines: o.kind === 'in' ? [{ accountId: o.account_id, amount: a }, { code: '3000', amount: -a }] : [{ code: '3100', amount: a }, { accountId: o.account_id, amount: -a }] };
  },
  async branch_entry(c, id) {
    const e = await row(c, `SELECT *, branch_day(created_at, NULL)::text AS d FROM branch_entries WHERE id = $1`, id);
    if (e.kind === 'revalue') return { no: e.entry_no, date: e.d, memo: e.note, lines: (e.lines as { branch_id: number | null; code: string; amount: number }[])
      .map((l) => ({ code: l.code, amount: l.amount, branch: l.branch_id })) };
    const a = cents(e.amount);
    return { no: e.entry_no, date: e.d, memo: `Paid between branches${e.note ? ': ' + e.note : ''}`, lines: [
      { accountId: e.to_account_id, amount: a, branch: e.to_branch }, { accountId: e.from_account_id, amount: -a, branch: e.from_branch },
      { code: '1700', amount: a, branch: e.from_branch }, { code: '1700', amount: -a, branch: e.to_branch }] };
  },
  // Way 2: the receiving branch owes the sending branch for the goods (1700); stock value moves between their books.
  async stock_transfer(c, id) {
    const t = await row(c, `SELECT x.trf_no, x.value, branch_day(COALESCE(x.received_at, now()), o.branch_id)::text AS d, f.branch_id AS f, o.branch_id AS t FROM stock_transfers x
      JOIN warehouses f ON f.id = x.from_id JOIN warehouses o ON o.id = x.to_id WHERE x.id = $1`, id);
    if (t.value === null) return null;
    const v = cents(t.value);
    return { no: t.trf_no, date: t.d, memo: 'Goods sent between branches', lines: [
      { code: '1400', amount: v, branch: t.t }, { code: '1700', amount: -v, branch: t.t }, { code: '1700', amount: v, branch: t.f }, { code: '1400', amount: -v, branch: t.f }] };
  },
  async drawer_open(c, id) {
    const s = await row(c, `SELECT *, branch_day(opened_at, (SELECT branch_id FROM tills t WHERE t.id = till_id))::text AS d, (SELECT branch_id FROM tills t WHERE t.id = till_id) AS branch FROM drawer_sessions WHERE id = $1`, id);
    const diff = cents(s.open_counted) - cents(s.open_expected);
    return { no: s.cls_no, date: s.d, branch: s.branch, memo: `Drawer opened${s.open_reason ? ': ' + s.open_reason : ''}`, lines: [{ accountId: await tillCash(c, s.till_id), amount: diff }, { code: '5900', amount: -diff }] };
  },
  async drawer_close(c, id) {
    const s = await row(c, `SELECT *, branch_day(COALESCE(closed_at, now()), (SELECT branch_id FROM tills t WHERE t.id = till_id))::text AS d, (SELECT branch_id FROM tills t WHERE t.id = till_id) AS branch FROM drawer_sessions WHERE id = $1`, id);
    const diff = cents(s.counted) - cents(s.expected);
    const cash = await tillCash(c, s.till_id);
    return { no: s.cls_no, date: s.d, branch: s.branch, memo: `Drawer closed${s.reason ? ': ' + s.reason : ''}`, lines: [
      { accountId: cash, amount: diff }, { code: '5900', amount: -diff }, { code: '1010', amount: cents(s.to_safe) }, { accountId: cash, amount: -cents(s.to_safe) }] };
  },
  async opening(c) {
    const o = await row(c, `SELECT *, branch_day(confirmed_at, NULL)::text AS d FROM opening_balances WHERE id = $1`, 1);
    const lines: Line[] = (o.lines as { account_id?: number; customer_id?: number; diff: number }[]).map((l) =>
      l.customer_id ? { code: '1500', amount: cents(l.diff), party: cus(l.customer_id) } : { accountId: l.account_id, amount: cents(l.diff) });
    return { no: 'OPENING', date: o.d, memo: 'Opening balances', lines: [...lines, { code: '3000', amount: -lines.reduce((t, l) => t + l.amount, 0) }] };
  },
  // Year-end close: empty every income and expense account up to the year end into 3200 Profit from past years.
  async year_close(c, id) {
    const y = await row(c, `SELECT year_end::text AS d FROM year_closes WHERE id = $1`, id);
    const lines: Line[] = (await c.query(`SELECT l.account_id, round(sum(l.debit - l.credit) * 100)::bigint AS v FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
      WHERE e.entry_date <= $1 AND a.type IN ('income', 'expense') GROUP BY l.account_id`, [y.d])).rows
      .map((r) => ({ accountId: r.account_id, amount: -Number(r.v) }));
    return { no: `YE-${y.d.slice(0, 4)}`, date: y.d, memo: `Year closed ${y.d}`, lines: [...lines, { code: '3200', amount: -lines.reduce((t, l) => t + l.amount, 0) }] };
  },
};

export async function postDoc(c: Db, type: string, id: number, o: Opts = {}) {
  const rule = RULES[type];
  if (!rule) throw new Error(`No posting rule for ${type}`);
  const e = await rule(c, id);
  if (!e) return null;
  return post(c, { docType: type, docId: id, docNo: e.no, date: e.date, memo: e.memo, lines: e.lines, branch: e.branch, by: o.by }, { guard: o.guard });
}

export const voidDoc = (c: Db, type: string, id: number, o: Opts & { date?: string } = {}) => reverse(c, type, id, o);

// Every document ever saved, in time order, with its cancellation as a later event.
const HISTORY = `
  SELECT 'sale' AS t, id, created_at AS at, false AS v FROM sales UNION ALL SELECT 'sale', id, voided_at, true FROM sales WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'return', id, created_at, false FROM returns
  UNION ALL SELECT 'receipt', id, created_at, false FROM receipts UNION ALL SELECT 'receipt', id, voided_at, true FROM receipts WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'supplier_bill', id, created_at, false FROM supplier_bills UNION ALL SELECT 'supplier_bill', id, voided_at, true FROM supplier_bills WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'supplier_payment', id, created_at, false FROM supplier_payments UNION ALL SELECT 'supplier_payment', id, voided_at, true FROM supplier_payments WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'supplier_refund', id, created_at, false FROM supplier_refunds UNION ALL SELECT 'supplier_refund', id, voided_at, true FROM supplier_refunds WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'supplier_return', id, created_at, false FROM supplier_returns UNION ALL SELECT 'supplier_return', id, voided_at, true FROM supplier_returns WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'adjustment', id, created_at, false FROM adjustments
  UNION ALL SELECT 'expense', id, expense_date::timestamptz, false FROM expenses
  UNION ALL SELECT 'expense_pay', id, paid_at, false FROM expenses WHERE paid_at IS NOT NULL AND NOT paid_on_create
  UNION ALL SELECT 'expense', id, voided_at, true FROM expenses WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'customer_receipt', id, created_at, false FROM customer_receipts UNION ALL SELECT 'customer_receipt', id, voided_at, true FROM customer_receipts WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'customer_adjustment', id, created_at, false FROM customer_adjustments UNION ALL SELECT 'customer_adjustment', id, voided_at, true FROM customer_adjustments WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'loan_move', id, created_at, false FROM loan_moves UNION ALL SELECT 'loan_move', id, voided_at, true FROM loan_moves WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'other_income', id, created_at, false FROM other_income UNION ALL SELECT 'other_income', id, voided_at, true FROM other_income WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'transfer', id, created_at, false FROM transfers UNION ALL SELECT 'transfer', id, voided_at, true FROM transfers WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'vat_payment', id, created_at, false FROM vat_payments UNION ALL SELECT 'vat_payment', id, voided_at, true FROM vat_payments WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'owner', id, created_at, false FROM owner_entries UNION ALL SELECT 'owner', id, voided_at, true FROM owner_entries WHERE voided_at IS NOT NULL
  UNION ALL SELECT 'drawer_open', id, opened_at, false FROM drawer_sessions
  UNION ALL SELECT 'drawer_close', id, closed_at, false FROM drawer_sessions WHERE closed_at IS NOT NULL
  UNION ALL SELECT 'opening', id, confirmed_at, false FROM opening_balances
  UNION ALL SELECT 'year_close', id, created_at, false FROM year_closes
  UNION ALL SELECT 'points_expiry', id, created_at, false FROM point_expiries
  UNION ALL SELECT 'points_revalue', id, created_at, false FROM point_revalues
  ORDER BY at, v, id`;

// Rebuild the books from the documents (install on an existing shop, or sample data whose dates were moved).
export async function rebuildBooks(c: Db) {
  await c.query('TRUNCATE journal_lines, journal_entries RESTART IDENTITY');
  // Way 2 transfers (migration 003 adds the table; a new shop rebuilds before migrations run).
  const way2 = (await c.query(`SELECT to_regclass('stock_transfers') IS NOT NULL AS t`)).rows[0].t
    ? `UNION ALL SELECT 'stock_transfer', id, received_at, false FROM stock_transfers WHERE value IS NOT NULL` : '';
  const branchMoney = (await c.query(`SELECT to_regclass('branch_entries') IS NOT NULL AS t`)).rows[0].t
    ? `UNION ALL SELECT 'branch_entry', id, created_at, false FROM branch_entries` : '';
  const misses = (await c.query(`SELECT to_regclass('payment_misses') IS NOT NULL AS t`)).rows[0].t
    ? `UNION ALL SELECT 'payment_miss', id, created_at, false FROM payment_misses` : '';
  for (const h of (await c.query(HISTORY.replace('ORDER BY at', `${way2} ${branchMoney} ${misses}\n  ORDER BY at`))).rows) {
    if (!h.v) await postDoc(c, h.t, h.id, { guard: false });
    else for (const t of h.t === 'expense' ? ['expense', 'expense_pay'] : [h.t]) await voidDoc(c, t, h.id, { guard: false, date: day(h.at) });
  }
}

// Creates the accounting tables on a new or existing database; an existing shop's history is posted once.
export async function installAccounting(c: Db) {
  const had = (await c.query("SELECT to_regclass('public.journal_entries') AS t")).rows[0].t;
  // Books from before departments existed are posted again once, so past sales get their department.
  const tagged = had && (await c.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'journal_lines' AND column_name = 'dept_id'`)).rowCount;
  await c.query(fs.readFileSync(new URL('../../../database/schema/accounting.sql', import.meta.url), 'utf8'));
  await c.query(fs.readFileSync(new URL('../../../database/schema/customers.sql', import.meta.url), 'utf8')); // customer engine (points) tables
  await c.query(fs.readFileSync(new URL('../../../database/schema/offers.sql', import.meta.url), 'utf8'));   // offers engine tables
  if (!had || !tagged) {
    await c.query('BEGIN');
    try { await rebuildBooks(c); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK'); throw e; }
  }
}
