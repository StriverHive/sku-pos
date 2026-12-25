// Money with suppliers: bills (what they charge), payments (what we paid), returns (goods sent back → debit note).
// What we owe a supplier = bills + refunds they gave back − payments − debit notes. Below zero, the supplier holds
// our money (an advance, or credit from returns); it is used up by the next bills, or they give it back as a refund.
// Payments and debit notes clear the oldest bills first.
import type { Express } from 'express';
import { postDoc, voidDoc } from '../accounting/postings.js';
import { moneyAccount } from '../accounting/engine.js';
import { z } from 'zod';
import { pool, tx, shopToday } from '../core/db.js';
import { type Db, loadUnits, moveStock, nextNo, preparedBy, reverseDoc, storeOf } from '../inventory/stock.js';
import { cents, fail, fmtMoney, id, money } from '../core/util.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');

// A receipt's value at the agreed price: order price where there was an order, else the cost typed in.
const RECEIPT_VALUE = `COALESCE((SELECT sum(COALESCE(pl.unit_price, l.unit_cost, 0) * l.quantity) FROM receipt_lines l
  LEFT JOIN purchase_order_lines pl ON pl.id = l.po_line_id WHERE l.receipt_id = r.id), 0)`;

const BALANCE = (s: string) => `(
  COALESCE((SELECT sum(amount) FROM supplier_bills WHERE supplier_id = ${s}.id AND voided_at IS NULL), 0)
  - COALESCE((SELECT sum(amount) FROM supplier_payments WHERE supplier_id = ${s}.id AND voided_at IS NULL), 0)
  - COALESCE((SELECT sum(amount) FROM supplier_returns WHERE supplier_id = ${s}.id AND voided_at IS NULL), 0)
  + COALESCE((SELECT sum(amount) FROM supplier_refunds WHERE supplier_id = ${s}.id AND voided_at IS NULL), 0))`;
const balanceOf = async (c: Db, sid: number) => cents((await c.query(`SELECT ${BALANCE('s')} AS b FROM suppliers s WHERE s.id = $1`, [sid])).rows[0].b);
const METHOD = z.enum(['cash', 'bank', 'mobile', 'cheque']);

// Marks each bill paid / part paid / unpaid by spending payments + debit notes on the oldest bills first.
// ponytail: computed on every read, O(bills) per supplier; store allocations if suppliers reach thousands of bills.
async function billsWithPaid(c: Db, supplierId: number | null) {
  const bills = (await c.query(`SELECT b.*, s.name AS supplier,
      (SELECT json_agg(json_build_object('id', r.id, 'grn_no', r.grn_no) ORDER BY r.id) FROM receipts r WHERE r.supplier_bill_id = b.id) AS receipts
    FROM supplier_bills b JOIN suppliers s ON s.id = b.supplier_id
    WHERE b.voided_at IS NULL AND ($1::bigint IS NULL OR b.supplier_id = $1) ORDER BY b.bill_date, b.id`, [supplierId])).rows;
  const credit = new Map<number, number>((await c.query(`
    SELECT s.id, COALESCE((SELECT sum(amount) FROM supplier_payments p WHERE p.supplier_id = s.id AND p.voided_at IS NULL), 0)
               + COALESCE((SELECT sum(amount) FROM supplier_returns x WHERE x.supplier_id = s.id AND x.voided_at IS NULL), 0)
               - COALESCE((SELECT sum(amount) FROM supplier_refunds f WHERE f.supplier_id = s.id AND f.voided_at IS NULL), 0) AS credit
    FROM suppliers s`)).rows.map((r) => [Number(r.id), cents(r.credit)]));
  const today = shopToday();
  return bills.map((b) => {
    const left = credit.get(Number(b.supplier_id)) ?? 0;
    const paid = Math.min(left, cents(b.amount));
    credit.set(Number(b.supplier_id), left - paid);
    const due = cents(b.amount) - paid;
    const dueDate = new Date(b.due_date).toLocaleDateString('en-CA');
    return { ...b, paid: paid / 100, due: due / 100, status: due === 0 ? 'paid' : paid > 0 ? 'part' : 'unpaid', overdue: due > 0 && dueDate < today };
  });
}

const supplierOf = async (c: Db, sid: number) =>
  (await c.query('SELECT * FROM suppliers WHERE id = $1', [sid])).rows[0] ?? fail(404, 'Supplier not found');

