// Hold bill: park a cart, serve the next customer, finish it later at any counter of the branch.
// Table: database/migrations/007_held_bills.sql. Nothing here moves stock or money.
import type { Express } from 'express';
import { z } from 'zod';
import { approval, guardRules, tillGuard } from './guard.js';
import { pool, tx } from '../core/db.js';
import { fail, id, money } from '../core/util.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');
import { mustTill, type Till } from '../core/till.js';
import { featureOn, featureRules, featuresFor, paymentRules, unpaidRules } from '../settings/features.js';
import { restrictedRules, checksBody } from './restricted.js';
import { nextNo, preparedBy, type Db } from '../inventory/stock.js';

const RULES = 'hold_enabled, hold_limit, hold_hours, hold_recall, hold_slip, hold_on_close';
// Still waiting: not recalled, not deleted, not past its time (end of the day, or hold_hours).
const OPEN = `h.recalled_at IS NULL AND h.deleted_at IS NULL
  AND (CASE WHEN s.hold_hours IS NULL THEN branch_day(h.held_at, h.branch_id) = current_date ELSE h.held_at > now() - make_interval(hours => s.hold_hours) END)`;
// Which open holds this counter may see: its branch, or only its own when the rule says so.
const MINE = `h.branch_id = $1 AND (s.hold_recall = 'branch' OR h.till_id = $2)`;

const SELECT = `SELECT h.*, t.name AS till, c.name AS customer_name, c.phone AS customer_phone FROM held_bills h
  JOIN tills t ON t.id = h.till_id LEFT JOIN customers c ON c.id = h.customer_id CROSS JOIN shop_settings s`;

const openHolds = async (c: Db, t: Till, q = '') => (await c.query(`${SELECT} WHERE ${OPEN} AND ${MINE}
  AND ($3 = '' OR h.hold_no ILIKE '%' || $3 || '%' OR h.label ILIKE '%' || $3 || '%' OR regexp_replace(c.phone, '\\D', '', 'g') LIKE '%' || NULLIF(regexp_replace($3, '\\D', '', 'g'), '') || '%')
  ORDER BY h.held_at`, [t.branch_id, t.id, q])).rows;

