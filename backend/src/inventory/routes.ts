// Inventory engine routes: stock history and stock adjustments.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { moveStock, nextNo, preparedBy, storeOf } from './stock.js';
import { approvalBody, needApproval } from '../settings/foundation.js';
import { postDoc } from '../accounting/postings.js';
import { fail, id, pageOf, sendPage } from '../core/util.js';

const ADJ_REASONS = ['Count correction', 'Damaged', 'Expired', 'Lost / stolen', 'Found', 'Own use / sample', 'Expiry dates entered'] as const;

export function registerInventory(app: Express) {
  // Latest stock movements across all items, for the Stock history page.
  app.get('/api/movements', async (req, res) => {
    const pg = pageOf(req.query, 300);
    const q = z.string().trim().max(100).default('').parse(req.query.q);
    sendPage(res, (await pool.query(`
      SELECT m.*, v.sku, p.name AS product_name, b.batch_no, b.expiry_date, count(*) OVER () AS total_rows FROM stock_movements m
      JOIN variants v ON v.id = m.variant_id JOIN products p ON p.id = v.product_id LEFT JOIN batches b ON b.id = m.batch_id
      WHERE $3 = '' OR p.name ILIKE '%' || $3 || '%' OR v.sku ILIKE '%' || $3 || '%' OR m.doc_no ILIKE '%' || $3 || '%'
      ORDER BY m.id DESC LIMIT $1 OFFSET $2`, [pg.limit, pg.offset, q])).rows);
  });

  app.get('/api/variants/:id/movements', async (req, res) => {
    res.json((await pool.query(`SELECT m.*, b.batch_no, b.expiry_date FROM stock_movements m LEFT JOIN batches b ON b.id = m.batch_id
      WHERE m.variant_id = $1 ORDER BY m.id DESC LIMIT 500`, [id.parse(req.params.id)])).rows); // ponytail: one item's last 500 moves; page it like /movements if needed
  });

  // The shelf count is the truth: type what is really there and the difference is posted.
  // Batch-tracked items are counted per batch (batch_id); stock found without a batch on record comes in as a new batch.
  app.post('/api/adjustments', async (req, res) => {
    const b = z.object({
      reason: z.enum(ADJ_REASONS),
      note: z.string().trim().max(200).default(''),
      warehouse_id: id.nullish(),
      approval: approvalBody,
      lines: z.array(z.object({
        variant_id: id, batch_id: id.nullish(), counted: z.coerce.number().int().min(0),
        batch_no: z.string().trim().max(40).optional(), expiry: z.string().trim().nullish(),
      })).min(1),
    }).parse(req.body);
    const key = (l: { variant_id: number; batch_id?: number | null; batch_no?: string; expiry?: string | null }) =>
      l.batch_id ? `${l.variant_id}:${l.batch_id}` : `${l.variant_id}:new:${l.batch_no ?? ''}:${l.expiry ?? ''}`;
    if (new Set(b.lines.map(key)).size !== b.lines.length) fail(400, 'An item is listed twice');
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const fromBatch = !b.warehouse_id && b.lines.find((l) => l.batch_id)?.batch_id; // Expiry page: the batch says where it is
      const wh = fromBatch ? (await c.query('SELECT warehouse_id FROM batches WHERE id = $1', [fromBatch])).rows[0]?.warehouse_id ?? await storeOf(c) : await storeOf(c, b.warehouse_id);
      const vs = new Map<number, { stock_quantity: number; track_batch: boolean; sku: string }>((await c.query(
        'SELECT v.id, v.sku, v.stock_quantity, p.track_batch FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1) FOR UPDATE OF v',
        [b.lines.map((l) => l.variant_id)])).rows.map((r) => [r.id, r]));
      const changes = [];
      for (const l of b.lines) {
        const v = vs.get(l.variant_id) ?? fail(400, `Unknown variant ${l.variant_id}`);
        let before = (await c.query('SELECT quantity FROM stock_levels WHERE variant_id = $1 AND warehouse_id = $2', [l.variant_id, wh])).rows[0]?.quantity ?? 0;
        if (v.track_batch && l.batch_id) {
          before = (await c.query('SELECT quantity FROM batches WHERE id = $1 AND variant_id = $2 AND warehouse_id = $3 FOR UPDATE', [l.batch_id, l.variant_id, wh])).rows[0]?.quantity
            ?? fail(400, `That batch of ${v.sku} is not in this store`);
        } else if (v.track_batch) {
          before = 0; // a batch found on the shelf that the system does not know
          if (!l.counted) continue;
        } else if (l.batch_id) fail(400, `${v.sku} does not track batches`);
        if (l.counted !== before) changes.push({ ...l, before, track: v.track_batch });
      }
      if (!changes.length) fail(400, 'The counts match the system; nothing to adjust');
      const no = await nextNo(c, 'ADJ');
      const a = (await c.query('INSERT INTO adjustments (adj_no, reason, note, prepared_by, warehouse_id) VALUES ($1, $2, $3, $4, $5) RETURNING *', [no, b.reason, b.note, by, wh])).rows[0];
      const costs = new Map<number, number>((await c.query('SELECT id, cost_price FROM variants WHERE id = ANY($1)', [changes.map((l) => l.variant_id)])).rows.map((r) => [Number(r.id), Number(r.cost_price)]));
      const value = Math.round(changes.reduce((t, l) => t + Math.abs(l.counted - l.before) * (costs.get(l.variant_id) ?? 0), 0) * 100) / 100;
      await needApproval(c, { kind: 'adjust', value, doc: { type: 'adjustment', id: a.id, no }, approval: b.approval, by, what: 'This stock change' });
      for (const l of changes) {
        const m = await moveStock(c, { variantId: l.variant_id, change: l.counted - l.before, reason: 'adjustment', doc: { type: 'adjustment', id: a.id, no }, by, warehouseId: wh,
          batchId: l.batch_id ?? null, batches: l.track && !l.batch_id ? [{ batch_no: l.batch_no, expiry: l.expiry ?? null, quantity: l.counted }] : undefined });
        await c.query('INSERT INTO adjustment_lines (adjustment_id, variant_id, before_qty, change, batch_id) VALUES ($1, $2, $3, $4, $5)',
          [a.id, l.variant_id, l.before, l.counted - l.before, m.parts[0]?.batch_id ?? null]);
      }
      await postDoc(c, 'adjustment', a.id, { by });
      return a;
    });
    res.status(201).json(out);
  });

  app.get('/api/adjustments', async (_req, res) => {
    res.json((await pool.query(`
      SELECT a.*, json_agg(json_build_object('name', p.name, 'sku', v.sku, 'before', l.before_qty, 'change', l.change,
               'value', round(l.change * v.cost_price, 2), 'batch_no', bt.batch_no) ORDER BY l.id) AS lines
      FROM adjustments a JOIN adjustment_lines l ON l.adjustment_id = a.id JOIN variants v ON v.id = l.variant_id
      LEFT JOIN batches bt ON bt.id = l.batch_id
      JOIN products p ON p.id = v.product_id GROUP BY a.id ORDER BY a.id DESC LIMIT 100`)).rows);
  });
}
