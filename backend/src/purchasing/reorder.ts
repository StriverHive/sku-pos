// Re-order suggestions (Setup → Features): how much of each item to buy, worked out from how fast it sells,
// the supplier's delivery days and order days, safety stock, packs, expiry and "expect more" on categories.
// Each store is worked out on its own stock and sales. Suggestions only ever make draft orders a person sends.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx, shopToday } from '../core/db.js';
import { loadUnits, nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { fail, id } from '../core/util.js';
import { featureOn, featureRules } from '../settings/features.js';
import { registerJob } from '../core/automations.js';

export type ReorderRules = Awaited<ReturnType<typeof featureRules<'reorder'>>>;
export type Status = 'urgent' | 'due' | 'new' | 'slow' | 'ok';

/** One item's numbers, as the calculation needs them. sold / out: one entry per day, oldest first (the last full days). */
export type Input = { pack: number; stock: number; on_order: number; mode: 'auto' | 'minmax'; min: number; max: number | null; age_days: number;
  lead: number; gap: number; boost: number; life_days: number | null; sold: number[]; out: boolean[] };
export type Plan = { speed: number; days_left: number | null; base_qty: number; qty: number; need: number; status: Status; why: string };  // need: base units short, before packs

const r1 = (n: number) => Math.round(n * 10) / 10;

/** The suggestion for one item. Pure: the self-check test calls it directly. */
export function plan(i: Input, R: ReorderRules): Plan {
  const L = i.sold.length, w = { off: 1, mild: 2, strong: 4 }[R.recent];
  let num = 0, den = 0;
  for (let d = 0; d < L; d++) {
    if (L - d > i.age_days) continue;               // the item did not exist yet
    if (R.skip_out && i.out[d]) continue;           // sold out: says nothing about demand
    const k = d >= L - 7 ? w : 1;
    num += k * i.sold[d]; den += k;
  }
  const speed = den ? num / den : 0;
  const have = i.stock + i.on_order;
  const days_left = speed > 0 ? i.stock / speed : null;
  const urgent = speed > 0 && have / speed < i.lead;
  const packs = (q: number) => q <= 0 ? 0 : R.round === 'always' ? Math.ceil(q / i.pack) : Math.max(q % i.pack >= i.pack / 2 ? Math.ceil(q / i.pack) : Math.floor(q / i.pack), 0);
  const out = (base: number, status: Status, why: string): Plan => {
    const qty = packs(base);
    return { speed, days_left, base_qty: qty * i.pack, qty, need: Math.max(0, Math.ceil(base)), status: qty ? (urgent ? 'urgent' : status === 'ok' ? 'due' : status) : status === 'due' ? 'ok' : status, why };
  };
  const minmax = (status: Status, label: string) => {
    const max = Math.max(i.max ?? i.min * 2, i.min);
    if (i.min === 0 && i.max === null) return out(have <= 0 && speed > 0 ? 1 : 0, status, `${label}: set a min and max on the product`);
    return have <= i.min ? out(Math.max(max - have, 1), status, `${label}: at or below min ${i.min}, order up to max ${max}`) : out(0, status, `${label}: above min ${i.min}`);
  };
  if (i.age_days < R.new_days)
    return i.min > 0 ? minmax('new', `New item (${i.age_days} days)`) : out(0, 'new', `New item: only ${i.age_days} day${i.age_days === 1 ? '' : 's'} of sales, decide yourself`);
  if (i.mode === 'minmax') return minmax('ok', 'Fixed min / max');
  if (speed * 7 < R.slow_week) return minmax('slow', `Slow seller (${r1(speed * 7)} a week)`);
  const days = i.lead + i.gap + R.safety_days;
  let need = speed * days * (1 + i.boost / 100);
  let capped = '';
  if (i.life_days && i.life_days > 0) {
    const cap = speed * i.life_days * R.shelf_pct / 100;
    if (cap < need) { need = cap; capped = `, kept to what sells before expiry (${Math.round(i.life_days)} days)`; }
  }
  const short = Math.ceil(need - have);
  const why = `Sells ${r1(speed)} a day; needs ${days} days (delivery ${i.lead} + order gap ${i.gap} + safety ${R.safety_days})${i.boost ? `, ${i.boost > 0 ? '+' : ''}${i.boost}% expected` : ''}${capped}`;
  return out(short, 'ok', urgent ? `Runs out in ${r1(days_left ?? 0)} days, delivery takes ${i.lead}. ${why}` : why);
}

export type Row = { variant_id: number; sku: string; product_name: string; options: string; supplier_id: number | null; supplier: string | null; category_id: number;
  variant_unit_id: number; pack: number; unit: string; measure: unknown; stock: number; on_order: number; unit_price: number; mode: string; skipped: boolean; due_today: boolean } & Plan;

/** Suggestions for one store (null = the whole shop together). */
export async function suggestions(c: Db, o: { warehouseId: number | null; supplierIds?: number[]; categoryIds?: number[] } = { warehouseId: null }) {
  const R = await featureRules(c, 'reorder');
  const today = shopToday(), dow = new Date(today + 'T12:00').getDay();
  const main = Number((await c.query('SELECT min(id) AS id FROM warehouses WHERE is_active')).rows[0].id);
  const W = o.warehouseId;
  const items = (await c.query(`
    SELECT v.id AS variant_id, v.sku, p.name AS product_name, COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv
        JOIN attribute_values av ON av.id = vv.attribute_value_id JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options,
      p.supplier_id, s.name AS supplier, s.lead_days, s.order_days, p.category_id, v.reorder_mode AS mode, v.reorder_level, v.max_level, v.cost_price,
      (current_date - v.created_at::date) AS age_days, big.id AS variant_unit_id, big.quantity AS pack, bu.name AS unit,
      (SELECT json_build_object('code', mu.code, 'size', mu.size::float) FROM units mu WHERE mu.id = p.measure_unit_id) AS measure,
      CASE WHEN $1::int IS NULL THEN v.stock_quantity ELSE COALESCE((SELECT l.quantity FROM stock_levels l WHERE l.variant_id = v.id AND l.warehouse_id = $1), 0) END AS stock,
      COALESCE((SELECT sum((l.quantity - l.received_qty) * lu.quantity) FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.po_id
        JOIN variant_units lu ON lu.id = l.variant_unit_id WHERE l.variant_id = v.id AND po.status IN ('draft', 'sent', 'partial') AND l.quantity > l.received_qty
          AND ($1::int IS NULL OR po.warehouse_id = $1 OR (po.warehouse_id IS NULL AND $1 = $2))), 0)::int
        -- goods on the way to this store (a transfer sent, not yet confirmed) count as coming
        + CASE WHEN $1::int IS NULL THEN 0 ELSE COALESCE((SELECT sum(tl.sent_qty - tl.received_qty - tl.damaged_qty) FROM stock_transfer_lines tl
            JOIN stock_transfers t ON t.id = tl.transfer_id WHERE t.status = 'sent' AND t.to_id = $1 AND tl.variant_id = v.id), 0)::int END AS on_order,
      (SELECT avg(b.expiry_date - b.created_at::date)::float FROM batches b WHERE b.variant_id = v.id AND b.expiry_date IS NOT NULL AND b.created_at > now() - interval '365 days') AS life_days,
      EXISTS (SELECT 1 FROM reorder_skips k WHERE k.variant_id = v.id AND k.removed_at IS NULL AND k.until >= current_date AND (k.warehouse_id IS NULL OR k.warehouse_id = $1)) AS skipped
    FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN suppliers s ON s.id = p.supplier_id
    JOIN LATERAL (SELECT * FROM variant_units x WHERE x.variant_id = v.id ORDER BY x.quantity DESC LIMIT 1) big ON true JOIN units bu ON bu.id = big.unit_id
    WHERE v.is_active AND p.is_active AND v.reorder_mode <> 'off'
      AND ($3::bigint[] IS NULL OR p.supplier_id = ANY($3)) AND ($4::bigint[] IS NULL OR p.category_id = ANY($4) OR p.category_id IN (
        WITH RECURSIVE down AS (SELECT id FROM categories WHERE id = ANY($4) UNION SELECT c.id FROM categories c JOIN down ON c.parent_id = down.id) SELECT id FROM down))
    ORDER BY s.name NULLS LAST, p.name, v.sku`, [W, main, o.supplierIds?.length ? o.supplierIds : null, o.categoryIds?.length ? o.categoryIds : null])).rows;
  // Sales and stock changes per item per day, on the shop's clock, for the last full days and today.
  const moves = (await c.query(`SELECT variant_id, (current_date - created_at::date) AS ago, sum(change)::int AS net,
      COALESCE(-sum(change) FILTER (WHERE reason IN ('sale', 'sale_void', 'return')), 0)::int AS sold
    FROM stock_movements WHERE created_at >= current_date - $1::int AND ($2::int IS NULL OR warehouse_id = $2) GROUP BY 1, 2`, [R.lookback, W])).rows;
  const by = new Map<number, Map<number, { net: number; sold: number }>>();
  for (const m of moves) { if (!by.has(m.variant_id)) by.set(m.variant_id, new Map()); by.get(m.variant_id)!.set(m.ago, { net: m.net, sold: Math.max(0, m.sold) }); }
  const cats = new Map((await c.query('SELECT id, parent_id, boost_pct, boost_until FROM categories')).rows.map((x) => [Number(x.id), x]));
  const boostOf = (cat: number) => {
    for (let k: number | null = cat, n = 0; k && n < 20; n++) {
      const x = cats.get(k); if (!x) break;
      if (x.boost_pct && x.boost_until && x.boost_until >= today) return Number(x.boost_pct);
      k = x.parent_id ? Number(x.parent_id) : null;
    }
    return 0;
  };
  return items.map((x): Row => {
    const days = by.get(Number(x.variant_id)) ?? new Map();
    // Walk back from today's stock: the balance at the end of each day tells whether it was sold out.
    const sold: number[] = [], out: boolean[] = [];
    let end = x.stock - (days.get(0)?.net ?? 0);
    for (let ago = 1; ago <= R.lookback; ago++) {
      const d = days.get(ago) ?? { net: 0, sold: 0 };
      const start = end - d.net;
      sold.unshift(d.sold); out.unshift(d.sold === 0 && Math.min(start, end) <= 0);
      end = start;
    }
    const gap = x.order_days?.length ? Math.round(7 / x.order_days.length) : R.gap_days;
    const p = plan({ pack: x.pack, stock: x.stock, on_order: x.on_order, mode: x.mode, min: x.reorder_level, max: x.max_level, age_days: x.age_days,
      lead: x.lead_days ?? R.lead_days, gap, boost: boostOf(Number(x.category_id)), life_days: x.life_days, sold, out }, R);
    return { variant_id: Number(x.variant_id), sku: x.sku, product_name: x.product_name, options: x.options, supplier_id: x.supplier_id, supplier: x.supplier,
      category_id: Number(x.category_id), variant_unit_id: Number(x.variant_unit_id), pack: x.pack, unit: x.unit, measure: x.measure, stock: x.stock, on_order: x.on_order,
      unit_price: Math.round(x.cost_price * x.pack * 100) / 100, mode: x.mode, skipped: x.skipped, due_today: !x.order_days?.length || x.order_days.includes(dow), ...p };
  });
}

/** Draft purchase orders, one per supplier, from suggestion lines. The suggestion is kept on each line. */
export async function makeDrafts(c: Db, o: { lines: { variant_unit_id: number; quantity: number; suggested_qty: number | null }[]; warehouseId: number | null; note: string; by: string; automationId?: number | null }) {
  const units = await loadUnits(c, o.lines.map((l) => l.variant_unit_id));
  const sup = new Map((await c.query('SELECT v.id, p.supplier_id, v.cost_price FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1)',
    [[...units.values()].map((u) => u.variant_id)])).rows.map((x) => [Number(x.id), x]));
  const groups = new Map<number, typeof o.lines>();
  const none: string[] = [];
  for (const l of o.lines) {
    const u = units.get(l.variant_unit_id) ?? fail(400, `Unknown item ${l.variant_unit_id}`);
    const s = sup.get(u.variant_id)?.supplier_id;
    if (!s) { none.push(u.name); continue; }
    if (!groups.has(Number(s))) groups.set(Number(s), []);
    groups.get(Number(s))!.push(l);
  }
  if (none.length) fail(400, `No usual supplier for ${[...new Set(none)].join(', ')}. Set one on the product first`);
  const made: { id: number; po_no: string; supplier_id: number; lines: number }[] = [];
  for (const [s, ls] of groups) {
    const po_no = await nextNo(c, 'PO');
    const po = (await c.query(`INSERT INTO purchase_orders (po_no, supplier_id, status, note, prepared_by, warehouse_id, automation_id) VALUES ($1, $2, 'draft', $3, $4, $5, $6) RETURNING id`,
      [po_no, s, o.note, o.by, o.warehouseId, o.automationId ?? null])).rows[0];
    for (const l of ls) {
      const u = units.get(l.variant_unit_id)!;
      await c.query('INSERT INTO purchase_order_lines (po_id, variant_unit_id, variant_id, quantity, unit_price, suggested_qty) VALUES ($1, $2, $3, $4, $5, $6)',
        [po.id, l.variant_unit_id, u.variant_id, l.quantity, Math.round(Number(sup.get(u.variant_id)!.cost_price) * u.quantity * 100) / 100, l.suggested_qty]);
    }
    made.push({ id: Number(po.id), po_no, supplier_id: s, lines: ls.length });
  }
  return made;
}

const toOrder = (r: Row) => r.qty > 0 && !r.skipped && (r.status === 'urgent' || r.status === 'due' || r.status === 'slow' || r.status === 'new');

// The automation job: "Morning order list" (draft orders) and "Running-out alert" (tell only).
registerJob('reorder', async (c, rule, dry) => {
  if (!(await featureOn(c, 'reorder'))) return { ok: false, summary: 'Re-order suggestions are turned off in Setup → Features' };
  const f = rule.filter as { supplier_ids?: number[]; category_ids?: number[]; warehouse_id?: number | null; only_urgent?: boolean };
  const stores = f.warehouse_id ? [f.warehouse_id] : (await c.query('SELECT id FROM warehouses WHERE is_active ORDER BY id')).rows.map((x) => Number(x.id));
  let rows: (Row & { warehouse_id: number })[] = [];
  for (const w of stores) rows.push(...(await suggestions(c, { warehouseId: w, supplierIds: f.supplier_ids, categoryIds: f.category_ids })).map((r) => ({ ...r, warehouse_id: w })));
  rows = rows.filter(toOrder).filter((r) => !f.only_urgent || r.status === 'urgent');
  if (rule.run_when === 'order_days') rows = rows.filter((r) => r.due_today || r.status === 'urgent');
  if (rule.run_when === 'running_out') rows = rows.filter((r) => r.status === 'urgent');
  const urgent = rows.filter((r) => r.status === 'urgent').length;
  const items = rows.map((r) => ({ name: `${r.product_name}${r.options ? ` ${r.options}` : ''}`, qty: r.qty, unit: r.unit, status: r.status, warehouse_id: r.warehouse_id, supplier: r.supplier }));
  if (rule.action === 'tell' || dry) {
    const summary = rows.length ? `${rows.length} item${rows.length === 1 ? '' : 's'} to order${urgent ? `, ${urgent} running out before delivery` : ''}` : 'Nothing to order';
    return { ok: true, summary: dry && rule.action === 'draft' && rows.length ? `Would make draft orders: ${summary}` : summary, detail: { items } };
  }
  // At most one order a day per supplier and store from automations; items without a usual supplier are only listed.
  const doneToday = new Set((await c.query(`SELECT supplier_id || ':' || COALESCE(warehouse_id, 0) AS k FROM purchase_orders WHERE automation_id IS NOT NULL AND created_at::date = current_date`)).rows.map((x) => x.k));
  const left = rows.filter((r) => r.supplier_id && !doneToday.has(`${r.supplier_id}:${r.warehouse_id}`));
  const made: Awaited<ReturnType<typeof makeDrafts>> = [];
  for (const w of stores) {
    const ls = left.filter((r) => r.warehouse_id === w);
    if (ls.length) made.push(...await makeDrafts(c, { lines: ls.map((r) => ({ variant_unit_id: r.variant_unit_id, quantity: r.qty, suggested_qty: r.qty })), warehouseId: w,
      note: `Made by automation: ${rule.name}. Check and send`, by: 'Automation', automationId: rule.id }));
  }
  const noSup = rows.filter((r) => !r.supplier_id).length;
  return { ok: true, summary: made.length ? `${made.length} draft order${made.length === 1 ? '' : 's'} made (${made.map((m) => m.po_no).join(', ')})${noSup ? `; ${noSup} item${noSup === 1 ? '' : 's'} without a usual supplier` : ''}`
    : rows.length ? 'Nothing new: today\'s orders are already made' : 'Nothing to order', detail: { items, orders: made } };
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const store = (q: unknown) => z.object({ warehouse_id: id.nullish() }).parse(q).warehouse_id ?? null;

export function registerReorder(app: Express) {
  const on = async () => { if (!(await featureOn(pool, 'reorder'))) fail(409, 'Re-order suggestions are turned off in Setup → Features'); };

  app.get('/api/reorder', async (req, res) => {
    await on();
    const q = z.object({ warehouse_id: id.optional(), supplier_id: id.optional(), category_id: id.optional() }).parse(req.query);
    const warehouses = (await pool.query('SELECT id, name, branch_id FROM warehouses WHERE is_active ORDER BY id')).rows;
    const W = q.warehouse_id ?? (warehouses.length ? Number(warehouses[0].id) : null);
    const rows = await suggestions(pool, { warehouseId: W, supplierIds: q.supplier_id ? [q.supplier_id] : undefined, categoryIds: q.category_id ? [q.category_id] : undefined });
    const suppliers = (await pool.query('SELECT id, name, phone, lead_days, order_days, min_order FROM suppliers ORDER BY name')).rows;
    const boosts = (await pool.query(`SELECT id, name, boost_pct, boost_until FROM categories WHERE boost_pct <> 0 AND boost_until >= current_date ORDER BY name`)).rows;
    const skips = (await pool.query(`SELECT k.*, p.name AS product_name, v.sku FROM reorder_skips k JOIN variants v ON v.id = k.variant_id JOIN products p ON p.id = v.product_id
      WHERE k.removed_at IS NULL AND k.until >= current_date AND (k.warehouse_id IS NULL OR k.warehouse_id = $1) ORDER BY k.until`, [W])).rows;
    res.json({ warehouse_id: W, warehouses, rows, suppliers, boosts, skips, rules: await featureRules(pool, 'reorder') });
  });

  // The running-out card on the Dashboard: every store.
  app.get('/api/reorder/summary', async (_req, res) => {
    if (!(await featureOn(pool, 'reorder')) || !(await featureRules(pool, 'reorder')).dashboard) return res.json(null);
    let urgent = 0, due = 0;
    for (const w of (await pool.query('SELECT id FROM warehouses WHERE is_active')).rows) {
      for (const r of (await suggestions(pool, { warehouseId: Number(w.id) })).filter(toOrder)) { if (r.status === 'urgent') urgent++; else due++; }
    }
    res.json({ urgent, due });
  });

  app.post('/api/reorder/orders', async (req, res) => {
    await on();
    const b = z.object({ warehouse_id: id.nullish(), lines: z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive(), suggested_qty: z.coerce.number().int().min(0).nullish() })).min(1) }).parse(req.body);
    if (new Set(b.lines.map((l) => l.variant_unit_id)).size !== b.lines.length) fail(400, 'The same item is listed twice');
    const made = await tx((c) => makeDrafts(c, { lines: b.lines.map((l) => ({ ...l, suggested_qty: l.suggested_qty ?? null })), warehouseId: b.warehouse_id ?? null, note: 'From Buying → What to buy', by: preparedBy(req) }));
    res.status(201).json(made);
  });

  app.post('/api/reorder/skip', async (req, res) => {
    const b = z.object({ variant_id: id, warehouse_id: id.nullish(), until: date, reason: z.string().trim().min(2, 'Say why').max(150) }).parse(req.body);
    if (b.until < shopToday()) fail(400, 'Pick a date from today on');
    await pool.query('INSERT INTO reorder_skips (variant_id, warehouse_id, until, reason, skipped_by) VALUES ($1, $2, $3, $4, $5)', [b.variant_id, b.warehouse_id ?? null, b.until, b.reason, preparedBy(req)]);
    res.status(204).end();
  });
  app.post('/api/reorder/skips/:id/remove', async (req, res) => {
    const r = await pool.query('UPDATE reorder_skips SET removed_at = now() WHERE id = $1 AND removed_at IS NULL', [id.parse(req.params.id)]);
    if (!r.rowCount) fail(404, 'Not found');
    res.status(204).end();
  });

  // "Expect more sales" on a category, e.g. +50% until Eid. 0 removes it.
  app.post('/api/reorder/boost', async (req, res) => {
    const b = z.object({ category_id: id, pct: z.coerce.number().int().min(-90).max(500), until: date.nullish() }).parse(req.body);
    if (b.pct && !b.until) fail(400, 'Pick until when');
    const r = await pool.query('UPDATE categories SET boost_pct = $2, boost_until = $3 WHERE id = $1', [b.category_id, b.pct, b.pct ? b.until : null]);
    if (!r.rowCount) fail(404, 'Category not found');
    res.status(204).end();
  });

  // A supplier's ordering terms.
  app.post('/api/suppliers/:id/terms', async (req, res) => {
    const b = z.object({ lead_days: z.coerce.number().int().min(0).max(120).nullable(), order_days: z.array(z.number().int().min(0).max(6)).max(7).nullable(),
      min_order: z.coerce.number().min(0).max(1e9).default(0) }).parse(req.body);
    const r = await pool.query('UPDATE suppliers SET lead_days = $2, order_days = $3, min_order = $4 WHERE id = $1',
      [id.parse(req.params.id), b.lead_days, b.order_days?.length ? [...new Set(b.order_days)].sort() : null, b.min_order]);
    if (!r.rowCount) fail(404, 'Supplier not found');
    res.status(204).end();
  });

  // Reports → Suggested vs ordered: where people ordered much more or less than suggested.
  app.get('/api/reorder/report', async (req, res) => {
    const q = z.object({ from: date, to: date }).parse(req.query);
    res.json((await pool.query(`SELECT l.id, o.po_no, o.status, o.created_at, o.prepared_by, a.name AS automation, s.name AS supplier, p.name AS product_name, v.sku, u.name AS unit,
        l.suggested_qty, l.quantity, l.received_qty, l.unit_price
      FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.po_id LEFT JOIN suppliers s ON s.id = o.supplier_id LEFT JOIN automations a ON a.id = o.automation_id
      JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id JOIN variant_units vu ON vu.id = l.variant_unit_id JOIN units u ON u.id = vu.unit_id
      WHERE l.suggested_qty IS NOT NULL AND o.status <> 'cancelled' AND o.created_at::date BETWEEN $1 AND $2 ORDER BY o.id DESC, l.id`, [q.from, q.to])).rows);
  });
}