export function registerPayables(app: Express) {
  // Suppliers with what we owe them.
  app.get('/api/payables', async (_req, res) => {
    const rows = (await pool.query(`SELECT s.*, ${BALANCE('s')} AS balance,
        (SELECT max(r.created_at) FROM receipts r WHERE r.supplier_id = s.id) AS last_delivery,
        (SELECT count(*)::int FROM receipts r WHERE r.supplier_id = s.id AND r.voided_at IS NULL AND r.supplier_bill_id IS NULL) AS unbilled
      FROM suppliers s ORDER BY s.name`)).rows;
    const bills = await billsWithPaid(pool, null);
    res.json(rows.map((s) => ({ ...s, owed: Math.max(0, s.balance), advance: Math.max(0, -s.balance), overdue: bills.filter((b) => b.supplier_id === s.id && b.overdue).reduce((t, b) => t + b.due, 0) })));
  });

  // Deliveries from this supplier that no bill covers yet, with their value at order prices.
  app.get('/api/suppliers/:id/unbilled', async (req, res) => {
    res.json((await pool.query(`
      SELECT r.id, r.grn_no, r.bill_no AS challan, r.created_at, o.po_no, o.is_quick, ${RECEIPT_VALUE} AS value,
        (SELECT json_agg(json_build_object('name', p.name, 'sku', v.sku, 'unit', u.name, 'received', l.quantity, 'rejected', l.rejected_qty,
            'ordered', pl.quantity, 'order_price', pl.unit_price, 'unit_cost', l.unit_cost) ORDER BY l.id)
          FROM receipt_lines l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
          JOIN variant_units vu ON vu.id = l.variant_unit_id JOIN units u ON u.id = vu.unit_id
          LEFT JOIN purchase_order_lines pl ON pl.id = l.po_line_id WHERE l.receipt_id = r.id) AS lines
      FROM receipts r LEFT JOIN purchase_orders o ON o.id = r.po_id
      WHERE r.supplier_id = $1 AND r.voided_at IS NULL AND r.supplier_bill_id IS NULL ORDER BY r.id`, [id.parse(req.params.id)])).rows);
  });

  app.get('/api/supplier-bills', async (req, res) => {
    const sid = req.query.supplier_id ? id.parse(req.query.supplier_id) : null;
    const st = z.enum(['open', 'all']).default('open').parse(req.query.status);
    const bills = (await billsWithPaid(pool, sid)).reverse();
    res.json(st === 'open' ? bills.filter((b) => b.status !== 'paid') : bills);
  });

  // Enter a supplier's bill. If the amount differs from what was received at order prices, the user must say yes.
  app.post('/api/supplier-bills', async (req, res) => {
    const b = z.object({
      supplier_id: id, supplier_ref: z.string().trim().max(50).default(''), bill_date: date, due_date: date,
      amount: money.refine((n) => n > 0, 'Amount must be more than 0'), input_vat: money.default(0), receipt_ids: z.array(id).min(1, 'Pick at least one delivery'),
      note: z.string().trim().max(300).default(''), confirm_diff: z.boolean().default(false),
    }).parse(req.body);
    if (b.due_date < b.bill_date) fail(400, 'Due date cannot be before the bill date');
    if (b.input_vat >= b.amount) fail(400, 'The VAT must be less than the bill amount');
    const by = preparedBy(req);
    const bill = await tx(async (c) => {
      await supplierOf(c, b.supplier_id);
      const recs = (await c.query(`SELECT r.*, ${RECEIPT_VALUE} AS value FROM receipts r WHERE r.id = ANY($1) FOR UPDATE`, [b.receipt_ids])).rows;
      if (recs.length !== new Set(b.receipt_ids).size) fail(404, 'A delivery was not found');
      for (const r of recs) {
        if (Number(r.supplier_id) !== b.supplier_id) fail(400, `${r.grn_no} is from another supplier`);
        if (r.voided_at) fail(409, `${r.grn_no} was cancelled`);
        if (r.supplier_bill_id) fail(409, `${r.grn_no} is already on a bill`);
      }
      const expected = recs.reduce((t, r) => t + cents(r.value), 0);
      const diff = cents(b.amount) - cents(b.input_vat) - expected; // goods were received at prices without VAT
      if (diff !== 0 && !b.confirm_diff)
        fail(409, `The bill is ${fmtMoney(Math.abs(diff) / 100)} ${diff > 0 ? 'more' : 'less'} than the goods received at order prices`,
          { diff: diff / 100, expected: expected / 100, confirm: true });
      if (diff !== 0 && !b.note) fail(400, 'Write a note explaining the difference (e.g. "price went up, agreed by phone")');
      const no = await nextNo(c, 'BILL');
      const row = (await c.query(`INSERT INTO supplier_bills (bill_no, supplier_id, supplier_ref, bill_date, due_date, amount, expected, note, prepared_by, input_vat)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [no, b.supplier_id, b.supplier_ref, b.bill_date, b.due_date, b.amount, expected / 100, b.note, by, b.input_vat])).rows[0];
      await c.query('UPDATE receipts SET supplier_bill_id = $1 WHERE id = ANY($2)', [row.id, b.receipt_ids]);
      await postDoc(c, 'supplier_bill', row.id, { by });
      return row;
    });
    res.status(201).json(bill);
  });

  // Cancel a bill entered by mistake: its deliveries become unbilled again.
  app.post('/api/supplier-bills/:id/void', async (req, res) => {
    const bid = id.parse(req.params.id);
    await tx(async (c) => {
      const b = (await c.query('UPDATE supplier_bills SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING *', [bid])).rows[0]
        ?? fail(409, 'Bill not found or already cancelled');
      await c.query('UPDATE receipts SET supplier_bill_id = NULL WHERE supplier_bill_id = $1', [b.id]);
      await voidDoc(c, 'supplier_bill', b.id, { by: preparedBy(req) });
    }); // money already paid on it stays with the supplier as an advance
    res.status(204).end();
  });

  app.post('/api/supplier-payments', async (req, res) => {
    const b = z.object({
      supplier_id: id, amount: money.refine((n) => n > 0, 'Amount must be more than 0'),
      method: METHOD, reference: z.string().trim().max(60).default(''), note: z.string().trim().max(200).default(''), po_id: id.nullish(),
      account_id: id.nullish(), // paid from (drawer, safe, bank …); default follows the method
    }).parse(req.body);
    const by = preparedBy(req);
    const pay = await tx(async (c) => {
      await supplierOf(c, b.supplier_id);
      if (b.method !== 'cash' && !b.reference) fail(400, 'Add the cheque number, bank or mobile wallet transaction ID');
      if (b.po_id) {
        const po = (await c.query('SELECT supplier_id, po_no, status FROM purchase_orders WHERE id = $1', [b.po_id])).rows[0] ?? fail(404, 'Purchase order not found');
        if (Number(po.supplier_id) !== b.supplier_id) fail(400, `${po.po_no} is for another supplier`);
        if (po.status === 'cancelled') fail(409, `${po.po_no} was cancelled`);
      }
      // More than owed is allowed: the rest stays with the supplier as an advance for the next bills.
      if (b.account_id) await moneyAccount(c, b.account_id);
      const no = await nextNo(c, 'PAY');
      const p = (await c.query(`INSERT INTO supplier_payments (pay_no, supplier_id, amount, method, reference, note, po_id, prepared_by, account_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`, [no, b.supplier_id, b.amount, b.method, b.reference, b.note, b.po_id ?? null, by, b.account_id ?? null])).rows[0];
      await postDoc(c, 'supplier_payment', p.id, { by });
      return p;
    });
    res.status(201).json(pay);
  });

  app.post('/api/supplier-payments/:id/void', async (req, res) => {
    const pid = id.parse(req.params.id);
    await tx(async (c) => {
      const r = await c.query('UPDATE supplier_payments SET voided_at = now() WHERE id = $1 AND voided_at IS NULL', [pid]);
      if (!r.rowCount) fail(409, 'Payment not found or already cancelled');
      await voidDoc(c, 'supplier_payment', pid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });

  // The supplier gives back money they hold for us (an advance or credit from returns).
  app.post('/api/supplier-refunds', async (req, res) => {
    const b = z.object({
      supplier_id: id, amount: money.refine((n) => n > 0, 'Amount must be more than 0'),
      method: METHOD, reference: z.string().trim().max(60).default(''), note: z.string().trim().max(200).default(''), account_id: id.nullish(),
    }).parse(req.body);
    const by = preparedBy(req);
    const rf = await tx(async (c) => {
      await c.query('SELECT 1 FROM suppliers WHERE id = $1 FOR UPDATE', [b.supplier_id]); // one refund per supplier at a time
      await supplierOf(c, b.supplier_id);
      const held = -(await balanceOf(c, b.supplier_id));
      if (cents(b.amount) > held) fail(400, held > 0 ? `The supplier holds only ${fmtMoney(held / 100)} of yours` : 'The supplier holds no money of yours');
      if (b.account_id) await moneyAccount(c, b.account_id);
      const no = await nextNo(c, 'RF');
      const r = (await c.query(`INSERT INTO supplier_refunds (rf_no, supplier_id, amount, method, reference, note, prepared_by, account_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [no, b.supplier_id, b.amount, b.method, b.reference, b.note, by, b.account_id ?? null])).rows[0];
      await postDoc(c, 'supplier_refund', r.id, { by });
      return r;
    });
    res.status(201).json(rf);
  });

  app.post('/api/supplier-refunds/:id/void', async (req, res) => {
    const fid = id.parse(req.params.id);
    await tx(async (c) => {
      const r = await c.query('UPDATE supplier_refunds SET voided_at = now() WHERE id = $1 AND voided_at IS NULL', [fid]);
      if (!r.rowCount) fail(409, 'Refund not found or already cancelled');
      await voidDoc(c, 'supplier_refund', fid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });

  // Return to supplier: takes the goods out of stock and writes a debit note that lowers what we owe.
  app.post('/api/supplier-returns', async (req, res) => {
    const b = z.object({
      supplier_id: id, reason: z.string().trim().min(1, 'Choose a reason').max(100), note: z.string().trim().max(200).default(''), warehouse_id: id.nullish(),
      lines: z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive(), unit_price: money, batch_id: id.nullish() })).min(1, 'Add at least one item'),
    }).parse(req.body);
    const by = preparedBy(req);
    const dn = await tx(async (c) => {
      await supplierOf(c, b.supplier_id);
      const units = await loadUnits(c, b.lines.map((l) => l.variant_unit_id));
      const amount = b.lines.reduce((t, l) => t + cents(l.unit_price) * l.quantity, 0);
      // Worth more than we owe is fine: the rest is credit with the supplier (use it on the next bill, or take a refund).
      const no = await nextNo(c, 'DN');
      const fromBatch = !b.warehouse_id && b.lines.find((l) => l.batch_id)?.batch_id; // Expiry page: the batch says where it is
      const wh = fromBatch ? (await c.query('SELECT warehouse_id FROM batches WHERE id = $1', [fromBatch])).rows[0]?.warehouse_id ?? await storeOf(c) : await storeOf(c, b.warehouse_id);
      const row = (await c.query(`INSERT INTO supplier_returns (dn_no, supplier_id, reason, note, amount, prepared_by, warehouse_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`, [no, b.supplier_id, b.reason, b.note, amount / 100, by, wh])).rows[0];
      for (const l of b.lines) {
        const u = units.get(l.variant_unit_id) ?? fail(400, `Unknown unit ${l.variant_unit_id}`);
        await c.query(`INSERT INTO supplier_return_lines (return_id, variant_unit_id, variant_id, quantity, base_quantity, unit_price)
          VALUES ($1, $2, $3, $4, $5, $6)`, [row.id, l.variant_unit_id, u.variant_id, l.quantity, l.quantity * u.quantity, l.unit_price]);
        // Leaves at the average cost, so the cost of what stays is unchanged. From the chosen batch, else the one expiring first.
        await moveStock(c, { variantId: u.variant_id, change: -l.quantity * u.quantity, reason: 'supplier_return', doc: { type: 'supplier_return', id: row.id, no }, by,
          batchId: l.batch_id ?? null, expired: 'first', warehouseId: wh });
      }
      await postDoc(c, 'supplier_return', row.id, { by });
      return row;
    });
    res.status(201).json(dn);
  });

  // Cancel a debit note (entered by mistake, or the supplier refused the goods): the goods come back into stock
  // at the cost they left at, and the credit is removed. The stock history keeps both lines.
  app.post('/api/supplier-returns/:id/void', async (req, res) => {
    const rid = id.parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(1, 'Give a reason').max(100) }).parse(req.body);
    const by = preparedBy(req);
    await tx(async (c) => {
      const sid = (await c.query('SELECT supplier_id FROM supplier_returns WHERE id = $1', [rid])).rows[0]?.supplier_id ?? fail(404, 'Debit note not found');
      await c.query('SELECT 1 FROM suppliers WHERE id = $1 FOR UPDATE', [sid]);
      const before = await balanceOf(c, sid);
      const dn = (await c.query('UPDATE supplier_returns SET voided_at = now(), void_reason = $2 WHERE id = $1 AND voided_at IS NULL RETURNING *', [rid, reason])).rows[0]
        ?? fail(409, 'Debit note not found or already cancelled');
      await reverseDoc(c, { docType: 'supplier_return', docId: rid, from: 'supplier_return', reason: 'supplier_return_void', no: dn.dn_no, by });
      await voidDoc(c, 'supplier_return', rid, { by });
      // If they already gave cash back for this credit, cancelling it would leave that refund unexplained.
      const refunded = (await c.query('SELECT 1 FROM supplier_refunds WHERE supplier_id = $1 AND voided_at IS NULL LIMIT 1', [sid])).rowCount;
      if (refunded && before <= 0 && (await balanceOf(c, sid)) > 0)
        fail(409, 'The supplier already gave cash back using this credit. Cancel that refund first, then this debit note');
    });
    res.status(204).end();
  });

  app.get('/api/supplier-returns', async (_req, res) => {
    res.json((await pool.query(`
      SELECT x.*, s.name AS supplier, s.phone AS supplier_phone, s.address AS supplier_address,
        (SELECT json_agg(json_build_object('name', p.name, 'sku', v.sku, 'unit', u.name, 'quantity', l.quantity, 'unit_price', l.unit_price,
            'batches', (SELECT string_agg(b.batch_no || COALESCE(' exp ' || to_char(b.expiry_date, 'DD Mon YYYY'), ''), ', ') FROM stock_movements m JOIN batches b ON b.id = m.batch_id
              WHERE m.doc_type = 'supplier_return' AND m.doc_id = x.id AND m.reason = 'supplier_return' AND m.variant_id = l.variant_id)) ORDER BY l.id)
          FROM supplier_return_lines l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
          JOIN variant_units vu ON vu.id = l.variant_unit_id JOIN units u ON u.id = vu.unit_id WHERE l.return_id = x.id) AS lines
      FROM supplier_returns x JOIN suppliers s ON s.id = x.supplier_id ORDER BY x.id DESC LIMIT 200`)).rows);
  });

  // Statement: every bill, payment and debit note in date order, with what was owed after each.
  app.get('/api/suppliers/:id/statement', async (req, res) => {
    const sid = id.parse(req.params.id);
    const supplier = await supplierOf(pool, sid);
    const rows = (await pool.query(`
      SELECT * FROM (
        SELECT 'bill' AS kind, id, bill_no AS no, supplier_ref AS ref, created_at AS at, bill_date::text AS day, due_date::text AS due, amount AS charge, 0::numeric AS paid, note, voided_at
          FROM supplier_bills WHERE supplier_id = $1
        UNION ALL
        SELECT 'payment', id, pay_no, method || CASE WHEN reference <> '' THEN ' · ' || reference ELSE '' END, created_at, created_at::date::text, NULL, 0, amount, note, voided_at
          FROM supplier_payments WHERE supplier_id = $1
        UNION ALL
        SELECT 'return', id, dn_no, reason, created_at, created_at::date::text, NULL, 0, amount,
               CASE WHEN voided_at IS NULL THEN note ELSE 'Cancelled: ' || void_reason END, voided_at
          FROM supplier_returns WHERE supplier_id = $1
        UNION ALL
        SELECT 'refund', id, rf_no, method || CASE WHEN reference <> '' THEN ' · ' || reference ELSE '' END, created_at, created_at::date::text, NULL, amount, 0, note, voided_at
          FROM supplier_refunds WHERE supplier_id = $1
      ) t ORDER BY day, at, no`, [sid])).rows;
    let bal = 0;
    const lines = rows.map((r) => { if (!r.voided_at) bal += cents(r.charge) - cents(r.paid); return { ...r, balance: bal / 100 }; });
    const bills = await billsWithPaid(pool, sid);
    res.json({ supplier, lines, balance: bal / 100, overdue: bills.filter((b) => b.overdue).reduce((t, b) => t + b.due, 0), bills });
  });
}
