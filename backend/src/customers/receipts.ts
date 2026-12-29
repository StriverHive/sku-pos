// Customer payments (Credit and installments): by payment method at the till (cash into that drawer) or in the
// back office, or straight into an account (cheques, bank transfers). A split payment is one receipt per part,
// sharing group_no. Mobile payments can wait in "Payments to check" until ticked against the wallet's own app.
// Rules: Setup → Features → Customer payments. Tables: customer_receipts, sale_payments, payment_misses (migration 013).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, id, money } from '../core/util.js';
import { customerBalance, moneyAccount, tillCash } from '../accounting/engine.js';
import { postDoc, voidDoc } from '../accounting/postings.js';
import { mustTill } from '../core/till.js';
import { methodOf, methods, refsUnused } from '../sales/payments.js';
import { paymentRules } from '../settings/features.js';
import { approval, tillGuard } from '../sales/guard.js';
import { kistiPlans } from './kisti.js';

const text = (max: number) => z.string().trim().max(max).default('');
const body = z.object({
  customer_id: id,
  payments: z.array(z.object({ method_id: id, amount: money, reference: z.string().trim().max(40).default('') })).min(1).max(4).optional(),
  amount: money.optional(), account_id: id.optional(),   // straight into an account (cheque, bank transfer)
  reference: text(60), note: text(200), is_cheque: z.boolean().default(false),
  at_till: z.boolean().default(false),
  extra: z.enum(['advance', 'change']).optional(),      // the cashier's answer when the rule is "ask"
});

// The installment due next across the customer's running plans.
async function nextDue(c: Db, customerId: number) {
  const next = (await kistiPlans(c, customerId)).filter((p) => p.status !== 'done' && p.next)
    .map((p) => ({ plan_no: p.plan_no, n: p.next!.n, due_date: p.next!.due_date, left: Math.round((p.next!.amount - p.next!.paid) * 100) / 100 }))
    .sort((a, b) => a.due_date.localeCompare(b.due_date));
  return next[0] ?? null;
}

