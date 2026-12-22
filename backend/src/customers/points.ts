// Loyalty points: customers earn points on what they pay and spend them as money off later.
// The books carry the points customers hold as a debt, "Points owed to customers" (2500), valued at today's point value.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, id } from '../core/util.js';
import { postDoc } from '../accounting/postings.js';

export type PointRules = { on: boolean; spend: number; value: number; min: number; months: number };

export async function pointRules(c: Db): Promise<PointRules> {
  const r = (await c.query('SELECT points_on, points_spend, point_value, points_min, points_months FROM shop_settings')).rows[0];
  return { on: r.points_on, spend: Number(r.points_spend), value: Number(r.point_value), min: r.points_min, months: r.points_months };
}

// Points a customer holds now (or all customers together when cid is null).
export async function pointBalance(c: Db, cid: number | null): Promise<number> {
  return Number((await c.query(`SELECT
      COALESCE((SELECT sum(points_earned - points_used) FROM sales WHERE voided_at IS NULL AND ($1::bigint IS NULL OR customer_id = $1)), 0)
    - COALESCE((SELECT sum(r.points_taken - r.points_back) FROM returns r JOIN sales s ON s.id = r.sale_id WHERE $1::bigint IS NULL OR s.customer_id = $1), 0)
    - COALESCE((SELECT sum(points) FROM point_expiries WHERE $1::bigint IS NULL OR customer_id = $1), 0) AS p`, [cid])).rows[0].p);
}

// Oldest points are used first, so whatever was earned before the expiry date and is still not used, expires now.
export async function expirePoints(c: Db, cid: number, by = '') {
  const { months, value } = await pointRules(c);
  const r = (await c.query(`SELECT
      COALESCE((SELECT sum(points_earned) FROM sales WHERE customer_id = $1 AND voided_at IS NULL AND created_at < now() - make_interval(months => $2)), 0)
    - COALESCE((SELECT sum(r.points_taken) FROM returns r JOIN sales s ON s.id = r.sale_id WHERE s.customer_id = $1 AND s.created_at < now() - make_interval(months => $2)), 0) AS old,
      COALESCE((SELECT sum(points_used) FROM sales WHERE customer_id = $1 AND voided_at IS NULL), 0)
    - COALESCE((SELECT sum(r.points_back) FROM returns r JOIN sales s ON s.id = r.sale_id WHERE s.customer_id = $1), 0)
    + COALESCE((SELECT sum(points) FROM point_expiries WHERE customer_id = $1), 0) AS gone`, [cid, months])).rows[0];
  const n = Number(r.old) - Number(r.gone);
  if (n <= 0) return 0;
  const e = (await c.query('INSERT INTO point_expiries (customer_id, points, point_value) VALUES ($1, $2, $3) RETURNING id', [cid, n, value])).rows[0];
  await postDoc(c, 'points_expiry', e.id, { by });
  return n;
}

// Points a bill earns: each line at its department's rate (normal, half, none), after the bill discount, without VAT,
// and not on the part paid with points or with returned goods. Fractions are dropped.
export async function pointsEarned(c: Db, rules: PointRules, o: { lines: { variant_id: number; paisa: number }[]; subtotal: number; discount: number; total: number; notEarning: number }) {
  if (!rules.on || !o.subtotal || !o.total) return 0;
  const rate = new Map<number, number>((await c.query(`SELECT v.id, COALESCE(d.points_rate, 1) AS r FROM variants v LEFT JOIN departments d ON d.id = dept_of_variant(v.id)
    WHERE v.id = ANY($1)`, [o.lines.map((l) => l.variant_id)])).rows.map((r) => [Number(r.id), Number(r.r)]));
  let base = o.lines.reduce((t, l) => t + l.paisa * (rate.get(l.variant_id) ?? 1), 0);
  base = base * (o.subtotal - o.discount) / o.subtotal * Math.max(0, o.total - o.notEarning) / o.total;
  return Math.floor(base / Math.round(rules.spend * 100) + 1e-9);
}

// Checks "use N points" on a bill; returns the taka (paisa) they pay.
export async function usePoints(c: Db, rules: PointRules, cid: number | null, points: number, payable: number) {
  if (!points) return 0;
  if (!rules.on) fail(400, 'Loyalty points are turned off in Setup → Rules');
  if (!cid) return fail(400, 'Choose the customer to use their points');
  await expirePoints(c, cid);
  const have = await pointBalance(c, cid);
  if (points > have) fail(400, `The customer has only ${have} points`);
  if (points < rules.min) fail(400, `Use at least ${rules.min} points at a time`);
  const paisa = Math.round(points * rules.value * 100);
  if (paisa > payable) fail(400, `${points} points are worth more than the bill; use at most ${Math.floor(payable / Math.round(rules.value * 100))}`);
  return paisa;
}

