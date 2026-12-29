// Every selling-price change goes through setPrice. With Setup → Features → "New prices wait for drawer closing" on,
// a new price waits while any drawer is open (every counter keeps one price), and starts at the first of:
//   the last open drawer closes · a delivery arrives for an item with no stock in any store · Start now (manager PIN).
// No drawer open → it starts at once; lower prices start at once unless the rule says wait.
// Sales keep the price and cost charged at that moment (sale_lines), so reports never change afterwards.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { type Db, preparedBy } from '../inventory/stock.js';
import { cents, fail, id } from '../core/util.js';
import { featureOn, featureRules } from '../settings/features.js';
import { checkPin } from '../settings/foundation.js';

const options = (v: string) => `COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv
  JOIN attribute_values av ON av.id = vv.attribute_value_id JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = ${v}.id), '')`;

/** Opening and closing drawers, and price starts, take turns: two counters closing at once can't both miss being last. */
export const drawerLock = (c: Db) => c.query("SELECT pg_advisory_xact_lock(hashtext('drawers'))");
const anyDrawerOpen = async (c: Db) => !!(await c.query('SELECT 1 FROM drawer_sessions WHERE closed_at IS NULL LIMIT 1')).rowCount;

export type PriceResult = { status: 'done' | 'waiting' | 'same'; started_by?: string };

/** Changes one unit's selling price now, or saves it as waiting. A newer change replaces one still waiting. */
export async function setPrice(c: Db, o: { unitId: number; price: number; reason: string; by: string }): Promise<PriceResult> {
  const wait = await featureOn(c, 'price_wait');
  if (wait) await drawerLock(c);   // before the row lock, in the same order as drawer closing
  const u = (await c.query('SELECT selling_price FROM variant_units WHERE id = $1 FOR UPDATE', [o.unitId])).rows[0] ?? fail(400, `Unknown unit ${o.unitId}`);
  const old = Number(u.selling_price);
  const waiting = (await c.query("SELECT id, new_price FROM price_changes WHERE variant_unit_id = $1 AND status = 'waiting'", [o.unitId])).rows[0];
  if (waiting && cents(Number(waiting.new_price)) === cents(o.price)) return { status: 'waiting' };
  if (waiting) await c.query("UPDATE price_changes SET status = 'cancelled', ended_by = $2 WHERE id = $1", [waiting.id, o.by]);
  if (cents(old) === cents(o.price)) return { status: 'same' };
  let start = 'now';
  if (wait) {
    const r = await featureRules(c, 'price_wait');
    start = o.price < old && r.lower === 'now' ? 'lower' : !(await anyDrawerOpen(c)) ? 'no_drawer' : 'wait';
  }
  if (start === 'wait') {
    await c.query(`INSERT INTO price_changes (variant_unit_id, old_price, new_price, reason, prepared_by, status, started_at, started_by)
      VALUES ($1, $2, $3, $4, $5, 'waiting', NULL, '')`, [o.unitId, old, o.price, o.reason.slice(0, 100), o.by]);
    return { status: 'waiting' };
  }
  await c.query('UPDATE variant_units SET selling_price = $2 WHERE id = $1', [o.unitId, o.price]);
  await c.query(`INSERT INTO price_changes (variant_unit_id, old_price, new_price, reason, prepared_by, started_at, started_by)
    VALUES ($1, $2, $3, $4, $5, now(), $6)`, [o.unitId, old, o.price, o.reason.slice(0, 100), o.by, start]);
  return { status: 'done', started_by: start };
}

/** Starts waiting prices: all of them, those of some items, or one change. Returns how many started. */
export async function startWaiting(c: Db, f: { variantIds?: number[]; ids?: number[] }, startedBy: string, approvedBy = '') {
  const r = await c.query(`WITH s AS (
      UPDATE price_changes x SET status = 'done', started_at = now(), started_by = $3, approved_by = $4
      WHERE x.status = 'waiting'
        AND ($1::bigint[] IS NULL OR x.variant_unit_id IN (SELECT id FROM variant_units WHERE variant_id = ANY($1)))
        AND ($2::bigint[] IS NULL OR x.id = ANY($2))
      RETURNING x.variant_unit_id, x.new_price)
    UPDATE variant_units vu SET selling_price = s.new_price FROM s WHERE vu.id = s.variant_unit_id RETURNING vu.id`,
  [f.variantIds ?? null, f.ids ?? null, startedBy, approvedBy]);
  return r.rowCount ?? 0;
}

/** After a drawer closes (or before one opens): with no drawer left open, every waiting price starts. */
export async function startIfAllClosed(c: Db) {
  await drawerLock(c);
  return (await anyDrawerOpen(c)) ? 0 : startWaiting(c, {}, 'drawer_close');
}

