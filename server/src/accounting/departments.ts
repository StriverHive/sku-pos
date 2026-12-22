// Cost centers: departments, which category belongs to which, and profit by department.
// Income and expense lines carry dept_id (NULL = Shared); the report splits Profit & Loss without changing its totals.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { fail, id } from '../core/util.js';
import { rebuildBooks } from './postings.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');
const name = z.string().trim().min(2, 'Enter a name').max(60);
const r2 = (n: number) => Math.round(n * 100) / 100;

export function registerDepartments(app: Express) {
  app.get('/api/departments', async (_req, res) => {
    res.json((await pool.query(`SELECT d.*, (SELECT count(*)::int FROM categories c WHERE c.dept_id = d.id) AS categories FROM departments d ORDER BY d.name`)).rows);
  });

  app.post('/api/departments', async (req, res) => {
    const b = z.object({ name }).parse(req.body);
    const d = (await pool.query(`INSERT INTO departments (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING *`, [b.name])).rows[0]
      ?? fail(409, `"${b.name}" already exists`);
    res.status(201).json(d);
  });

  app.post('/api/departments/:id', async (req, res) => {
    const did = id.parse(req.params.id);
    const b = z.object({ name: name.optional(), is_active: z.boolean().optional() }).parse(req.body);
    const d = (await pool.query(`UPDATE departments SET name = COALESCE($2, name), is_active = COALESCE($3, is_active) WHERE id = $1 RETURNING *`,
      [did, b.name ?? null, b.is_active ?? null]).catch(() => fail(409, 'That name is already used'))).rows[0] ?? fail(404, 'Department not found');
    res.json(d);
  });

  // Delete a department nothing ever used; one with categories or past entries can only be switched off.
  app.post('/api/departments/:id/delete', async (req, res) => {
    const did = id.parse(req.params.id);
    await tx(async (c) => {
      const used = (await c.query(`SELECT (SELECT count(*) FROM categories WHERE dept_id = $1)::int AS cats,
        EXISTS (SELECT 1 FROM journal_lines WHERE dept_id = $1) OR EXISTS (SELECT 1 FROM expenses WHERE dept_id = $1) AS booked`, [did])).rows[0];
      if (used.cats) fail(409, `${used.cats} categor${used.cats === 1 ? 'y belongs' : 'ies belong'} to it. Move them to another department first`);
      if (used.booked) fail(409, 'Past sales or expenses are counted in it, so it can only be switched off');
      await c.query('UPDATE customers SET personal_depts = NULLIF(array_remove(personal_depts, $1), \'{}\') WHERE $1 = ANY(personal_depts)', [did]);
      await c.query(`DELETE FROM offer_targets WHERE kind = 'department' AND ref_id = $1`, [did]);
      const r = await c.query('DELETE FROM departments WHERE id = $1', [did]);
      if (!r.rowCount) fail(404, 'Department not found');
    });
    res.status(204).end();
  });

  // Move a category (and the categories under it that have no department of their own) to a department.
  // The books are posted again from the documents, so past sales move too; totals never change.
  app.post('/api/categories/:id/department', async (req, res) => {
    const cid = id.parse(req.params.id);
    const { dept_id } = z.object({ dept_id: id.nullable() }).parse(req.body);
    await tx(async (c) => {
      const cat = (await c.query('SELECT * FROM categories WHERE id = $1', [cid])).rows[0] ?? fail(404, 'Category not found');
      if (dept_id && !(await c.query('SELECT 1 FROM departments WHERE id = $1 AND is_active', [dept_id])).rowCount) fail(400, 'Choose an active department');
      if ((cat.dept_id === null ? null : Number(cat.dept_id)) === dept_id) return;
      await c.query('UPDATE categories SET dept_id = $2 WHERE id = $1', [cid, dept_id]);
      await rebuildBooks(c);
    });
    res.status(204).end();
  });

  // Profit by department for a period. Shared income and costs are spread by each department's share of net sales.
  app.get('/api/accounting/departments', async (req, res) => {
    const q = z.object({ from: date, to: date }).parse(req.query);
    if (q.to < q.from) fail(400, 'The end date is before the start date');
    const rows = (await pool.query(`
      SELECT l.dept_id, a.code, a.name, a.type, sum(l.credit - l.debit) AS net
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
      WHERE e.doc_type <> 'year_close' AND e.entry_date BETWEEN $1 AND $2 AND a.type IN ('income', 'expense')
      GROUP BY l.dept_id, a.code, a.name, a.type ORDER BY a.code`, [q.from, q.to])).rows;
    const depts = (await pool.query(`SELECT id, name FROM departments ORDER BY name`)).rows;
    const build = (deptId: number | null) => {
      const mine = rows.filter((r) => (r.dept_id === null ? null : Number(r.dept_id)) === deptId);
      const v = (code: string) => Number(mine.find((r) => r.code === code)?.net ?? 0); // + = income
      const sales = v('4000'), returns = -v('4100'), discounts = -v('4200');
      const netSales = sales - returns - discounts, cogs = -v('5000'), losses = -v('5100') - v('5150');
      const expenses = mine.filter((r) => r.type === 'expense' && !['5000', '5100', '5150'].includes(r.code)).map((r) => ({ code: r.code, name: r.name, amount: r2(-Number(r.net)) }));
      const other = mine.filter((r) => r.type === 'income' && !['4000', '4100', '4200'].includes(r.code)).reduce((t, r) => t + Number(r.net), 0);
      const totalExp = expenses.reduce((t, e) => t + e.amount, 0);
      const own = netSales - cogs - losses - totalExp + other;
      return { sales: r2(sales), returns: r2(returns), discounts: r2(discounts), net_sales: r2(netSales), cogs: r2(cogs), gross: r2(netSales - cogs),
        losses: r2(losses), expenses, total_expenses: r2(totalExp), other_income: r2(other), own_profit: r2(own) };
    };
    const shared = build(null);
    const list = depts.map((d) => ({ id: Number(d.id), name: d.name as string, ...build(Number(d.id)) }))
      .filter((d) => d.net_sales || d.cogs || d.total_expenses || d.losses || d.other_income);
    const base = list.reduce((t, d) => t + Math.max(d.net_sales, 0), 0);
    // Shared result (own_profit of the Shared row, usually a cost) spread by share of sales; the last one takes the rounding.
    let left = shared.own_profit;
    const out = list.map((d, i) => {
      const share = base ? Math.max(d.net_sales, 0) / base : 1 / list.length;
      const part = i === list.length - 1 ? r2(left) : r2(shared.own_profit * share);
      left -= part;
      return { ...d, share: Math.round(share * 1000) / 10, shared_part: part, profit: r2(d.own_profit + part) };
    });
    res.json({ from: q.from, to: q.to, departments: out, shared, total: r2(out.reduce((t, d) => t + d.profit, 0) + (out.length ? 0 : shared.own_profit)) });
  });
}
