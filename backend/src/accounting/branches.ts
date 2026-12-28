// Money between branches (Way 2): what each branch owes or is owed (account 1700), paying it off, and the one-time
// move of stock value into each branch's books when branches start owning their stock.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { cents, fail, id, money } from '../core/util.js';
import { nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { balance, moneyAccount } from './engine.js';
import { postDoc } from './postings.js';

const owed = async (c: Db) => (await c.query(`SELECT b.id, b.name, b.code, COALESCE(round(sum(l.debit - l.credit) * 100), 0)::bigint AS paisa
  FROM branches b LEFT JOIN journal_lines l ON l.branch_id = b.id AND l.account_id = (SELECT id FROM ledger_accounts WHERE code = '1700')
  GROUP BY b.id ORDER BY b.id`)).rows.map((r) => ({ ...r, paisa: Number(r.paisa) })) as { id: number; name: string; code: string; paisa: number }[];

export function registerBranchMoney(app: Express) {
  // + = the branch is owed by the others, − = it owes them. Across the company it adds up to zero.
  app.get('/api/branch-balances', async (_req, res) => {
    const rows = await owed(pool);
    const history = (await pool.query(`SELECT e.*, f.name AS from_name, t.name AS to_name FROM branch_entries e
      LEFT JOIN branches f ON f.id = e.from_branch LEFT JOIN branches t ON t.id = e.to_branch ORDER BY e.id DESC LIMIT 50`)).rows;
    res.json({ branches: rows.map((r) => ({ id: r.id, name: r.name, code: r.code, balance: r.paisa / 100 })), history });
  });

  // The paying branch sends money from one of its accounts to one of the other branch's.
  app.post('/api/branch-settle', async (req, res) => {
    const b = z.object({ from_branch: id, to_branch: id, from_account_id: id, to_account_id: id, amount: money.refine((x) => x > 0, 'Enter an amount'),
      note: z.string().trim().max(200).default('') }).parse(req.body);
    if (b.from_branch === b.to_branch) fail(400, 'Choose two different branches');
    const out = await tx(async (c) => {
      await c.query("SELECT 1 FROM ledger_accounts WHERE code = '1700' FOR UPDATE");
      const rows = await owed(c);
      const payer = rows.find((r) => r.id === b.from_branch) ?? fail(404, 'Branch not found');
      const payee = rows.find((r) => r.id === b.to_branch) ?? fail(404, 'Branch not found');
      const a = cents(b.amount);
      if (a > -payer.paisa) fail(400, payer.paisa < 0 ? `${payer.name} owes only ${(-payer.paisa / 100).toFixed(2)}` : `${payer.name} owes nothing`);
      if (a > payee.paisa) fail(400, payee.paisa > 0 ? `${payee.name} is owed only ${(payee.paisa / 100).toFixed(2)}` : `${payee.name} is owed nothing`);
      const from = await moneyAccount(c, b.from_account_id), to = await moneyAccount(c, b.to_account_id);
      if (from.id === to.id) fail(400, 'Choose two different accounts');
      if (from.money_type !== 'bank' && await balance(c, { accountId: from.id }) < a) fail(400, `${from.name} does not hold that much`);
      const no = await nextNo(c, 'BST');
      const e = (await c.query(`INSERT INTO branch_entries (entry_no, kind, from_branch, to_branch, from_account_id, to_account_id, amount, note, prepared_by)
        VALUES ($1, 'settle', $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [no, b.from_branch, b.to_branch, from.id, to.id, b.amount, b.note, preparedBy(req)])).rows[0];
      await postDoc(c, 'branch_entry', e.id, { by: preparedBy(req) });
      return e;
    });
    res.status(201).json(out);
  });
}

// Branches start owning their stock: each branch's books take the stock it holds today (at average cost), and owe the
// rest of the company for it through 1700. Stores of no branch (central, "On the way") stay with the head office.
export async function revalueBranchStock(c: Db, by: string) {
  const want = (await c.query(`SELECT w.branch_id, COALESCE(round(sum(l.quantity * v.cost_price) * 100), 0)::bigint AS v FROM stock_levels l
    JOIN warehouses w ON w.id = l.warehouse_id JOIN variants v ON v.id = l.variant_id GROUP BY 1`)).rows;
  const have = (await c.query(`SELECT l.branch_id, round(sum(l.debit - l.credit) * 100)::bigint AS v FROM journal_lines l
    JOIN ledger_accounts a ON a.id = l.account_id WHERE a.code = '1400' GROUP BY 1`)).rows;
  const keys = new Set([...want, ...have].map((r) => r.branch_id ?? 0));
  const diff = [...keys].map((k) => ({ branch_id: k || null,
    amount: Number(want.find((r) => (r.branch_id ?? 0) === k)?.v ?? 0) - Number(have.find((r) => (r.branch_id ?? 0) === k)?.v ?? 0) }));
  // Rounding: the books' total stock stays exactly as it is, so the head office takes the last paisa.
  const off = diff.reduce((t, d) => t + d.amount, 0);
  const head = diff.find((d) => d.branch_id === null) ?? (diff.push({ branch_id: null, amount: 0 }), diff[diff.length - 1]);
  head.amount -= off;
  const lines = diff.filter((d) => d.amount !== 0).flatMap((d) => [{ branch_id: d.branch_id, code: '1400', amount: d.amount }, { branch_id: d.branch_id, code: '1700', amount: -d.amount }]);
  if (!lines.length) return null;
  const no = await nextNo(c, 'BST');
  const e = (await c.query(`INSERT INTO branch_entries (entry_no, kind, lines, note, prepared_by) VALUES ($1, 'revalue', $2, 'Stock value moved to the branch that holds it', $3) RETURNING id`,
    [no, JSON.stringify(lines), by])).rows[0];
  await postDoc(c, 'branch_entry', e.id, { by, guard: false });
  return e.id as number;
}
