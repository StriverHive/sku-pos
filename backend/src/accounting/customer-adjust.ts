import { fmtMoney } from '../core/util.js';
// B8: write off what a customer will never pay (bad debt), or give a credit note (money off, no goods back).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { nextNo, preparedBy } from '../inventory/stock.js';
import { fail, id, money } from '../core/util.js';
import { customerBalance } from './engine.js';
import { postDoc, voidDoc } from './postings.js';

const reason = z.string().trim().min(3, 'Write the reason').max(200);
const tk = (paisa: number) => fmtMoney(paisa / 100);

export function registerCustomerAdjustments(app: Express) {
  app.get('/api/customer-adjustments', async (req, res) => {
    const cid = id.parse(req.query.customer_id);
    res.json((await pool.query(`SELECT * FROM customer_adjustments WHERE customer_id = $1 ORDER BY id DESC`, [cid])).rows);
  });

  app.post('/api/customer-adjustments', async (req, res) => {
    const b = z.object({ customer_id: id, kind: z.enum(['writeoff', 'credit']), amount: money.refine((n) => n > 0, 'Amount must be more than 0'), reason }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      await c.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [b.customer_id]).then((r) => r.rowCount || fail(404, 'Customer not found'));
      const owes = await customerBalance(c, b.customer_id);
      // Only debt can be written off; a credit note may go past it and becomes an advance for their next purchase.
      if (b.kind === 'writeoff' && Math.round(b.amount * 100) > owes) fail(400, owes > 0 ? `They owe only ${tk(owes)}` : 'This customer owes nothing');
      const no = await nextNo(c, b.kind === 'writeoff' ? 'WO' : 'CN');
      const a = (await c.query(`INSERT INTO customer_adjustments (adj_no, kind, customer_id, amount, reason, prepared_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [no, b.kind, b.customer_id, b.amount, b.reason, by])).rows[0];
      await postDoc(c, 'customer_adjustment', a.id, { by });
      return { ...a, owes_after: (await customerBalance(c, b.customer_id)) / 100 };
    });
    res.status(201).json(out);
  });

  // Cancelling puts the amount back on what the customer owes (e.g. they paid after all).
  app.post('/api/customer-adjustments/:id/void', async (req, res) => {
    const aid = id.parse(req.params.id);
    const { reason: why } = z.object({ reason }).parse(req.body);
    await tx(async (c) => {
      (await c.query('UPDATE customer_adjustments SET voided_at = now(), void_reason = $2 WHERE id = $1 AND voided_at IS NULL RETURNING id', [aid, why])).rows[0]
        ?? fail(409, 'Not found or already cancelled');
      await voidDoc(c, 'customer_adjustment', aid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });
}
