import { fmtMoney } from '../core/util.js';
// B5: match bank / bKash / card machine statements with the books, and follow cheques until they clear or bounce.
// Read-only towards the books except a bounce, which cancels its payment through voidDoc (a normal reversal).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, id, money } from '../core/util.js';
import { balance, moneyAccount } from './engine.js';
import { voidDoc } from './postings.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');
const tk = (paisa: number) => fmtMoney(paisa / 100);
type Key = { doc_type: string; doc_id: number; reversal: boolean };
const keyOf = (k: Key) => `${k.doc_type}:${k.doc_id}:${k.reversal}`;

// One row per document entry on this account (amount in paisa, + money in / − money out).
const ENTRIES = `
  SELECT g.*, EXISTS (SELECT 1 FROM recon_marks m WHERE m.account_id = $1 AND m.doc_type = g.doc_type AND m.doc_id = g.doc_id
      AND m.reversal = g.reversal) AS cleared
  FROM (
    SELECT e.doc_type, e.doc_id, (e.reverses_id IS NOT NULL) AS reversal, min(e.entry_date)::text AS entry_date,
      max(e.doc_no) AS doc_no, max(e.memo) AS memo, round(sum(l.debit - l.credit) * 100)::bigint AS amount, min(e.id) AS first_id
    FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
    WHERE l.account_id = $1 AND e.entry_date <= $2
    GROUP BY e.doc_type, e.doc_id, (e.reverses_id IS NOT NULL)
    HAVING sum(l.debit - l.credit) <> 0
  ) g ORDER BY g.entry_date, g.first_id`;

async function state(c: Db, accountId: number, upTo: string) {
  const account = await moneyAccount(c, accountId);
  if (account.money_type === 'cash') fail(400, 'Cash is checked by counting it (Today\'s cash), not with a statement');
  const rows = (await c.query(ENTRIES, [accountId, upTo])).rows as (Key & { entry_date: string; doc_no: string; memo: string; amount: number; cleared: boolean })[];
  const cleared = (await c.query(`SELECT COALESCE(round(sum(l.debit - l.credit) * 100), 0)::bigint AS p FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
    JOIN recon_marks m ON m.account_id = l.account_id AND m.doc_type = e.doc_type AND m.doc_id = e.doc_id AND m.reversal = (e.reverses_id IS NOT NULL)
    WHERE l.account_id = $1`, [accountId])).rows[0].p as number;
  // A cancelled document whose original and reversal are both unticked nets to zero: it never reached the bank.
  const open = rows.filter((r) => !r.cleared);
  const keys = new Set(open.map(keyOf));
  const lines = open.filter((r) => !keys.has(keyOf({ ...r, reversal: !r.reversal })));
  const last = (await c.query(`SELECT * FROM reconciliations WHERE account_id = $1 AND undone_at IS NULL ORDER BY statement_date DESC, id DESC LIMIT 1`, [accountId])).rows[0] ?? null;
  return { account, upTo, last, cleared, book: await balance(c, { accountId }), lines };
}

const DOCS = { supplier_payment: 'supplier_payments', customer_receipt: 'customer_receipts' } as const;

