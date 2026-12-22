import { fmtMoney } from '../core/util.js';
// Loans the shop takes (owed back, so not the owner's capital) and other income (bank interest, scrap, supplier bonus).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, id, money } from '../core/util.js';
import { moneyAccount } from './engine.js';
import { postDoc, voidDoc } from './postings.js';

const text = (n: number) => z.string().trim().max(n).default('');
const tk = (paisa: number) => fmtMoney(paisa / 100);
// Still owed on a loan, in paisa: borrowed − principal repaid (cancelled moves left out).
const owed = async (c: Db, loanId: number) => cents((await c.query(`SELECT COALESCE(sum(CASE kind WHEN 'in' THEN principal ELSE -principal END), 0) AS v
  FROM loan_moves WHERE loan_id = $1 AND voided_at IS NULL`, [loanId])).rows[0].v);

export function registerLoansAndIncome(app: Express) {
  // ---------- loans ----------
  app.get('/api/loans', async (_req, res) => {
    const loans = (await pool.query(`SELECT l.*,
        COALESCE(sum(m.principal) FILTER (WHERE m.kind = 'in'), 0) AS borrowed,
        COALESCE(sum(m.principal) FILTER (WHERE m.kind = 'repay'), 0) AS repaid,
        COALESCE(sum(m.interest), 0) AS interest, max(m.created_at) AS last_move
      FROM loans l LEFT JOIN loan_moves m ON m.loan_id = l.id AND m.voided_at IS NULL GROUP BY l.id ORDER BY l.id DESC`)).rows;
    const moves = (await pool.query(`SELECT m.*, a.name AS account FROM loan_moves m JOIN ledger_accounts a ON a.id = m.account_id ORDER BY m.id DESC`)).rows;
    res.json(loans.map((l) => ({ ...l, owed: Number(l.borrowed) - Number(l.repaid), moves: moves.filter((m) => m.loan_id === l.id) })));
  });

  // A new loan: who lent it, and the first money received.
  app.post('/api/loans', async (req, res) => {
    const b = z.object({ lender: z.string().trim().min(2, 'Who lent the money?').max(100), phone: text(30), note: text(200),
      amount: money.refine((n) => n > 0, 'Amount must be more than 0'), account_id: id }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      await moneyAccount(c, b.account_id);
      const l = (await c.query(`INSERT INTO loans (lender, phone, note) VALUES ($1, $2, $3) RETURNING *`, [b.lender, b.phone, b.note])).rows[0];
      const m = (await c.query(`INSERT INTO loan_moves (move_no, loan_id, kind, principal, account_id, note, prepared_by) VALUES ($1, $2, 'in', $3, $4, $5, $6) RETURNING *`,
        [await nextNo(c, 'LOAN'), l.id, b.amount, b.account_id, b.note, by])).rows[0];
      await postDoc(c, 'loan_move', m.id, { by });
      return { ...l, move: m };
    });
    res.status(201).json(out);
  });

  // Borrow more on the same loan, or pay some back (principal + interest).
  app.post('/api/loans/:id/moves', async (req, res) => {
    const lid = id.parse(req.params.id);
    const b = z.object({ kind: z.enum(['in', 'repay']), principal: money.default(0), interest: money.default(0), account_id: id, note: text(200) }).parse(req.body);
    if (b.principal + b.interest <= 0) fail(400, 'Enter the amount');
    if (b.kind === 'in' && b.interest) fail(400, 'Interest is paid with a repayment');
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      (await c.query('SELECT 1 FROM loans WHERE id = $1 FOR UPDATE', [lid])).rowCount || fail(404, 'Loan not found');
      await moneyAccount(c, b.account_id);
      const left = await owed(c, lid);
      if (b.kind === 'repay' && cents(b.principal) > left) fail(400, `Only ${tk(left)} is still owed on this loan`);
      const m = (await c.query(`INSERT INTO loan_moves (move_no, loan_id, kind, principal, interest, account_id, note, prepared_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [await nextNo(c, 'LOAN'), lid, b.kind, b.principal, b.interest, b.account_id, b.note, by])).rows[0];
      await postDoc(c, 'loan_move', m.id, { by });
      return m;
    });
    res.status(201).json(out);
  });

  app.post('/api/loan-moves/:id/void', async (req, res) => {
    const mid = id.parse(req.params.id);
    await tx(async (c) => {
      const m = (await c.query('UPDATE loan_moves SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING *', [mid])).rows[0]
        ?? fail(409, 'Not found or already cancelled');
      // Cancelling money borrowed must not leave more repaid than borrowed.
      if (m.kind === 'in' && (await owed(c, m.loan_id)) < 0) fail(409, 'Part of this money was already repaid. Cancel the repayment first');
      await voidDoc(c, 'loan_move', mid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });

  // ---------- other income ----------
  app.get('/api/other-income', async (_req, res) => {
    res.json((await pool.query(`SELECT i.*, c.name AS category, a.name AS account FROM other_income i
      JOIN ledger_accounts c ON c.id = i.category_id JOIN ledger_accounts a ON a.id = i.account_id ORDER BY i.id DESC LIMIT 200`)).rows);
  });

  app.post('/api/other-income', async (req, res) => {
    const b = z.object({ category_id: id, account_id: id, amount: money.refine((n) => n > 0, 'Amount must be more than 0'), payer: text(100), note: text(200) }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const cat = (await c.query('SELECT * FROM ledger_accounts WHERE id = $1', [b.category_id])).rows[0];
      if (!cat || cat.type !== 'income' || !cat.is_category) fail(400, 'Choose what the income is for');
      await moneyAccount(c, b.account_id);
      const x = (await c.query(`INSERT INTO other_income (inc_no, category_id, account_id, amount, payer, note, prepared_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [await nextNo(c, 'INC'), b.category_id, b.account_id, b.amount, b.payer, b.note, by])).rows[0];
      await postDoc(c, 'other_income', x.id, { by });
      return x;
    });
    res.status(201).json(out);
  });

  app.post('/api/other-income/:id/void', async (req, res) => {
    const xid = id.parse(req.params.id);
    await tx(async (c) => {
      (await c.query('UPDATE other_income SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id', [xid])).rows[0] ?? fail(409, 'Not found or already cancelled');
      await voidDoc(c, 'other_income', xid, { by: preparedBy(req) });
    });
    res.status(204).end();
  });
}