// A return takes back the points its share of the bill earned and gives back its share of the points used.
export async function pointsOnReturn(c: Db, sale: { id: number; customer_id: number | null; total: number; points_earned: number; points_used: number; point_value: number }, amount: number) {
  const none = { taken: 0, back: 0, backPaid: 0, value: 0 };
  if (!sale.customer_id || (!sale.points_earned && !sale.points_used)) return none;
  const total = cents(sale.total);
  const share = total ? amount / total : 0;
  const prev = (await c.query('SELECT COALESCE(sum(points_taken), 0)::int AS t, COALESCE(sum(points_back), 0)::int AS b FROM returns WHERE sale_id = $1', [sale.id])).rows[0];
  const back = Math.min(Math.round(sale.points_used * share), sale.points_used - prev.b);
  const have = await pointBalance(c, sale.customer_id);
  const taken = Math.max(0, Math.min(Math.floor(sale.points_earned * share), sale.points_earned - prev.t, have + back));
  return { taken, back, backPaid: Math.round(back * Number(sale.point_value) * 100), value: (await pointRules(c)).value };
}

// Cancelling a bill takes away its points; refused if the customer has already spent them.
export async function checkVoidPoints(c: Db, sid: number) {
  const s = (await c.query('SELECT customer_id, points_earned, points_used FROM sales WHERE id = $1', [sid])).rows[0];
  if (!s?.customer_id || !s.points_earned) return;
  const have = await pointBalance(c, s.customer_id);
  if (have - s.points_earned + s.points_used < 0) fail(409, `This bill gave ${s.points_earned} points and the customer has already used them; make a return instead`);
}

export function registerPoints(app: Express) {
  app.get('/api/points/settings', async (_req, res) => {
    res.json({ ...(await pointRules(pool)), held: await pointBalance(pool, null),
      departments: (await pool.query('SELECT id, name, points_rate FROM departments WHERE is_active ORDER BY name')).rows.map((d) => ({ ...d, points_rate: Number(d.points_rate) })) });
  });

  app.post('/api/points/settings', async (req, res) => {
    const b = z.object({
      on: z.boolean(), spend: z.coerce.number().positive('Enter the taka for 1 point').max(100000), value: z.coerce.number().positive('Enter what 1 point is worth').max(1000),
      min: z.coerce.number().int().min(0).max(100000), months: z.coerce.number().int().min(1).max(120),
      departments: z.array(z.object({ id, points_rate: z.union([z.literal(0), z.literal(0.5), z.literal(1)]) })).default([]),
    }).parse(req.body);
    const by = preparedBy(req);
    await tx(async (c) => {
      const old = await pointRules(c);
      await c.query('UPDATE shop_settings SET points_on = $1, points_spend = $2, point_value = $3, points_min = $4, points_months = $5', [b.on, b.spend, b.value, b.min, b.months]);
      for (const d of b.departments) await c.query('UPDATE departments SET points_rate = $2 WHERE id = $1', [d.id, d.points_rate]);
      // Points already held keep their count; their worth in the books follows the new value.
      const held = await pointBalance(c, null);
      if (old.value !== b.value && held) {
        const r = (await c.query('INSERT INTO point_revalues (old_value, new_value, points, prepared_by) VALUES ($1, $2, $3, $4) RETURNING id', [old.value, b.value, held, by])).rows[0];
        await postDoc(c, 'points_revalue', r.id, { by });
      }
    });
    res.status(204).end();
  });

  app.get('/api/customers/:id/points', async (req, res) => {
    const cid = id.parse(req.params.id);
    await tx((c) => expirePoints(c, cid, preparedBy(req)));
    const rules = await pointRules(pool);
    const history = (await pool.query(`
      SELECT 'sale' AS kind, s.invoice_no AS no, s.created_at AS at, s.points_earned AS earned, s.points_used AS used, s.voided_at IS NOT NULL AS cancelled
        FROM sales s WHERE s.customer_id = $1 AND (s.points_earned > 0 OR s.points_used > 0)
      UNION ALL SELECT 'return', r.return_no, r.created_at, -r.points_taken, -r.points_back, false
        FROM returns r JOIN sales s ON s.id = r.sale_id WHERE s.customer_id = $1 AND (r.points_taken > 0 OR r.points_back > 0)
      UNION ALL SELECT 'expired', '', e.created_at, 0, e.points, false FROM point_expiries e WHERE e.customer_id = $1
      ORDER BY at DESC LIMIT 100`, [cid])).rows;
    res.json({ points: await pointBalance(pool, cid), worth: Math.round((await pointBalance(pool, cid)) * rules.value * 100) / 100, rules, history });
  });
}