/** Before a delivery's stock goes in: the items with no stock in any store, whose waiting prices start with it. */
export const soldOut = async (c: Db, variantIds: number[]) =>
  (await c.query('SELECT id FROM variants WHERE id = ANY($1) AND stock_quantity <= 0', [variantIds])).rows.map((r) => Number(r.id));

/** Suggested price for a new cost: keeps the old profit share (at least the minimum), rounded the shop's way, at most the MRP. */
export function suggest(newCost: number, oldMargin: number, minPct: number, round: string, mrp: number | null) {
  const target = Math.min(0.9, Math.max(oldMargin, minPct / 100));
  const raw = newCost / (1 - target);
  const step = round === '5' ? 5 : round === '10' ? 10 : 1;
  let p = round === 'none' ? Math.ceil(raw * 100) / 100 : round === '9' ? Math.ceil((raw + 1) / 10) * 10 - 1 : Math.ceil(raw / step) * step;
  if (round === '9' && p < raw) p += 10;
  return mrp && mrp > 0 && p > mrp ? mrp : p;
}

export function registerPrices(app: Express) {
  app.get('/api/prices/waiting', async (_req, res) => {
    const rows = (await pool.query(`SELECT x.id, x.variant_unit_id, vu.variant_id, v.sku, p.name AS product_name, ${options('v')} AS options, u.name AS unit, vu.quantity AS pack,
        x.old_price, x.new_price, vu.selling_price AS price_now, x.reason, x.prepared_by, x.created_at, v.stock_quantity
      FROM price_changes x JOIN variant_units vu ON vu.id = x.variant_unit_id JOIN variants v ON v.id = vu.variant_id
      JOIN products p ON p.id = v.product_id JOIN units u ON u.id = vu.unit_id WHERE x.status = 'waiting' ORDER BY x.id`)).rows;
    const drawers = (await pool.query(`SELECT d.till_id, t.name AS till, b.name AS branch, d.opened_at, extract(epoch FROM now() - d.opened_at) / 3600 AS hours
      FROM drawer_sessions d JOIN tills t ON t.id = d.till_id JOIN branches b ON b.id = t.branch_id WHERE d.closed_at IS NULL ORDER BY d.opened_at`)).rows
      .map((d) => ({ ...d, hours: Math.round(Number(d.hours) * 10) / 10 }));
    res.json({ on: await featureOn(pool, 'price_wait'), rules: await featureRules(pool, 'price_wait'), rows, drawers });
  });

  app.post('/api/prices/:id/start', async (req, res) => {
    const b = z.object({ pin: z.string().optional(), approved_by: z.string().trim().max(60).default('') }).parse(req.body ?? {});
    const pid = id.parse(req.params.id);
    const by = preparedBy(req);
    await tx(async (c) => {
      if ((await featureRules(c, 'price_wait')).pin_start) await checkPin(c, b.pin);
      if (!(await startWaiting(c, { ids: [pid] }, 'start_now', b.approved_by || by))) fail(409, 'That price is no longer waiting');
    });
    res.status(204).end();
  });

  app.post('/api/prices/:id/cancel', async (req, res) => {
    const r = await pool.query("UPDATE price_changes SET status = 'cancelled', ended_by = $2 WHERE id = $1 AND status = 'waiting'", [id.parse(req.params.id), preparedBy(req)]);
    if (!r.rowCount) fail(409, 'That price is no longer waiting');
    res.status(204).end();
  });

  // Buying → Cost changes: deliveries whose cost differed, with the price then and now.
  app.get('/api/cost-changes', async (req, res) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    res.json((await pool.query(`SELECT k.*, v.sku, p.name AS product_name, ${options('v')} AS options, base.unit, base.selling_price AS price_now, base.quantity AS pack,
        (SELECT new_price FROM price_changes w WHERE w.variant_unit_id = base.id AND w.status = 'waiting') AS waiting_price
      FROM cost_changes k JOIN variants v ON v.id = k.variant_id JOIN products p ON p.id = v.product_id
      LEFT JOIN units mu ON mu.id = p.measure_unit_id
      CROSS JOIN LATERAL (SELECT vu.id, vu.selling_price, CASE WHEN mu.id IS NOT NULL AND vu.quantity = 1 THEN mu.size ELSE vu.quantity END AS quantity,
        u.name AS unit FROM variant_units vu JOIN units u ON u.id = vu.unit_id WHERE vu.variant_id = v.id ORDER BY vu.quantity LIMIT 1) base
      WHERE k.created_at::date BETWEEN $1 AND $2 ORDER BY k.id DESC LIMIT 500`, [q.from, q.to])).rows);
  });
}
