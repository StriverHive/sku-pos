// B6: closing the books. A closed month is final: engine.post() refuses any entry dated on or before books_locked_to.
// Year-end close moves the year's profit into 3200 Profit from past years, so Profit & Loss starts again from zero.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { preparedBy, type Db } from '../inventory/stock.js';
import { fail } from '../core/util.js';
import { postDoc } from './postings.js';
import { pinIfSet } from '../settings/foundation.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');
// Bangladesh's income-tax year runs July to June, so a year ends on 30 June.
const isYearEnd = (d: string) => d.slice(5) === '06-30';
const monthName = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

const one = async (c: Db, sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows[0];
const lockedTo = async (c: Db, forUpdate = false) =>
  (await one(c, `SELECT books_locked_to::text AS d FROM shop_settings${forUpdate ? ' FOR UPDATE' : ''}`)).d as string | null;
const lastYearClosed = async (c: Db) => (await one(c, `SELECT max(year_end)::text AS d FROM year_closes`)).d as string | null;

// What stops (blockers) or should be looked at (warnings) before closing up to `to`.
async function checks(c: Db, to: string) {
  const blockers: string[] = [], warnings: string[] = [];
  const drawer = await one(c, `SELECT branch_day(opened_at, (SELECT branch_id FROM tills WHERE id = till_id))::text AS d FROM drawer_sessions WHERE closed_at IS NULL AND branch_day(opened_at, (SELECT branch_id FROM tills WHERE id = till_id)) <= $1`, [to]);
  if (drawer) blockers.push(`The cash drawer opened on ${drawer.d} is still open. Close it in Money → Cash drawer`);
  // Bank, bKash and card accounts with entries up to `to` that were not matched with a statement that far.
  const unmatched = (await c.query(`
    SELECT a.name, (SELECT max(r.statement_date)::text FROM reconciliations r WHERE r.account_id = a.id AND r.undone_at IS NULL) AS upto
    FROM ledger_accounts a WHERE a.money_type IS NOT NULL AND a.money_type <> 'cash'
      AND EXISTS (SELECT 1 FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = a.id AND e.entry_date <= $1)
    ORDER BY a.code`, [to])).rows.filter((a) => !a.upto || a.upto < to);
  for (const a of unmatched) warnings.push(`${a.name} is matched with its statement ${a.upto ? `only up to ${a.upto}` : 'not at all yet'}`);
  return { blockers, warnings };
}

export function registerClose(app: Express) {
  app.get('/api/close', async (req, res) => {
    const locked = await lockedTo(pool);
    // Month ends that can be closed: finished months after the lock, from the first month with entries.
    const months = (await pool.query(`
      SELECT (m + interval '1 month' - interval '1 day')::date::text AS d
      FROM generate_series(date_trunc('month', (SELECT COALESCE(min(entry_date), current_date) FROM journal_entries)),
        date_trunc('month', current_date) - interval '1 month', interval '1 month') AS m
      ORDER BY m DESC`)).rows.map((r) => r.d as string);
    const open = months.filter((d) => !locked || d > locked);
    const to = z.object({ to: date.optional() }).parse(req.query).to ?? open[0];
    const years = (await pool.query(`
      SELECT y::date::text AS year_end, c.profit, c.prepared_by, c.created_at
      FROM generate_series(
        make_date(extract(year FROM (SELECT COALESCE(min(entry_date), current_date) FROM journal_entries) + interval '6 months')::int, 6, 30),
        current_date, interval '1 year') AS y
      LEFT JOIN year_closes c ON c.year_end = y::date ORDER BY y DESC`)).rows;
    const nextYearEnd = (await one(pool, `SELECT make_date(extract(year FROM current_date + interval '6 months')::int, 6, 30)::text AS d`)).d;
    res.json({
      locked_to: locked, months, open, to: to ?? null, checks: to ? await checks(pool, to) : null,
      years, next_year_end: nextYearEnd, last_year_closed: await lastYearClosed(pool),
      log: (await pool.query(`SELECT * FROM period_log ORDER BY id DESC LIMIT 20`)).rows,
    });
  });

  app.post('/api/close', async (req, res) => {
    const { to } = z.object({ to: date }).parse(req.body);
    const by = preparedBy(req);
    res.json(await tx(async (c) => {
      const locked = await lockedTo(c, true);
      const ok = await one(c, `SELECT ($1::date + 1) = date_trunc('month', $1::date + 1)::date AS month_end,
        $1::date < date_trunc('month', current_date)::date AS finished`, [to]);
      if (!ok.month_end) fail(400, 'Pick the last day of a month');
      if (!ok.finished) fail(400, `${monthName(to)} has not finished yet`);
      if (locked && to <= locked) fail(409, `The books are already closed up to ${locked}`);
      const { blockers } = await checks(c, to);
      if (blockers.length) fail(409, blockers[0]);
      await c.query(`UPDATE shop_settings SET books_locked_to = $1`, [to]);
      await c.query(`INSERT INTO period_log (action, locked_to, prepared_by) VALUES ('close', $1, $2)`, [to, by]);
      return { locked_to: to };
    }));
  });

  // Reopening a month also reopens every month after it. A month inside a closed year stays closed.
  app.post('/api/close/reopen', async (req, res) => {
    const b = z.object({ month: date, reason: z.string().trim().min(5, 'Say why the month is reopened (at least 5 letters)').max(200), pin: z.string().optional() }).parse(req.body);
    const by = preparedBy(req);
    res.json(await tx(async (c) => {
      await pinIfSet(c, b.pin);
      const locked = await lockedTo(c, true);
      const first = (await one(c, `SELECT date_trunc('month', $1::date)::date::text AS d, (date_trunc('month', $1::date) - interval '1 day')::date::text AS before`, [b.month]));
      if (!locked || first.d > locked) fail(409, `${monthName(first.d)} is not closed`);
      const year = await lastYearClosed(c);
      if (year && first.d <= year) fail(409, `${monthName(first.d)} belongs to a year that is closed (up to ${year}). Post a correction in an open month instead`);
      const to = first.before;
      await c.query(`UPDATE shop_settings SET books_locked_to = $1`, [to]);
      await c.query(`INSERT INTO period_log (action, locked_to, reason, prepared_by) VALUES ('reopen', $1, $2, $3)`, [to, b.reason, by]);
      return { locked_to: to };
    }));
  });

  app.post('/api/close/year', async (req, res) => {
    const { year_end, pin } = z.object({ year_end: date, pin: z.string().optional() }).parse(req.body);
    const by = preparedBy(req);
    res.json(await tx(async (c) => {
      await pinIfSet(c, pin);
      if (!isYearEnd(year_end)) fail(400, 'A year ends on 30 June');
      const locked = await lockedTo(c, true);
      if (!locked || locked < year_end) fail(409, `Close every month up to June ${year_end.slice(0, 4)} first`);
      if (await one(c, `SELECT 1 FROM year_closes WHERE year_end = $1`, [year_end])) fail(409, 'This year is already closed');
      const last = await lastYearClosed(c);
      if (last && last > year_end) fail(409, `A later year (${last}) is already closed`);
      // An earlier year with income or expenses must be closed first, so each year's profit stays its own.
      const prev = `${Number(year_end.slice(0, 4)) - 1}-06-30`;
      const earlier = await one(c, `SELECT 1 FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.entry_date <= $1 AND a.type IN ('income', 'expense') GROUP BY a.id HAVING sum(l.debit - l.credit) <> 0 LIMIT 1`, [prev]);
      if (earlier && (!last || last < prev)) fail(409, `Close the year ending ${prev} first`);
      const y = await one(c, `INSERT INTO year_closes (year_end, prepared_by) VALUES ($1, $2) RETURNING id`, [year_end, by]);
      await postDoc(c, 'year_close', y.id, { guard: false, by });
      const profit = (await one(c, `SELECT COALESCE(sum(l.credit - l.debit), 0) AS p FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        JOIN ledger_accounts a ON a.id = l.account_id WHERE e.doc_type = 'year_close' AND e.doc_id = $1 AND a.code = '3200'`, [y.id])).p;
      await c.query(`UPDATE year_closes SET profit = $1 WHERE id = $2`, [profit, y.id]);
      await c.query(`INSERT INTO period_log (action, locked_to, prepared_by) VALUES ('year', $1, $2)`, [year_end, by]);
      return { year_end, profit: Number(profit) };
    }));
  });
}