async function take(c: Db, b: z.infer<typeof body>, by: string) {
  (await c.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [b.customer_id])).rowCount || fail(404, 'Customer not found');
  const owes = Math.max(0, await customerBalance(c, b.customer_id));
  const rules = await paymentRules(c);
  const rows: Record<string, unknown>[] = [];
  let change = 0, cashIn: number | null = null;

  if (!b.payments) {
    // Straight into an account: the back office's way for cheques and transfers. More than owed is an advance.
    if (b.at_till) fail(400, 'Choose how the customer pays');
    if (!b.amount || !b.account_id) fail(400, 'Enter the amount and the account');
    const acc = await moneyAccount(c, b.account_id!);
    if (acc.money_type !== 'cash' && !b.reference) fail(400, 'Add the mobile wallet transaction ID, cheque or card slip number');
    if (b.is_cheque && acc.money_type !== 'bank') fail(400, 'A cheque goes into a bank account');
    if (rules?.unique_ref && acc.money_type !== 'cash' && !b.is_cheque) await refsUnused(c, [{ kind: acc.money_type, reference: b.reference }]);
    const no = await nextNo(c, 'RCV');
    rows.push((await c.query(`INSERT INTO customer_receipts (rcv_no, customer_id, amount, account_id, reference, note, prepared_by, is_cheque, group_no)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $1) RETURNING *`, [no, b.customer_id, b.amount, b.account_id, b.reference, b.note, by, b.is_cheque])).rows[0]);
  } else {
    if (b.at_till && !rules?.at_till) fail(409, 'Taking customer payments at the till is turned off (Setup → Features)');
    const till = b.at_till ? await mustTill(c) : null;
    const all = await methods(c);
    const parts = b.payments.map((p) => ({ m: methodOf(all, p.method_id), amount: cents(p.amount), reference: p.reference }));
    if (parts.some((p) => p.amount <= 0)) fail(400, 'Every payment needs an amount');
    for (const p of parts) if (p.m.ref_rule === 'required' && !p.reference) fail(400, `Enter the ${p.m.name} reference (transaction ID or slip no.)`);
    const total = parts.reduce((t, p) => t + p.amount, 0);
    const other = parts.reduce((t, p) => t + (p.m.kind === 'cash' ? 0 : p.amount), 0);
    const hasCash = parts.some((p) => p.m.kind === 'cash');
    if (hasCash) cashIn = parts.filter((p) => p.m.kind === 'cash').reduce((t, p) => t + p.amount, 0);
    // More than owed: kept as an advance, or the extra cash handed back. Only cash gives change.
    if (total > owes) {
      let mode = rules?.overpay ?? 'advance';
      if (mode === 'ask') mode = b.extra ?? fail(409, `That is ${((total - owes) / 100).toFixed(2)} more than owed. Keep it as an advance or give change?`, { overpay: total - owes });
      if (mode === 'change') {
        if (other > owes) fail(400, "bKash, card and bank can't pay more than is owed; only cash gives change");
        let left = change = total - owes;
        for (const p of parts) if (p.m.kind === 'cash' && left) { const off = Math.min(left, p.amount); p.amount -= off; left -= off; }
      }
    }
    const kept = parts.filter((p) => p.amount > 0);
    if (!kept.length) fail(400, 'Nothing is owed, so there is nothing to take');
    if (rules?.unique_ref) await refsUnused(c, kept.map((p) => ({ kind: p.m.kind, reference: p.reference })));
    let group: string | null = null;
    for (const p of kept) {
      const no = await nextNo(c, 'RCV');
      group ??= no;
      const account = p.m.kind === 'cash' ? await tillCash(c, till?.id) : p.m.account_id;
      const first = !rows.some((r) => r.cash_received !== null) && p.m.kind === 'cash';
      rows.push((await c.query(`INSERT INTO customer_receipts (rcv_no, customer_id, amount, account_id, reference, note, prepared_by, method_id, till_id, branch_id,
          group_no, cash_received, change_due, check_status)
        VALUES ($1, $2, $3 / 100.0, $4, $5, $6, $7, $8, $9, $10, $11, $12 / 100.0, $13 / 100.0, $14) RETURNING *`,
        [no, b.customer_id, p.amount, account, p.reference, b.note, by, p.m.id, till?.id ?? null, till?.branch_id ?? null, group,
          first ? cashIn : null, first ? change : null, rules?.check_mobile && p.m.kind === 'mobile' ? 'pending' : null])).rows[0]);
    }
  }
  for (const r of rows) await postDoc(c, 'customer_receipt', Number(r.id), { by });
  return {
    ...rows[0], // the first part's fields, as older callers read them
    receipts: rows, group_no: rows[0].group_no, amount: rows.reduce((t, r) => t + cents(Number(r.amount)), 0) / 100,
    cash_received: cashIn === null ? null : cashIn / 100, change: change / 100,
    owes_before: owes / 100, owes_after: (await customerBalance(c, b.customer_id)) / 100, next_due: await nextDue(c, b.customer_id),
  };
}

