// The only code that changes stock. Every change updates the variant and writes one stock history row.
import { shopToday } from '../core/db.js';
import { currentTill } from '../core/till.js';
import type { Request } from 'express';
import type pg from 'pg';

export type Db = Pick<pg.PoolClient, 'query'>;
export type Doc = { type: string; id: number; no: string };
export type Reason = 'receipt' | 'receipt_void' | 'sale' | 'sale_void' | 'return' | 'adjustment' | 'supplier_return' | 'supplier_return_void'
  | 'transfer_out' | 'transfer_in';

export class StockError extends Error {}

// Name typed in the app's "Your name" box; goes on every document and history row.
// Sent URI-encoded so names in Bangla survive the HTTP header.
export function preparedBy(req: Request) {
  const raw = req.get('x-user-name') ?? '';
  try { return decodeURIComponent(raw).trim().slice(0, 60); } catch { return raw.trim().slice(0, 60); }
}

// GRN-2026-00001. The counter row is locked until the transaction ends, so numbers never repeat.
export async function nextNo(c: Db, prefix: string) {
  const year = Number(shopToday().slice(0, 4));
  const r = await c.query(
    `INSERT INTO doc_counters (prefix, year, last) VALUES ($1, $2, 1)
     ON CONFLICT (prefix, year) DO UPDATE SET last = doc_counters.last + 1 RETURNING last`, [prefix, year]);
  return `${prefix}-${year}-${String(r.rows[0].last).padStart(5, '0')}`;
}

// How a stock-out treats expired batches: 'block' never takes them (sales under the Block rule),
// 'last' takes good stock first and expired only if needed (sales the cashier confirmed), 'first' is plain FEFO
// including expired (write-offs, returns to supplier: expired goods are usually what leaves).
export type ExpiredMode = 'block' | 'last' | 'first';
// Stock going into a tracked product: which batch(es). quantity is in smallest units.
export type BatchIn = { batch_no?: string; expiry: string | null; quantity: number };
export type Part = { batch_id: number | null; change: number };

const today = shopToday;
// "2027-03" (month only, as printed on many packs) means the last day of that month.
export function expiryDate(s: string) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(s.trim());
  if (!m || +m[2] < 1 || +m[2] > 12) throw new StockError(`"${s}" is not a date; use 2027-03-31 or 2027-03`);
  const d = m[3] ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : new Date(Date.UTC(+m[1], +m[2], 0));
  if (m[3] && d.getUTCDate() !== +m[3]) throw new StockError(`"${s}" is not a real date`);
  return d.toISOString().slice(0, 10);
}

/**
 * Add (change > 0) or remove (change < 0) stock, in smallest units.
 * unitCost: cost of each unit moved. Given on the way in, it is blended into the weighted average:
 *   100 at Tk 20 + 100 at Tk 22 → 200 at Tk 21.
 * Given on the way out (a delivery being cancelled), the average is un-blended.
 * Left out, the units move at the current average and the average stays the same.
 *
 * Batch-tracked products also move batch quantities, one history row per batch:
 *   in:  batchId (back into a known batch), or batches (new / existing by number), else the "expiry unknown" batch.
 *   out: batchId, else first-expiry-first-out by the expired mode.
 *
 * Stock is kept per warehouse (stock_levels, batches.warehouse_id). warehouseId left out: the batch's own warehouse
 * when a batchId is given, else this counter's warehouse. A batchId from another warehouse means "the same batch
 * number here" (a return taken at another branch, a transfer arriving).
 */
export async function defaultWarehouse(c: Db): Promise<number> {
  const t = await currentTill(c);
  if (t) return t.warehouse_id;
  const r = (await c.query(`SELECT COALESCE((SELECT warehouse_id FROM tills WHERE is_active ORDER BY id LIMIT 1),
    (SELECT min(id) FROM warehouses WHERE NOT is_system)) AS id`)).rows[0];
  return r.id;
}

// The warehouse a document uses: the one chosen (must be open), else this counter's.
export async function storeOf(c: Db, chosen?: number | null): Promise<number> {
  if (!chosen) return defaultWarehouse(c);
  if (!(await c.query('SELECT 1 FROM warehouses WHERE id = $1 AND is_active AND NOT is_system', [chosen])).rowCount) throw new StockError('Choose an open store');
  return chosen;
}