export function registerReconcile(app: Express) {
  app.get('/api/reconcile/:id', async (req, res) => {
    const upTo = date.optional().parse(req.query.to) ?? (await pool.query('SELECT current_date::text AS d')).rows[0].d;
    const s = await state(pool, id.parse(req.params.id), upTo);
    const p = (n: number) => n / 100;
    res.json({ ...s, cleared: p(s.cleared), book: p(s.book), lines: s.lines.map((l) => ({ ...l, amount: p(l.amount) })) });
  });

  app.get('/api/reconciliations', async (req, res) => {
    const acc = id.optional().parse(req.query.account_id);
    res.json((await pool.query(`SELECT r.*, a.name AS account FROM reconciliations r JOIN ledger_accounts a ON a.id = r.account_id
      WHERE ($1::bigint IS NULL OR r.account_id = $1) ORDER BY r.id DESC LIMIT 100`, [acc ?? null])).rows);
  });

  app.post('/api/reconciliations', async (req, res) => {
    const b = z.object({
      account_id: id, statement_date: date, statement_balance: money.or(z.number()),
      keys: z.array(z.object({ doc_type: z.string().max(30), doc_id: id, reversal: z.boolean() })).max(5000),
    }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      await c.query('SELECT 1 FROM ledger_accounts WHERE id = $1 FOR UPDATE', [b.account_id]);
      const today = (await c.query('SELECT current_date::text AS d')).rows[0].d;
      if (b.statement_date > today) fail(400, 'The statement date cannot be in the future');
      const s = await state(c, b.account_id, b.statement_date);
      if (s.last && b.statement_date < s.last.statement_date) fail(409, `${s.account.name} was already matched up to ${s.last.statement_date}. Use a later statement`);
      const open = new Map(s.lines.map((l) => [keyOf(l), l]));
      let ticked = 0;
      for (const k of b.keys) {
        const l = open.get(keyOf(k)) ?? fail(409, 'One of the ticked entries is already matched or is after the statement date. Reload and try again');
        ticked += l.amount;
      }
      const diff = cents(b.statement_balance) - (s.cleared + ticked);
      if (diff !== 0) fail(409, `The ticked entries come to ${tk(s.cleared + ticked)} but the statement says ${tk(cents(b.statement_balance))}. Difference ${tk(diff)}`, { difference: diff / 100 });
      const no = await nextNo(c, 'REC');
      const r = (await c.query(`INSERT INTO reconciliations (rec_no, account_id, statement_date, statement_balance, ticked, prepared_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [no, b.account_id, b.statement_date, b.statement_balance, b.keys.length, by])).rows[0];
      if (b.keys.length) await c.query(`INSERT INTO recon_marks (account_id, doc_type, doc_id, reversal, reconciliation_id)
        SELECT $1, * , $5 FROM unnest($2::text[], $3::bigint[], $4::boolean[])`,
        [b.account_id, b.keys.map((k) => k.doc_type), b.keys.map((k) => k.doc_id), b.keys.map((k) => k.reversal), r.id]);
      return r;
    });
    res.status(201).json(out);
  });

  // Only the latest matching of an account can be undone, so the matched history stays in order.
  app.post('/api/reconciliations/:id/undo', async (req, res) => {
    const rid = id.parse(req.params.id);
    await tx(async (c) => {
      const r = (await c.query('SELECT * FROM reconciliations WHERE id = $1 AND undone_at IS NULL FOR UPDATE', [rid])).rows[0] ?? fail(409, 'Not found or already undone');
      const later = (await c.query('SELECT 1 FROM reconciliations WHERE account_id = $1 AND undone_at IS NULL AND id > $2', [r.account_id, rid])).rowCount;
      if (later) fail(409, 'Undo the later matching of this account first');
      await c.query('DELETE FROM recon_marks WHERE reconciliation_id = $1', [rid]);
      await c.query('UPDATE reconciliations SET undone_at = now() WHERE id = $1', [rid]);
    });
    res.status(204).end();
  });

  // Cheques: supplier payments made by cheque and customer payments received as a cheque.
  // Status: bounced > cancelled > cleared (ticked on a statement) > waiting.
  app.get('/api/cheques', async (_req, res) => {
    res.json((await pool.query(`
      SELECT x.*, CASE WHEN b.doc_id IS NOT NULL THEN 'bounced' WHEN x.voided_at IS NOT NULL THEN 'cancelled'
        WHEN EXISTS (SELECT 1 FROM recon_marks m WHERE m.doc_type = x.doc_type AND m.doc_id = x.doc_id AND NOT m.reversal) THEN 'cleared'
        ELSE 'waiting' END AS status, b.bounced_on, b.note AS bounce_note
      FROM (
        SELECT 'supplier_payment' AS doc_type, p.id AS doc_id, 'out' AS direction, p.pay_no AS doc_no, s.name AS party, p.amount, p.reference AS cheque_no,
          p.created_at, p.voided_at FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id WHERE p.method = 'cheque'
        UNION ALL
        SELECT 'customer_receipt', r.id, 'in', r.rcv_no, cu.name, r.amount, r.reference, r.created_at, r.voided_at
          FROM customer_receipts r JOIN customers cu ON cu.id = r.customer_id WHERE r.is_cheque
      ) x LEFT JOIN cheque_bounces b ON b.doc_type = x.doc_type AND b.doc_id = x.doc_id
      ORDER BY x.created_at DESC LIMIT 300`)).rows);
  });

  app.post('/api/cheques/bounce', async (req, res) => {
    const b = z.object({ doc_type: z.enum(['supplier_payment', 'customer_receipt']), doc_id: id, note: z.string().trim().max(200).default('') }).parse(req.body);
    const by = preparedBy(req);
    await tx(async (c) => {
      if ((await c.query('SELECT 1 FROM recon_marks WHERE doc_type = $1 AND doc_id = $2 AND NOT reversal', [b.doc_type, b.doc_id])).rowCount)
        fail(409, 'This cheque is already matched as paid on a bank statement. Undo that matching first');
      const r = await c.query(`UPDATE ${DOCS[b.doc_type]} SET voided_at = now() WHERE id = $1 AND voided_at IS NULL`, [b.doc_id]);
      if (!r.rowCount) fail(409, 'Payment not found or already cancelled');
      await voidDoc(c, b.doc_type, b.doc_id, { by });
      await c.query('INSERT INTO cheque_bounces (doc_type, doc_id, note, prepared_by) VALUES ($1, $2, $3, $4)', [b.doc_type, b.doc_id, b.note, by]);
    });
    res.status(204).end();
  });
}
