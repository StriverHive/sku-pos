// Purchase orders (what we asked for) and goods receipts (what actually came).
// Only a goods receipt changes stock; a purchase order is a promise.
import type { Express } from 'express';
import { postDoc, voidDoc } from '../accounting/postings.js';
import { z } from 'zod';
import { pool, tx, shopToday } from '../core/db.js';
import { type Db, expiryDate, loadUnits, moveStock, nextNo, preparedBy, reverseDoc, storeOf } from '../inventory/stock.js';
import { fail, id, money } from '../core/util.js';
import { featureOn, featureRules } from '../settings/features.js';
import { setPrice, soldOut, startWaiting, suggest } from '../catalog/prices.js';
import { type Split, splitBody, splitDelivery } from './split.js';
import { cancelTransfer } from '../inventory/transfers.js';

const options = (v: string) => `COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv
  JOIN attribute_values av ON av.id = vv.attribute_value_id JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = ${v}.id), '')`;

const OPEN = ['draft', 'sent', 'partial'];

type BatchLine = { batch_no?: string; expiry: string; quantity: number }; // quantity in the line's unit (e.g. cartons)
type GrnLine = { po_line_id: number; variant_unit_id: number; variant_id: number; pack: number; accepted: number; rejected: number; reason: string; unit_cost: number;
  batches?: BatchLine[] };

const batchLine = z.object({ batch_no: z.string().trim().max(40).optional(), expiry: z.string().trim().min(1, 'Enter the expiry date'), quantity: z.coerce.number().int().positive() });
const priceFix = z.array(z.object({ variant_unit_id: id, selling_price: money })).default([]);

// Batch-tracked items must say their expiry date(s); already-expired goods are refused at the door.
async function checkBatches(c: Db, lines: GrnLine[]) {
  const tracked = new Map<number, { sku: string; name: string }>((await c.query(
    'SELECT v.id, v.sku, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1) AND p.track_batch',
    [lines.map((l) => l.variant_id)])).rows.map((r) => [r.id, r]));
  const today = shopToday();
  for (const l of lines) {
    const t = tracked.get(l.variant_id);
    if (!t) { if (l.batches?.length) fail(400, 'Batches were given for an item that does not track them'); continue; }
    if (!l.accepted) continue;
    const bs = l.batches ?? [];
    if (!bs.length) fail(400, `Enter the expiry date for ${t.name} (${t.sku})`);
    if (bs.reduce((s, b) => s + b.quantity, 0) !== l.accepted) fail(400, `The batches of ${t.name} must add up to the ${l.accepted} accepted`);
    for (const b of bs) {
      let d = '';
      try { d = expiryDate(b.expiry); } catch (e) { fail(400, `${t.name}: ${(e as Error).message}`); }
      if (d < today) fail(400, `${t.name}: batch expiring ${d} has already expired. Refuse it instead of accepting it`);
    }
  }
}

