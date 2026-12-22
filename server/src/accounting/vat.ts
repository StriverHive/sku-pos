// B7: VAT summary. All VAT sits in 2300 "VAT to pay": sales add to it, supplier bills with input VAT take from it,
// and a VAT payment to the government (treasury challan) empties it.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { nextNo, preparedBy } from '../inventory/stock.js';
import { fail, id, money } from '../core/util.js';
import { moneyAccount } from './engine.js';
import { postDoc, voidDoc } from './postings.js';

const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use a month like 2026-12');
const r2 = (n: unknown) => Math.round(Number(n ?? 0) * 100) / 100;

export function registerVat(app: Express) {
  // One row per month: VAT on sales (less returns), VAT on purchases, VAT paid for that month, and what is still due.
  app.get('/api/vat', async (req, res) => {
    const now = (await pool.query(`SELECT to_char(current_date, 'YYYY-MM') AS t, to_char(current_date - interval '11 months', 'YYYY-MM') AS f`)).rows[0];
    const q = z.object({ from: month.default(now.f), to: month.default(now.t) }).parse(req.query);
    if (q.to < q.from) fail(400, 'The end month is before the start month');
    const rows = (await pool.query(`
      WITH months AS (SELECT generate_series(($1 || '-01')::date, ($2 || '-01')::date, interval '1 month')::date AS m),
      books AS (
        SELECT date_trunc('month', e.entry_date)::date AS m,
          sum(CASE WHEN e.doc_type IN ('sale', 'return') THEN l.credit - l.debit ELSE 0 END) AS output,
          sum(CASE WHEN e.doc_type = 'supplier_bill' THEN l.debit - l.credit ELSE 0 END) AS input
        FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE a.code = '2300' GROUP BY 1),
      paid AS (SELECT period AS m, sum(amount) AS paid FROM vat_payments WHERE voided_at IS NULL GROUP BY 1)
      SELECT to_char(months.m, 'YYYY-MM') AS month, COALESCE(b.output, 0) AS output, COALESCE(b.input, 0) AS input, COALESCE(p.paid, 0) AS paid
      FROM months LEFT JOIN books b ON b.m = months.m LEFT JOIN paid p ON p.m = months.m ORDER BY months.m`, [q.from, q.to])).rows
      .map((r) => {
        const output = r2(r.output), input = r2(r.input), paid = r2(r.paid);
        return { month: r.month as string, output, input, net: r2(output - input), paid, due: r2(output - input - paid) };
      });
    const owed = (await pool.query(`SELECT COALESCE(sum(l.credit - l.debit), 0) AS v FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE a.code = '2300'`)).rows[0].v;
    const acc = (await pool.query(`SELECT id FROM ledger_accounts WHERE code = '2300'`)).rows[0].id;
    const rate = (await pool.query(`SELECT vat_percent FROM shop_settings`)).rows[0].vat_percent;
    res.json({ from: q.from, to: q.to, rows, owed_now: r2(owed), account_id: acc, vat_percent: Number(rate) });
  });

  app.get('/api/vat-payments', async (_req, res) => {
    res.json((await pool.query(`SELECT v.*, to_char(v.period, 'YYYY-MM') AS period, a.name AS account FROM vat_payments v
      JOIN ledger_accounts a ON a.id = v.account_id ORDER BY v.id DESC LIMIT 100`)).rows);
  });

  app.post('/api/vat-payments', async (req, res) => {
    const b = z.object({
      period: month, amount: money.refine((n) => n > 0, 'Amount must be more than 0'), account_id: id,
      challan: z.string().trim().max(50).default(''), note: z.string().trim().max(200).default(''),
    }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      await moneyAccount(c, b.account_id);
      if ((await c.query(`SELECT ($1 || '-01')::date > current_date AS future`, [b.period])).rows[0].future) fail(400, 'That month has not started yet');
      const no = await nextNo(c, 'VAT');
      const p = (await c.query(`INSERT INTO vat_payments (pay_no, period, amount, account_id, challan, note, prepared_by)
        VALUES ($1, ($2 || '-01')::date, $3, $4, $5, $6, $7) RETURNING *`, [no, b.period, b.amount, b.account_id, b.challan, b.note, by])).rows[0];
      await postDoc(c, 'vat_payment', p.id, { by });
      return p;
    });
    res.status(201).json(out);
  });

  app.post('/api/vat-payments/:id/void', async (req, res) => {
    const pid = id.parse(req.params.id);
    await tx(async (c) => {
      (await c.query('UPDATE vat_payments SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id', [pid])).rows[0]
        ?? fail(409, 'Payment not found or already cancelled');
      await voidDoc(c, 'vat_payment', pid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });
}