// The batch with the same number in warehouse wh, made (empty, same expiry and cost) if it is not there yet.
async function batchHere(c: Db, batchId: number, wh: number): Promise<number> {
  const b = (await c.query('SELECT variant_id, warehouse_id, batch_no, expiry_date, unit_cost FROM batches WHERE id = $1', [batchId])).rows[0];
  if (!b) throw new StockError(`Unknown batch ${batchId}`);
  if (b.warehouse_id === wh) return batchId;
  return (await c.query(`INSERT INTO batches (variant_id, warehouse_id, batch_no, expiry_date, unit_cost) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (variant_id, warehouse_id, batch_no) DO UPDATE SET batch_no = EXCLUDED.batch_no RETURNING id`,
    [b.variant_id, wh, b.batch_no, b.expiry_date, b.unit_cost])).rows[0].id;
}
export async function moveStock(c: Db, o: {
  variantId: number; change: number; reason: Reason; doc: Doc; unitCost?: number | null; by: string;
  batchId?: number | null; batches?: BatchIn[]; expired?: ExpiredMode; warehouseId?: number;
}) {
  if (!Number.isInteger(o.change) || o.change === 0) throw new StockError('Stock change must be a whole non-zero number');
  const cost = o.unitCost ?? null;
  const v0 = (await c.query(`SELECT v.sku, v.stock_quantity, v.cost_price, p.track_batch FROM variants v JOIN products p ON p.id = v.product_id
    WHERE v.id = $1 FOR UPDATE OF v`, [o.variantId])).rows[0];
  if (!v0) throw new StockError(`Unknown variant ${o.variantId}`);
  if (v0.stock_quantity + o.change < 0) throw new StockError(`Not enough stock for ${v0.sku}: ${v0.stock_quantity} left`);
  const wh = o.warehouseId
    ?? (o.batchId ? (await c.query('SELECT warehouse_id FROM batches WHERE id = $1', [o.batchId])).rows[0]?.warehouse_id : null)
    ?? await defaultWarehouse(c);
  const have = (await c.query('SELECT quantity FROM stock_levels WHERE variant_id = $1 AND warehouse_id = $2 FOR UPDATE', [o.variantId, wh])).rows[0]?.quantity ?? 0;
  if (have + o.change < 0) {
    const name = (await c.query('SELECT name FROM warehouses WHERE id = $1', [wh])).rows[0]?.name ?? 'this store';
    throw new StockError(`Not enough stock for ${v0.sku} in ${name}: ${have} left`);
  }

  const parts: Part[] = v0.track_batch ? await moveBatches(c, o, wh, v0.sku, cost ?? v0.cost_price) : [{ batch_id: null, change: o.change }];
  // A row's CHECK is tested before ON CONFLICT, so stock going out updates the row that exists (checked above).
  if (o.change < 0) await c.query('UPDATE stock_levels SET quantity = quantity + $3 WHERE variant_id = $1 AND warehouse_id = $2', [o.variantId, wh, o.change]);
  else await c.query(`INSERT INTO stock_levels (variant_id, warehouse_id, quantity) VALUES ($1, $2, $3)
    ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET quantity = stock_levels.quantity + EXCLUDED.quantity`, [o.variantId, wh, o.change]);

  const r = (await c.query(
    `UPDATE variants SET
       cost_price = CASE
         WHEN $3::numeric IS NULL THEN cost_price
         WHEN stock_quantity + $2 = 0 THEN cost_price
         WHEN stock_quantity <= 0 THEN $3
         ELSE GREATEST(0, round((stock_quantity * cost_price + $2 * $3::numeric) / (stock_quantity + $2), 4)) END,
       stock_quantity = stock_quantity + $2
     WHERE id = $1 RETURNING stock_quantity, cost_price`, [o.variantId, o.change, cost])).rows[0];
  let bal = v0.stock_quantity;
  for (const p of parts) {
    bal += p.change;
    await c.query(
      `INSERT INTO stock_movements (variant_id, change, balance_after, reason, doc_type, doc_id, doc_no, unit_cost, avg_cost_after, prepared_by, batch_id, warehouse_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [o.variantId, p.change, bal, o.reason, o.doc.type, o.doc.id, o.doc.no, cost ?? r.cost_price, r.cost_price, o.by, p.batch_id, wh]);
  }
  return { ...(r as { stock_quantity: number; cost_price: number }), parts };
}

async function moveBatches(c: Db, o: Parameters<typeof moveStock>[1], wh: number, sku: string, cost: number): Promise<Part[]> {
  const add = async (batchId: number, n: number) => {
    const ok = (await c.query('UPDATE batches SET quantity = quantity + $2 WHERE id = $1 AND variant_id = $3 AND warehouse_id = $4 AND quantity + $2 >= 0',
      [batchId, n, o.variantId, wh])).rowCount;
    if (!ok) throw new StockError(`Not enough left in that batch of ${sku}`);
    return { batch_id: batchId, change: n };
  };
  if (o.batchId) return [await add(await batchHere(c, o.batchId, wh), o.change)];

  if (o.change > 0) {
    const list = o.batches?.length ? o.batches : [{ batch_no: 'NO-DATE', expiry: null, quantity: o.change }];
    if (list.reduce((t, b) => t + b.quantity, 0) !== o.change) throw new StockError(`Batch quantities for ${sku} do not add up to ${o.change}`);
    const out: Part[] = [];
    for (const [i, b] of list.entries()) {
      if (!Number.isInteger(b.quantity) || b.quantity <= 0) throw new StockError(`Each batch of ${sku} needs a quantity above 0`);
      const expiry = b.expiry ? expiryDate(b.expiry) : null;
      const no = (b.batch_no?.trim() || `${o.doc.no}${list.length > 1 ? `-${i + 1}` : ''}`).toUpperCase().slice(0, 40);
      // One batch number means one expiry date, in every warehouse.
      const known = (await c.query('SELECT expiry_date FROM batches WHERE variant_id = $1 AND batch_no = $2 LIMIT 1', [o.variantId, no])).rows[0];
      const row = (await c.query(`INSERT INTO batches (variant_id, warehouse_id, batch_no, expiry_date, unit_cost) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (variant_id, warehouse_id, batch_no) DO UPDATE SET batch_no = EXCLUDED.batch_no RETURNING id, expiry_date`, [o.variantId, wh, no, expiry, cost])).rows[0];
      const was = known ?? row;
      const had = was.expiry_date ? new Date(was.expiry_date).toLocaleDateString('en-CA') : null;
      if (had !== expiry) throw new StockError(`Batch ${no} of ${sku} already exists with expiry ${had ?? 'unknown'}, not ${expiry ?? 'unknown'}`);
      out.push(await add(row.id, b.quantity));
    }
    return out;
  }

  // Out: first expiry first out; "expiry unknown" counts as oldest; equal dates → the batch that came first.
  const mode = o.expired ?? 'first';
  const rows = (await c.query(`SELECT id, quantity, expiry_date < $2::date AS expired FROM batches
    WHERE variant_id = $1 AND warehouse_id = $3 AND quantity > 0 ORDER BY expiry_date NULLS FIRST, id FOR UPDATE`, [o.variantId, today(), wh])).rows;
  const order = mode === 'first' ? rows : [...rows.filter((r) => !r.expired), ...(mode === 'last' ? rows.filter((r) => r.expired) : [])];
  let need = -o.change;
  const out: Part[] = [];
  for (const r of order) {
    if (!need) break;
    const take = Math.min(need, r.quantity);
    out.push(await add(r.id, -take));
    need -= take;
  }
  if (need) {
    const expired = rows.filter((r) => r.expired).reduce((t, r) => t + r.quantity, 0);
    throw new StockError(`Not enough sellable stock for ${sku}: ${-o.change - need} good, ${expired} expired (remove expired items from the shelf)`);
  }
  return out;
}

// per: an item sold by measure has its price per kg (or m, L…) while its quantity is in g (mm, ml): per = 1000 then.
export type UnitInfo = { variant_id: number; quantity: number; selling_price: number; cost_price: number; per: number; min_qty: number; name: string; unit: string };
export async function loadUnits(c: Db, ids: number[]) {
  const rows = (await c.query(
    `SELECT vu.id, vu.variant_id, vu.quantity, vu.selling_price, v.cost_price, p.min_qty, p.name, COALESCE(mu.code, u.name) AS unit,
       CASE WHEN vu.quantity = 1 AND mu.id IS NOT NULL THEN mu.size::float ELSE 1 END AS per
     FROM variant_units vu JOIN variants v ON v.id = vu.variant_id JOIN products p ON p.id = v.product_id JOIN units u ON u.id = vu.unit_id
     LEFT JOIN units mu ON mu.id = p.measure_unit_id WHERE vu.id = ANY($1)`,
    [ids])).rows;
  return new Map<number, UnitInfo>(rows.map((r) => [r.id, r]));
}

/** A line's price in paisa: price × quantity, or price per kg × grams ÷ 1000 for an item sold by measure. */
export const linePaisa = (u: { selling_price: number | string; per: number }, quantity: number) =>
  Math.round(Math.round(Number(u.selling_price) * 100) * quantity / u.per);

// Undo a document's stock: every history row it wrote is mirrored, batch by batch, at the same unit cost.
export async function reverseDoc(c: Db, o: { docType: string; docId: number; from: Reason; reason: Reason; no: string; by: string }) {
  const rows = (await c.query('SELECT variant_id, change, unit_cost, batch_id, warehouse_id FROM stock_movements WHERE doc_type = $1 AND doc_id = $2 AND reason = $3 ORDER BY id',
    [o.docType, o.docId, o.from])).rows;
  for (const m of rows)
    await moveStock(c, { variantId: m.variant_id, change: -m.change, reason: o.reason, doc: { type: o.docType, id: o.docId, no: o.no },
      unitCost: m.unit_cost, batchId: m.batch_id, warehouseId: m.warehouse_id, by: o.by });
}

export const logPrice = (c: Db, unitId: number, from: number, to: number, reason: string, by: string) =>
  c.query('INSERT INTO price_changes (variant_unit_id, old_price, new_price, reason, prepared_by) VALUES ($1, $2, $3, $4, $5)', [unitId, from, to, reason, by]);