// New cost vs selling price, before the goods go in. Asks (409 price_check) when the cost rose more than the rule's % or the
// profit falls below the shop's minimum (Setup → Features → Price check on cost change; off = only the minimum, as before),
// and when it fell, if the rule says so. Prices typed in the box go through setPrice, so they may wait for drawer closing.
// Every cost that differs is recorded in cost_changes with what was done.
async function priceCheck(c: Db, lines: GrnLine[], o: { confirm: boolean; prices: z.infer<typeof priceFix>; by: string; doc: string }) {
  const cost = new Map<number, number>();
  for (const l of lines) if (l.accepted > 0) cost.set(l.variant_id, Math.max(cost.get(l.variant_id) ?? 0, l.unit_cost / l.pack));
  if (!cost.size) return;
  const on = await featureOn(c, 'price_check');
  const r = await featureRules(c, 'price_check');
  const min = Number((await c.query('SELECT min_margin_pct FROM shop_settings')).rows[0].min_margin_pct);
  // per: base units one selling unit holds (a "per kg" price of an item kept in grams holds 1000).
  const units = (await c.query(`SELECT vu.id AS variant_unit_id, vu.variant_id, vu.quantity AS pack,
      CASE WHEN p.measure_unit_id IS NOT NULL AND vu.quantity = 1 THEN mu.size ELSE vu.quantity END AS per, vu.selling_price, vu.mrp, v.cost_price, v.stock_quantity, v.sku, p.name,
      u.name AS unit, (SELECT new_price FROM price_changes w WHERE w.variant_unit_id = vu.id AND w.status = 'waiting') AS waiting_price
    FROM variant_units vu JOIN variants v ON v.id = vu.variant_id JOIN products p ON p.id = v.product_id JOIN units u ON u.id = vu.unit_id
    LEFT JOIN units mu ON mu.id = p.measure_unit_id
    WHERE vu.variant_id = ANY($1) ORDER BY v.sku, vu.quantity`, [[...cost.keys()]])).rows;
  const ask = units.flatMap((u) => {
    const per = Number(u.per), oldCost = Number(u.cost_price) * per, newCost = cost.get(u.variant_id)! * per, price = Number(u.selling_price);
    if (!(oldCost > 0) || Math.abs(newCost - oldCost) < 0.005) return [];
    const change = (newCost - oldCost) / oldCost * 100;
    const margin = price > 0 ? ((price - newCost) / price) * 100 : -100;
    const below = change > 0 && margin < min;
    const asked = below || (on && (change > r.rise_pct || (r.tell_drop && change < -r.rise_pct)));
    if (!asked) return [];
    const oldMargin = price > 0 ? (price - oldCost) / price : 0;
    const mrp = u.mrp === null ? null : Number(u.mrp);
    return [{ variant_unit_id: Number(u.variant_unit_id), variant_id: Number(u.variant_id), sku: u.sku, name: u.name, unit: u.unit, pack: u.pack, selling_price: price, mrp,
      waiting_price: u.waiting_price === null ? null : Number(u.waiting_price), stock: u.stock_quantity,
      old_cost: Math.round(oldCost * 100) / 100, new_cost: Math.round(newCost * 100) / 100, change: Math.round(change * 10) / 10,
      margin: Math.round(margin * 10) / 10, below_min: below, suggested: suggest(newCost, oldMargin, min, on ? r.round_to : '1', mrp) }];
  });
  if (ask.length && !o.confirm) {
    const up = ask.filter((x) => x.change > 0).length;
    fail(409, up ? `${up} item${up > 1 ? 's' : ''} cost more than before. Change the selling price?` : 'Some items cost less than before. Change the selling price?',
      { price_check: ask, min_margin: min, confirm: true, waits: (await featureOn(c, 'price_wait')) && !!(await c.query('SELECT 1 FROM drawer_sessions WHERE closed_at IS NULL LIMIT 1')).rowCount });
  }
  const changed = new Set<number>();
  for (const p of o.prices) {
    const u = units.find((x) => Number(x.variant_unit_id) === p.variant_unit_id);
    if (!u) fail(400, `Unit ${p.variant_unit_id} is not in this delivery`);
    const up = cost.get(u.variant_id)! > Number(u.cost_price);
    const res = await setPrice(c, { unitId: p.variant_unit_id, price: p.selling_price, reason: `Cost went ${up ? 'up' : 'down'} (${o.doc})`, by: o.by });
    if (res.status !== 'same') changed.add(Number(u.variant_id));
  }
  const asked = new Set(ask.map((x) => x.variant_id));
  for (const [vid, unit] of cost) {
    const old = Number(units.find((x) => Number(x.variant_id) === vid)?.cost_price ?? 0);
    if (Math.abs(unit - old) * 100 < 0.05) continue;
    await c.query('INSERT INTO cost_changes (variant_id, old_cost, new_cost, doc, action, prepared_by) VALUES ($1, $2, $3, $4, $5, $6)',
      [vid, old, unit, o.doc.slice(0, 40), changed.has(vid) ? 'changed' : asked.has(vid) ? 'kept' : 'not_asked', o.by]);
  }
}