export function registerCustomerPayments(app: Express) {
  app.get('/api/customer-receipts', async (req, res) => {
    const cid = id.optional().parse(req.query.customer_id || undefined);
    res.json((await pool.query(`SELECT r.*, cu.name AS customer, a.name AS account, m.name AS method, t.name AS till
      FROM customer_receipts r JOIN customers cu ON cu.id = r.customer_id JOIN ledger_accounts a ON a.id = r.account_id
      LEFT JOIN payment_methods m ON m.id = r.method_id LEFT JOIN tills t ON t.id = r.till_id
      WHERE $1::bigint IS NULL OR r.customer_id = $1 ORDER BY r.id DESC LIMIT 200`, [cid ?? null])).rows);
  });

  app.post('/api/customer-receipts', async (req, res) => {
    const b = body.parse(req.body);
    res.status(201).json(await tx((c) => take(c, b, preparedBy(req))));
  });

  // Cancels a payment and every part paid with it; the customer owes it again. Manager approval as set in Rules.
  app.post('/api/customer-receipts/:id/void', async (req, res) => {
    const rid = id.parse(req.params.id);
    const b = z.object({ approval, reason: z.string().trim().max(200).default('') }).parse(req.body ?? {});
    await tx(async (c) => {
      const r = (await c.query('SELECT * FROM customer_receipts WHERE id = $1 AND voided_at IS NULL', [rid])).rows[0] ?? fail(409, 'Payment not found or already cancelled');
      const group = (await c.query('SELECT * FROM customer_receipts WHERE (id = $1 OR group_no = $2) AND voided_at IS NULL ORDER BY id', [rid, r.group_no ?? '-'])).rows;
      const value = group.reduce((t, x) => t + Number(x.amount), 0);
      await tillGuard(c, { action: 'void_payment', value, by: preparedBy(req), detail: b.reason, doc: { type: 'customer_receipt', id: rid, no: r.group_no ?? r.rcv_no }, approval: b.approval });
      for (const x of group) {
        await c.query('UPDATE customer_receipts SET voided_at = now() WHERE id = $1', [x.id]);
        await voidDoc(c, 'customer_receipt', Number(x.id), { by: preparedBy(req) });
      }
    });
    res.status(204).end();
  });

  // ---------- payments to check (mobile wallets) ----------
  app.get('/api/payment-checks', async (req, res) => {
    const status = z.enum(['pending', 'ok', 'missing']).default('pending').parse(req.query.status || undefined);
    res.json((await pool.query(`
      SELECT 'sale' AS kind, p.id, s.invoice_no AS doc_no, m.name AS method, p.amount, p.reference, s.created_at, s.prepared_by,
        cu.name AS customer, t.name AS till, p.checked_by, p.checked_at
      FROM sale_payments p JOIN sales s ON s.id = p.sale_id JOIN payment_methods m ON m.id = p.method_id
        LEFT JOIN customers cu ON cu.id = s.customer_id LEFT JOIN tills t ON t.id = s.till_id
      WHERE p.check_status = $1 AND s.voided_at IS NULL
      UNION ALL
      SELECT 'receipt', r.id, r.rcv_no, m.name, r.amount, r.reference, r.created_at, r.prepared_by, cu.name, t.name, r.checked_by, r.checked_at
      FROM customer_receipts r JOIN customers cu ON cu.id = r.customer_id LEFT JOIN payment_methods m ON m.id = r.method_id LEFT JOIN tills t ON t.id = r.till_id
      WHERE r.check_status = $1 AND ($1 = 'missing' OR r.voided_at IS NULL)
      ORDER BY created_at DESC LIMIT 300`, [status])).rows);
  });

  // Seen in the wallet's app (ok), or not there (missing): a customer payment is cancelled, so they owe it again;
  // a bill's payment moves to the customer's Credit, or is the counter's shortage for a walk-in customer.
  app.post('/api/payment-checks', async (req, res) => {
    const b = z.object({ kind: z.enum(['sale', 'receipt']), id, ok: z.boolean(), note: z.string().trim().max(200).default('') }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      if (b.kind === 'receipt') {
        const r = (await c.query(`UPDATE customer_receipts SET check_status = $2, checked_by = $3, checked_at = now()
          WHERE id = $1 AND check_status = 'pending' AND voided_at IS NULL RETURNING *`, [b.id, b.ok ? 'ok' : 'missing', by])).rows[0] ?? fail(409, 'Already checked');
        if (!b.ok) {
          await c.query('UPDATE customer_receipts SET voided_at = now() WHERE id = $1', [r.id]);
          await voidDoc(c, 'customer_receipt', Number(r.id), { by });
        }
        return { result: b.ok ? 'ok' : 'The payment is cancelled; the customer owes it again' };
      }
      const p = (await c.query(`UPDATE sale_payments p SET check_status = $2, checked_by = $3, checked_at = now() FROM sales s, payment_methods m
        WHERE p.id = $1 AND s.id = p.sale_id AND m.id = p.method_id AND p.check_status = 'pending' AND s.voided_at IS NULL
        RETURNING p.*, s.customer_id, s.branch_id, s.invoice_no, m.account_id`, [b.id, b.ok ? 'ok' : 'missing', by])).rows[0] ?? fail(409, 'Already checked');
      if (b.ok) return { result: 'ok' };
      const no = await nextNo(c, 'MIS');
      const m = (await c.query(`INSERT INTO payment_misses (miss_no, sale_payment_id, amount, account_id, customer_id, branch_id, note, prepared_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, [no, p.id, p.amount, p.account_id, p.customer_id, p.branch_id, b.note || `Not received: ${p.invoice_no}`, by])).rows[0];
      await postDoc(c, 'payment_miss', Number(m.id), { by });
      return { result: p.customer_id ? "Moved to the customer's Credit" : "Counted as the counter's shortage" };
    });
    res.json(out);
  });
}
