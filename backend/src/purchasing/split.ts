// Setup → Features → Split deliveries to branches. A delivery goes into the store that received it (the supplier bill
// and cost stay exactly as one delivery); then each branch's share leaves at once as a transfer marked "sent",
// linked to the delivery, first expiry first. The branch confirms what arrived (or, with "Branches confirm arrival"
// off, it counts as received at once). Until then the goods are "on the way": they can't be sold and What to buy
// counts them as coming. The receiving screen gets each store's stock and need here and suggests the split.
import type { Express } from 'express';
import { z } from 'zod';
import { pool } from '../core/db.js';
import { type Db } from '../inventory/stock.js';
import { fail, id } from '../core/util.js';
import { featureOn, featureRules } from '../settings/features.js';
import { makeTransfer, receiveTransfer, sendTransfer } from '../inventory/transfers.js';
import { suggestions } from './reorder.js';

export const splitBody = z.array(z.object({ variant_id: id, warehouse_id: id, quantity: z.coerce.number().int().min(0) })).max(2000).default([]);
export type Split = z.infer<typeof splitBody>;
type Line = { variant_id: number; accepted: number; pack: number };

const stores = async (c: Db) => (await c.query(`SELECT w.id, w.name, w.branch_id, b.name AS branch FROM warehouses w LEFT JOIN branches b ON b.id = w.branch_id
  WHERE w.is_active AND NOT w.is_system ORDER BY w.branch_id NULLS FIRST, w.id`)).rows.map((w) => ({ ...w, id: Number(w.id) })) as
  { id: number; name: string; branch_id: number | null; branch: string | null }[];

/** After the receipt is written: one transfer per other store, sent at once. Returns the transfers made. */
export async function splitDelivery(c: Db, o: { receiptId: number; grnNo: string; from: number; split: Split; lines: Line[]; by: string }) {
  const want = o.split.filter((x) => x.quantity > 0);
  if (!want.length) return [];
  if (!(await featureOn(c, 'split_delivery'))) fail(400, 'Splitting deliveries is turned off in Setup → Features');
  const R = await featureRules(c, 'split_delivery');
  const ok = new Map((await stores(c)).map((w) => [w.id, w]));
  const got = new Map<number, { base: number; pack: number }>();
  for (const l of o.lines) if (l.accepted > 0) {
    const g = got.get(l.variant_id) ?? { base: 0, pack: l.pack };
    got.set(l.variant_id, { base: g.base + l.accepted * l.pack, pack: Math.max(g.pack, l.pack) });
  }
  const sent = new Map<number, number>();
  for (const x of want) {
    if (x.warehouse_id === o.from) fail(400, 'The receiving store keeps what is left; list only the other stores');
    if (!ok.has(x.warehouse_id)) fail(400, 'That store is not open');
    const g = got.get(x.variant_id) ?? fail(400, 'An item in the split is not in this delivery');
    if (R.cartons === 'never' && x.quantity % g.pack) fail(400, `Split whole packs of ${g.pack} (Setup → Features → Split cartons)`);
    sent.set(x.variant_id, (sent.get(x.variant_id) ?? 0) + x.quantity);
  }
  for (const [v, n] of sent) if (n > got.get(v)!.base) fail(400, `More is shared out than arrived (${n} of ${got.get(v)!.base})`);
  const neededBy = new Date(Date.now() + 24 * 3600_000).toISOString();   // a day later it shows as late in Transfers
  const made = [];
  for (const w of new Set(want.map((x) => x.warehouse_id))) {
    const lines = want.filter((x) => x.warehouse_id === w).map((x) => ({ variant_id: x.variant_id, quantity: x.quantity }));
    const t = await makeTransfer(c, { from: o.from, to: w, lines, note: `From ${o.grnNo}`, by: o.by, neededBy, receiptId: o.receiptId });
    // Part of the delivery itself: no separate approval for sending it on.
    await sendTransfer(c, Number(t.id), o.by, { noApproval: true });
    if (!R.confirm) await receiveTransfer(c, Number(t.id), o.by, lines.map((l) => ({ variant_id: l.variant_id, received: l.quantity, damaged: 0 })));
    made.push({ id: Number(t.id), trf_no: t.trf_no, to: ok.get(w)!.name, received: !R.confirm });
  }
  return made;
}

export function registerSplit(app: Express) {
  // For the receiving screen: the stores, and each item's stock and need (What to buy's numbers) in every store.
  app.get('/api/receive-split', async (req, res) => {
    const q = z.object({ variant_ids: z.string().regex(/^\d+(,\d+)*$/).optional() }).parse(req.query);
    const on = await featureOn(pool, 'split_delivery');
    const all = await stores(pool);
    if (!on || all.length < 2 || !q.variant_ids) return res.json({ on: on && all.length > 1, stores: all, rules: await featureRules(pool, 'split_delivery'), items: {} });
    const ids = new Set(q.variant_ids.split(',').map(Number));
    const items: Record<number, Record<number, { stock: number; need: number; coming: number }>> = {};
    const reorderOn = await featureOn(pool, 'reorder');
    for (const w of all) {
      const rows = reorderOn ? (await suggestions(pool, { warehouseId: w.id })).filter((r) => ids.has(r.variant_id)) : [];
      const stock = new Map((await pool.query('SELECT variant_id, quantity FROM stock_levels WHERE warehouse_id = $1 AND variant_id = ANY($2)', [w.id, [...ids]])).rows
        .map((r) => [Number(r.variant_id), Number(r.quantity)]));
      for (const v of ids) {
        const r = rows.find((x) => x.variant_id === v);
        (items[v] ??= {})[w.id] = { stock: stock.get(v) ?? 0, need: r && !r.skipped ? r.need : 0, coming: r?.on_order ?? 0 };
      }
    }
    res.json({ on: true, stores: all, rules: await featureRules(pool, 'split_delivery'), items });
  });
}