// Writes one goods receipt and puts the accepted goods into stock at their cost (blended into the average).
async function postGrn(c: Db, o: { poId: number; supplierId: number | null; challan: string | null; lines: GrnLine[]; by: string; warehouseId?: number | null; split?: Split }) {
  await checkBatches(c, o.lines);
  const wh = await storeOf(c, o.warehouseId);
  const no = await nextNo(c, 'GRN');
  const r = (await c.query('INSERT INTO receipts (grn_no, po_id, prepared_by, supplier_id, bill_no, warehouse_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [no, o.poId, o.by, o.supplierId, o.challan, wh])).rows[0];
  const empty = await soldOut(c, o.lines.filter((l) => l.accepted > 0).map((l) => l.variant_id));
  for (const l of o.lines) {
    await c.query(`INSERT INTO receipt_lines (receipt_id, po_line_id, variant_unit_id, variant_id, quantity, base_quantity, rejected_qty, reject_reason, unit_cost)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [r.id, l.po_line_id, l.variant_unit_id, l.variant_id, l.accepted, l.accepted * l.pack, l.rejected, l.reason, l.unit_cost]);
    if (l.accepted > 0)
      await moveStock(c, { variantId: l.variant_id, change: l.accepted * l.pack, reason: 'receipt', doc: { type: 'receipt', id: r.id, no },
        unitCost: l.unit_cost / l.pack, by: o.by, warehouseId: wh, batches: l.batches?.map((b) => ({ ...b, quantity: b.quantity * l.pack })) });
    await c.query('UPDATE purchase_order_lines SET received_qty = received_qty + $2, rejected_qty = rejected_qty + $3 WHERE id = $1',
      [l.po_line_id, l.accepted, l.rejected]);
  }
  await postDoc(c, 'receipt', r.id, { by: o.by });
  // An item with no stock anywhere sells at its new price from this delivery on (nobody is selling the old stock).
  if (empty.length) await startWaiting(c, { variantIds: empty }, 'delivery');
  // Split deliveries to branches: each other store's share leaves at once as a transfer.
  const transfers = await splitDelivery(c, { receiptId: Number(r.id), grnNo: no, from: wh, split: o.split ?? [], lines: o.lines, by: o.by });
  return { ...r, transfers };
}

// Status follows the lines: nothing received → sent, some → partial, everything → received.
const refreshStatus = (c: Db, poId: number) => c.query(`
  UPDATE purchase_orders o SET status = CASE
      WHEN NOT EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.po_id = o.id AND l.received_qty < l.quantity) THEN 'received'
      WHEN EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.po_id = o.id AND (l.received_qty > 0 OR l.rejected_qty > 0)) THEN 'partial'
      ELSE 'sent' END
  WHERE o.id = $1 AND o.status IN ('sent', 'partial', 'received') AND NOT o.is_quick`, [poId]);

const poLine = z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive(), unit_price: money });
const poBody = z.object({
  supplier_id: id,
  expected_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal('')).transform((d) => d || null),
  note: z.string().trim().max(300).default(''),
  lines: z.array(poLine).min(1),
  send: z.boolean().default(false),
});

async function writeLines(c: Db, poId: number, lines: z.infer<typeof poLine>[]) {
  if (new Set(lines.map((l) => l.variant_unit_id)).size !== lines.length) fail(400, 'The same item and unit is listed twice');
  const units = await loadUnits(c, lines.map((l) => l.variant_unit_id));
  for (const l of lines) {
    const u = units.get(l.variant_unit_id) ?? fail(400, `Unknown unit ${l.variant_unit_id}`);
    await c.query('INSERT INTO purchase_order_lines (po_id, variant_unit_id, variant_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)',
      [poId, l.variant_unit_id, u.variant_id, l.quantity, l.unit_price]);
  }
}

async function poById(poId: number) {
  const po = (await pool.query(`SELECT o.*, s.name AS supplier, s.phone AS supplier_phone, s.address AS supplier_address
    FROM purchase_orders o LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = $1`, [poId])).rows[0];
  if (!po) return fail(404, 'Purchase order not found');
  po.lines = (await pool.query(`
    SELECT l.*, v.sku, p.name AS product_name, p.track_batch, ${options('v')} AS options, u.name AS unit, vu.quantity AS pack,
           base.name AS base_unit, v.stock_quantity, v.cost_price
    FROM purchase_order_lines l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
    JOIN variant_units vu ON vu.id = l.variant_unit_id JOIN units u ON u.id = vu.unit_id
    JOIN variant_units bvu ON bvu.variant_id = v.id AND bvu.quantity = 1 JOIN units base ON base.id = bvu.unit_id
    WHERE l.po_id = $1 ORDER BY l.id`, [poId])).rows;
  po.advance = (await pool.query('SELECT COALESCE(sum(amount), 0) AS a FROM supplier_payments WHERE po_id = $1 AND voided_at IS NULL', [poId])).rows[0].a;
  po.receipts = (await pool.query('SELECT id, grn_no, bill_no, created_at, voided_at, prepared_by FROM receipts WHERE po_id = $1 ORDER BY id', [poId])).rows;
  return po;
}

const receiptSelect = `
  SELECT r.*, s.name AS supplier, s.phone AS supplier_phone, o.po_no, o.is_quick,
         COALESCE(sum(COALESCE(l.unit_cost, 0) * l.quantity), 0) AS total,
         json_agg(json_build_object('name', p.name, 'options', ${options('v')}, 'sku', v.sku, 'quantity', l.quantity,
           'rejected', l.rejected_qty, 'reason', l.reject_reason, 'unit', u.name, 'unit_cost', l.unit_cost,
           'ordered_price', pl.unit_price, 'ordered', pl.quantity,
           'batches', (SELECT json_agg(json_build_object('batch_no', b.batch_no, 'expiry_date', b.expiry_date, 'quantity', m.change / vu.quantity) ORDER BY m.id)
             FROM stock_movements m JOIN batches b ON b.id = m.batch_id
             WHERE m.doc_type = 'receipt' AND m.doc_id = r.id AND m.reason = 'receipt' AND m.variant_id = l.variant_id)) ORDER BY l.id) AS lines
  FROM receipts r LEFT JOIN suppliers s ON s.id = r.supplier_id LEFT JOIN purchase_orders o ON o.id = r.po_id
  JOIN receipt_lines l ON l.receipt_id = r.id LEFT JOIN purchase_order_lines pl ON pl.id = l.po_line_id
  JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
  JOIN variant_units vu ON vu.id = l.variant_unit_id JOIN units u ON u.id = vu.unit_id`;

export function registerPurchasing(app: Express) {
  app.get('/api/purchase-orders', async (req, res) => {
    const st = z.string().default('open').parse(req.query.status);
    const list = st === 'all' ? null : st === 'open' ? OPEN : [st];
    res.json((await pool.query(`
      SELECT o.*, s.name AS supplier, count(l.id)::int AS items,
             COALESCE(sum(l.quantity * l.unit_price), 0) AS total,
             COALESCE(sum(l.quantity), 0)::int AS ordered_qty, COALESCE(sum(LEAST(l.received_qty, l.quantity)), 0)::int AS received_qty
      FROM purchase_orders o LEFT JOIN suppliers s ON s.id = o.supplier_id LEFT JOIN purchase_order_lines l ON l.po_id = o.id
      WHERE ($1::text[] IS NULL OR o.status = ANY($1)) AND NOT o.is_quick
      GROUP BY o.id, s.name ORDER BY o.id DESC LIMIT 200`, [list])).rows);
  });

  // "Create PO from low stock": items at or below their reorder level that are not already on order, per usual supplier.
  app.get('/api/purchase-orders/suggest', async (_req, res) => {
    const rows = (await pool.query(`
      SELECT v.id AS variant_id, v.sku, p.name AS product_name, ${options('v')} AS options, p.supplier_id, s.name AS supplier,
             v.stock_quantity, v.reorder_level, v.cost_price, big.id AS variant_unit_id, big.quantity AS pack, bu.name AS unit,
             COALESCE((SELECT sum((l.quantity - l.received_qty) * lu.quantity) FROM purchase_order_lines l
               JOIN purchase_orders o ON o.id = l.po_id JOIN variant_units lu ON lu.id = l.variant_unit_id
               WHERE l.variant_id = v.id AND o.status IN ('draft', 'sent', 'partial') AND l.quantity > l.received_qty), 0)::int AS on_order
      FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN suppliers s ON s.id = p.supplier_id
      JOIN LATERAL (SELECT * FROM variant_units x WHERE x.variant_id = v.id ORDER BY x.quantity DESC LIMIT 1) big ON true
      JOIN units bu ON bu.id = big.unit_id
      WHERE v.is_active AND p.is_active AND v.stock_quantity <= v.reorder_level
      ORDER BY s.name NULLS LAST, p.name, v.sku`)).rows;
    // Order enough to get back to twice the reorder level, in whole packs.
    res.json(rows.filter((r) => r.stock_quantity + r.on_order <= r.reorder_level).map((r) => ({
      ...r,
      quantity: Math.max(1, Math.ceil((Math.max(r.reorder_level * 2, 1) - r.stock_quantity - r.on_order) / r.pack)),
      unit_price: Math.round(r.cost_price * r.pack * 100) / 100,
    })));
  });

  app.get('/api/purchase-orders/:id', async (req, res) => {
    res.json(await poById(id.parse(req.params.id)));
  });

  app.post('/api/purchase-orders', async (req, res) => {
    const b = poBody.parse(req.body);
    const by = preparedBy(req);
    const po = await tx(async (c) => {
      const no = await nextNo(c, 'PO');
      const o = (await c.query(`INSERT INTO purchase_orders (po_no, supplier_id, status, expected_date, note, prepared_by, sent_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [no, b.supplier_id, b.send ? 'sent' : 'draft', b.expected_date, b.note, by, b.send ? new Date() : null])).rows[0];
      await writeLines(c, o.id, b.lines);
      return o;
    });
    res.status(201).json(await poById(po.id));
  });

  // Only a draft can be changed; once sent, the supplier has it.
  app.post('/api/purchase-orders/:id', async (req, res) => {
    const pid = id.parse(req.params.id);
    const b = poBody.parse(req.body);
    await tx(async (c) => {
      const o = (await c.query('SELECT status FROM purchase_orders WHERE id = $1 FOR UPDATE', [pid])).rows[0] ?? fail(404, 'Purchase order not found');
      if (o.status !== 'draft') fail(409, 'Only a draft can be edited');
      await c.query(`UPDATE purchase_orders SET supplier_id = $2, expected_date = $3, note = $4, status = $5, sent_at = $6 WHERE id = $1`,
        [pid, b.supplier_id, b.expected_date, b.note, b.send ? 'sent' : 'draft', b.send ? new Date() : null]);
      await c.query('DELETE FROM purchase_order_lines WHERE po_id = $1', [pid]); // a draft's lines were never received against
      await writeLines(c, pid, b.lines);
    });
    res.json(await poById(pid));
  });

  app.post('/api/purchase-orders/:id/send', async (req, res) => {
    const pid = id.parse(req.params.id);
    const r = await pool.query(`UPDATE purchase_orders SET status = 'sent', sent_at = now() WHERE id = $1 AND status = 'draft'`, [pid]);
    if (!r.rowCount) fail(409, 'Only a draft can be marked as sent');
    res.json(await poById(pid));
  });

  app.post('/api/purchase-orders/:id/cancel', async (req, res) => {
    const pid = id.parse(req.params.id);
    const r = await pool.query(`UPDATE purchase_orders o SET status = 'cancelled', closed_at = now() WHERE id = $1 AND status IN ('draft', 'sent')
      AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.po_id = o.id AND r.voided_at IS NULL)`, [pid]);
    if (!r.rowCount) fail(409, 'Only an order with nothing received yet can be cancelled; close it instead');
    res.json(await poById(pid));
  });

  // Stop waiting for the rest of a partly received order.
  app.post('/api/purchase-orders/:id/close', async (req, res) => {
    const pid = id.parse(req.params.id);
    const reason = z.string().trim().max(200).default('').parse(req.body?.reason);
    const r = await pool.query(`UPDATE purchase_orders SET status = 'closed', closed_at = now(), close_reason = $2 WHERE id = $1 AND status = 'partial'`, [pid, reason]);
    if (!r.rowCount) fail(409, 'Only a partly received order can be closed');
    res.json(await poById(pid));
  });

  app.post('/api/purchase-orders/:id/receive', async (req, res) => {
    const pid = id.parse(req.params.id);
    const b = z.object({
      challan_no: z.string().trim().max(50).optional(),
      confirm_over: z.boolean().default(false),
      warehouse_id: id.nullish(),
      lines: z.array(z.object({
        po_line_id: id,
        accepted: z.coerce.number().int().min(0),
        rejected: z.coerce.number().int().min(0).default(0),
        reject_reason: z.string().trim().max(100).default(''),
        unit_cost: money.optional(),
        batches: z.array(batchLine).optional(),
      })).min(1),
      confirm_price: z.boolean().default(false),
      prices: priceFix,
      split: splitBody,
    }).parse(req.body);
    const by = preparedBy(req);
    const grn = await tx(async (c) => {
      const po = (await c.query('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [pid])).rows[0] ?? fail(404, 'Purchase order not found');
      if (po.status === 'draft') fail(409, 'Mark the order as sent before receiving goods');
      if (!['sent', 'partial'].includes(po.status)) fail(409, `This order is ${po.status}; nothing more can be received`);
      const set = (await c.query('SELECT rule.*, l.* FROM purchase_order_lines l CROSS JOIN (SELECT over_receipt_rule, over_receipt_limit_pct FROM shop_settings) rule WHERE l.po_id = $1', [pid])).rows;
      const byId = new Map(set.map((l) => [l.id, l]));
      const units = await loadUnits(c, set.map((l) => l.variant_unit_id));
      const lines = b.lines.filter((l) => l.accepted + l.rejected > 0);
      if (!lines.length) fail(400, 'Enter what arrived for at least one item');
      if (new Set(lines.map((l) => l.po_line_id)).size !== lines.length) fail(400, 'An item is listed twice');

      const rule = set[0].over_receipt_rule as 'block' | 'warn' | 'limit';
      const limit = Number(set[0].over_receipt_limit_pct);
      const over: { po_line_id: number; ordered: number; total: number; extra: number }[] = [];
      for (const l of lines) {
        const pl = byId.get(l.po_line_id) ?? fail(400, 'That item is not on this order');
        const total = pl.received_qty + l.accepted;
        if (total > pl.quantity) over.push({ po_line_id: pl.id, ordered: pl.quantity, total, extra: total - pl.quantity });
      }
      if (over.length && rule === 'block')
        fail(409, `More than ordered can't be accepted (shop rule). Send the extra back.`, { over, rule });
      const needsOk = rule === 'warn' ? over : over.filter((o) => (o.extra / o.ordered) * 100 > limit);
      if (needsOk.length && !b.confirm_over)
        fail(409, 'More arrived than was ordered. Accept the extra and add it to what you owe the supplier?', { over: needsOk, rule, confirm: true });

      const grnLines = lines.map((l) => {
        const pl = byId.get(l.po_line_id)!;
        return { po_line_id: pl.id, variant_unit_id: pl.variant_unit_id, variant_id: pl.variant_id, pack: units.get(pl.variant_unit_id)!.quantity,
          accepted: l.accepted, rejected: l.rejected, reason: l.rejected ? l.reject_reason || 'Damaged' : '', unit_cost: l.unit_cost ?? pl.unit_price, batches: l.batches };
      });
      await checkBatches(c, grnLines);
      await priceCheck(c, grnLines, { confirm: b.confirm_price, prices: b.prices, by, doc: po.po_no });
      return postGrn(c, { poId: pid, supplierId: po.supplier_id, challan: b.challan_no || null, by, lines: grnLines, warehouseId: b.warehouse_id, split: b.split })
        .then(async (r) => { await refreshStatus(c, pid); return r; });
    });
    res.status(201).json({ receipt: grn, po: await poById(pid) });
  });

  // Quick purchase: bought and brought in at once (local market, walk-in supplier).
  // Still makes a purchase order and a goods receipt behind the scenes, so every stock item traces back to an order.
  app.post(['/api/quick-purchases', '/api/receipts'], async (req, res) => {
    const b = z.object({
      supplier_id: id.optional(),
      warehouse_id: id.nullish(),
      bill_no: z.string().trim().max(50).optional(),
      lines: z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive(), unit_cost: money.optional(), batches: z.array(batchLine).optional() })).min(1),
      confirm_price: z.boolean().default(false),
      prices: priceFix,
      split: splitBody,
    }).parse(req.body);
    if (new Set(b.lines.map((l) => l.variant_unit_id)).size !== b.lines.length) fail(400, 'The same item and unit is listed twice');
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const units = await loadUnits(c, b.lines.map((l) => l.variant_unit_id));
      const po = (await c.query(`INSERT INTO purchase_orders (po_no, supplier_id, status, is_quick, prepared_by, sent_at, closed_at, note)
        VALUES ($1, $2, 'received', TRUE, $3, now(), now(), 'Quick purchase') RETURNING id`, [await nextNo(c, 'PO'), b.supplier_id ?? null, by])).rows[0];
      const lines: GrnLine[] = [];
      for (const l of b.lines) {
        const u = units.get(l.variant_unit_id) ?? fail(400, `Unknown unit ${l.variant_unit_id}`);
        const price = l.unit_cost ?? Math.round(u.cost_price * u.quantity * 100) / 100;
        const pl = (await c.query(`INSERT INTO purchase_order_lines (po_id, variant_unit_id, variant_id, quantity, unit_price)
          VALUES ($1, $2, $3, $4, $5) RETURNING id`, [po.id, l.variant_unit_id, u.variant_id, l.quantity, price])).rows[0];
        lines.push({ po_line_id: pl.id, variant_unit_id: l.variant_unit_id, variant_id: u.variant_id, pack: u.quantity,
          accepted: l.quantity, rejected: 0, reason: '', unit_cost: price, batches: l.batches });
      }
      await checkBatches(c, lines);
      await priceCheck(c, lines, { confirm: b.confirm_price, prices: b.prices, by, doc: 'quick purchase' });
      return postGrn(c, { poId: po.id, supplierId: b.supplier_id ?? null, challan: b.bill_no || null, lines, by, warehouseId: b.warehouse_id, split: b.split });
    });
    res.status(201).json(out);
  });

  app.get('/api/receipts', async (_req, res) => {
    res.json((await pool.query(`${receiptSelect} GROUP BY r.id, s.name, s.phone, o.po_no, o.is_quick ORDER BY r.id DESC LIMIT 50`)).rows);
  });

  app.get('/api/receipts/:id', async (req, res) => {
    res.json((await pool.query(`${receiptSelect} WHERE r.id = $1 GROUP BY r.id, s.name, s.phone, o.po_no, o.is_quick`, [id.parse(req.params.id)])).rows[0]
      ?? fail(404, 'Goods receipt not found'));
  });

  // Cancel a delivery typed in by mistake. Only possible while that stock is still in the shop.
  app.post('/api/receipts/:id/void', async (req, res) => {
    const rid = id.parse(req.params.id);
    const by = preparedBy(req);
    await tx(async (c) => {
      const r = (await c.query('UPDATE receipts SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING *', [rid])).rows[0]
        ?? fail(409, 'Delivery not found or already cancelled');
      if (r.supplier_bill_id) fail(409, `${r.grn_no} is on a supplier bill. Cancel the bill first`);
      // Shared out to branches: confirmed ones must come back by transfer first; ones still on the way return here.
      for (const t of (await c.query("SELECT id, trf_no, status FROM stock_transfers WHERE receipt_id = $1 AND status <> 'cancelled' ORDER BY id", [rid])).rows) {
        if (t.status === 'received') fail(409, `${t.trf_no} from this delivery was already confirmed at its branch. Send those goods back with a transfer first`);
        await cancelTransfer(c, Number(t.id), by);
      }
      // Takes the goods back out of the very batches they went into; refused if some were already sold.
      await reverseDoc(c, { docType: 'receipt', docId: rid, from: 'receipt', reason: 'receipt_void', no: r.grn_no, by });
      await voidDoc(c, 'receipt', rid, { by });
      for (const l of (await c.query('SELECT * FROM receipt_lines WHERE receipt_id = $1 ORDER BY id', [rid])).rows) {
        if (l.po_line_id)
          await c.query('UPDATE purchase_order_lines SET received_qty = received_qty - $2, rejected_qty = rejected_qty - $3 WHERE id = $1',
            [l.po_line_id, l.quantity, l.rejected_qty]);
      }
      if (r.po_id) {
        await c.query(`UPDATE purchase_orders SET status = 'cancelled' WHERE id = $1 AND is_quick`, [r.po_id]);
        await refreshStatus(c, r.po_id);
      }
    });
    res.status(204).end();
  });
}