export function registerHolds(app: Express) {
  // What the selling screen needs to know about this counter (its branch may charge its own VAT).
  app.get('/api/till', async (_req, res) => {
    const t = await mustTill(pool);
    const r = (await pool.query(`SELECT COALESCE(b.vat_percent, s.vat_percent)::float AS vat_percent, ${RULES} FROM shop_settings s, branches b WHERE b.id = $1`, [t.branch_id])).rows[0];
    const pay = await paymentRules(pool);
    res.json({ id: t.id, name: t.name, code: `${t.branch_code}${t.code}`, branch_id: t.branch_id, warehouse_id: t.warehouse_id, ...r, guard: await guardRules(pool),
      features: await featuresFor(pool, t.branch_id), take_payment: Boolean(pay?.at_till), overpay: pay?.overpay ?? 'advance',
      unpaid: await unpaidRules(pool), restricted: await restrictedRules(pool, t.branch_id),
      scale: await featureOn(pool, 'weighing_scale', t.branch_id) ? await featureRules(pool, 'weighing_scale') : null,
      offline: await featureRules(pool, 'offline_till'),
      // Offline till: a counter may sell offline only with its drawer open today.
      drawer_open: Boolean((await pool.query(`SELECT 1 FROM drawer_sessions d WHERE d.till_id = $1 AND d.closed_at IS NULL AND branch_day(d.opened_at, $2) = branch_day(now(), $2)`, [t.id, t.branch_id])).rowCount) });
  });

  app.get('/api/holds', async (req, res) => {
    res.json(await openHolds(pool, await mustTill(pool), String(req.query.q ?? '').trim().slice(0, 40)));
  });

  // Every hold of a period, with what became of it (for the manager).
  app.get('/api/holds/history', async (req, res) => {
    const q = z.object({ from: date, to: date }).parse(req.query);
    res.json((await pool.query(`${SELECT} LEFT JOIN tills rt ON rt.id = h.recalled_till_id
      WHERE branch_day(h.held_at, h.branch_id) BETWEEN $1 AND $2 ORDER BY h.held_at DESC`.replace('SELECT h.*,', `SELECT h.*, rt.name AS recalled_till,
        CASE WHEN h.recalled_at IS NOT NULL THEN 'recalled' WHEN h.deleted_at IS NOT NULL THEN 'deleted' WHEN ${OPEN} THEN 'open' ELSE 'expired' END AS status,`), [q.from, q.to])).rows);
  });

  app.post('/api/holds', async (req, res) => {
    const b = z.object({
      label: z.string().trim().max(60).default(''), customer_id: id.nullish(),
      lines: z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().min(1), hand_written: z.boolean().optional(), label: z.string().trim().max(30).optional(), sticker_price: z.boolean().optional() })).min(1, 'The bill is empty'),
      discount: money.default(0), promo_code: z.string().trim().max(40).default(''), total: money,
      checks: checksBody, // restricted items already confirmed: kept for the recall
    }).parse(req.body);
    const out = await tx(async (c) => {
      const t = await mustTill(c);
      const s = (await c.query(`SELECT ${RULES} FROM shop_settings`)).rows[0];
      if (!s.hold_enabled) fail(409, 'Holding bills is switched off (Setup → Rules → Till)');
      await c.query('SELECT 1 FROM branches WHERE id = $1 FOR UPDATE', [t.branch_id]); // one hold at a time per branch, so the limit holds
      const open = (await c.query(`SELECT count(*)::int AS n FROM held_bills h CROSS JOIN shop_settings s WHERE ${OPEN} AND h.branch_id = $1`, [t.branch_id])).rows[0].n;
      if (open >= s.hold_limit) fail(409, `${open} bills are already on hold. Finish or delete one first`);
      const no = await nextNo(c, `H-${t.branch_code}`);
      return (await c.query(`INSERT INTO held_bills (hold_no, label, branch_id, till_id, customer_id, lines, discount, promo_code, items, total, held_by, checks)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [no, b.label, t.branch_id, t.id, b.customer_id ?? null, JSON.stringify(b.lines), b.discount, b.promo_code,
          b.lines.reduce((n, l) => n + (l.hand_written !== undefined || l.label ? 1 : l.quantity), 0), b.total, preparedBy(req), JSON.stringify(b.checks)])).rows[0];
    });
    res.status(201).json(out);
  });

  // Recall by id or by the slip's number. Only one counter gets it, even if two try at once.
  app.post('/api/holds/recall', async (req, res) => {
    const b = z.object({ id: id.optional(), hold_no: z.string().trim().toUpperCase().max(30).optional() }).parse(req.body);
    const out = await tx(async (c) => {
      const t = await mustTill(c);
      const h = (await c.query(`SELECT h.*, rt.name AS recalled_till, (${OPEN}) AS open, (${MINE}) AS mine FROM held_bills h CROSS JOIN shop_settings s
        LEFT JOIN tills rt ON rt.id = h.recalled_till_id WHERE (h.id = $3 OR h.hold_no = $4) FOR UPDATE OF h`, [t.branch_id, t.id, b.id ?? null, b.hold_no ?? null])).rows[0]
        ?? fail(404, 'No held bill with that number');
      if (h.recalled_at) fail(409, `Already recalled at ${h.recalled_till}`);
      if (h.deleted_at) fail(409, 'That held bill was deleted');
      if (!h.open) fail(409, 'That held bill has expired');
      if (!h.mine) fail(409, h.branch_id !== t.branch_id ? 'That bill was held at another branch' : 'That bill can only be recalled at the counter that held it');
      await c.query('UPDATE held_bills SET recalled_at = now(), recalled_by = $2, recalled_till_id = $3 WHERE id = $1', [h.id, preparedBy(req), t.id]);
      return h;
    });
    res.json(out);
  });

  app.post('/api/holds/:id/delete', async (req, res) => {
    const hid = id.parse(req.params.id);
    const b = z.object({ reason: z.string().trim().max(200).default(''), approval }).parse(req.body);
    const t = await mustTill(pool);
    await tx(async (c) => {
      const r = (await c.query(`UPDATE held_bills h SET deleted_at = now(), deleted_by = $3, delete_reason = $4 FROM shop_settings s
        WHERE h.id = $5 AND ${OPEN} AND ${MINE} RETURNING h.hold_no, h.total`, [t.branch_id, t.id, preparedBy(req), b.reason, hid])).rows[0];
      if (!r) fail(409, 'That held bill is no longer waiting');
      await tillGuard(c, { action: 'delete_hold', value: Number(r.total), by: preparedBy(req), doc: { type: 'hold', id: hid, no: r.hold_no },
        detail: b.reason, reason: b.reason, approval: b.approval });
    });
    res.status(204).end();
  });

  // End of the day: clear what is still waiting in this branch (asked when the last drawer closes).
  app.post('/api/holds/clear', async (req, res) => {
    const t = await mustTill(pool);
    res.json({ deleted: await clearHolds(pool, t.branch_id, preparedBy(req)) });
  });

  app.post('/api/holds/rules', async (req, res) => {
    const b = z.object({ hold_enabled: z.boolean(), hold_limit: z.coerce.number().int().min(1).max(100), hold_hours: z.coerce.number().int().min(1).max(72).nullable(),
      hold_recall: z.enum(['till', 'branch']), hold_slip: z.boolean(), hold_on_close: z.enum(['ask', 'delete']) }).parse(req.body);
    res.json((await pool.query(`UPDATE shop_settings SET hold_enabled = $1, hold_limit = $2, hold_hours = $3, hold_recall = $4, hold_slip = $5, hold_on_close = $6 RETURNING ${RULES}`,
      [b.hold_enabled, b.hold_limit, b.hold_hours, b.hold_recall, b.hold_slip, b.hold_on_close])).rows[0]);
  });
}

export async function clearHolds(c: Db, branchId: number, by: string) {
  return (await c.query(`UPDATE held_bills h SET deleted_at = now(), deleted_by = $2, delete_reason = 'Day closed'
    WHERE h.branch_id = $1 AND h.recalled_at IS NULL AND h.deleted_at IS NULL`, [branchId, by])).rowCount ?? 0;
}

// After a drawer closes: if it was the branch's last open drawer, the holds still waiting are cleared (rule 'delete')
// or counted so the screen can ask (rule 'ask').
export async function holdsAtDayEnd(c: Db, branchId: number, by: string) {
  const r = (await c.query(`SELECT s.hold_on_close AS rule,
      (SELECT count(*) FROM drawer_sessions d JOIN tills t ON t.id = d.till_id WHERE d.closed_at IS NULL AND t.branch_id = $1)::int AS drawers,
      (SELECT count(*) FROM held_bills h WHERE h.branch_id = $1 AND h.recalled_at IS NULL AND h.deleted_at IS NULL)::int AS holds
    FROM shop_settings s`, [branchId])).rows[0];
  if (r.drawers || !r.holds) return 0;
  if (r.rule === 'delete') { await clearHolds(c, branchId, by); return 0; }
  return r.holds as number;
}

/** This counter's own held bills still waiting (checked when its drawer closes). */
export const tillHolds = async (c: Db, tillId: number) => (await c.query(`SELECT h.id, h.hold_no, h.label, h.items, h.total, h.held_at, h.held_by
  FROM held_bills h CROSS JOIN shop_settings s WHERE h.till_id = $1 AND ${OPEN} ORDER BY h.held_at`, [tillId])).rows;

/** Open held bills of a branch, all counters (the dashboard tile). */
export const branchUnpaid = async (c: Db, branchId: number | null) => (await c.query(`SELECT count(*)::int AS n, COALESCE(sum(h.total), 0)::float AS value,
  count(*) FILTER (WHERE h.held_at < now() - make_interval(mins => $2))::int AS old
  FROM held_bills h CROSS JOIN shop_settings s WHERE ($1::int IS NULL OR h.branch_id = $1) AND ${OPEN}`,
  [branchId, (await unpaidRules(c))?.flag_minutes ?? 30])).rows[0] as { n: number; value: number; old: number };
