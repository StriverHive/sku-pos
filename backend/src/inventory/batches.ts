// Inventory → Expiry: what has expired, what expires soon, and old stock whose dates are not known yet.
import type { Express } from 'express';
import { postDoc } from '../accounting/postings.js';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { moveStock, nextNo, preparedBy } from './stock.js';
import { fail, id } from '../core/util.js';

export const EXPIRY_SELECT = `
  SELECT b.id, b.batch_no, b.expiry_date, b.quantity, b.unit_cost, b.created_at, v.id AS variant_id, v.sku, v.cost_price, b.warehouse_id,
         (SELECT name FROM warehouses w WHERE w.id = b.warehouse_id) AS store,
         p.name AS product_name, p.supplier_id, p.expiry_warn_days, s.name AS supplier,
         COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id
           JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options,
         (SELECT u.name FROM variant_units vu JOIN units u ON u.id = vu.unit_id WHERE vu.variant_id = v.id AND vu.quantity = 1) AS unit,
         (SELECT vu.id FROM variant_units vu WHERE vu.variant_id = v.id AND vu.quantity = 1) AS unit_id,
         round(b.quantity * v.cost_price, 2) AS value,
         (b.expiry_date - current_date) AS days_left,
         CASE WHEN b.expiry_date IS NULL THEN 'unknown' WHEN b.expiry_date < current_date THEN 'expired'
              WHEN b.expiry_date <= current_date + p.expiry_warn_days THEN 'soon' ELSE 'ok' END AS status
  FROM batches b JOIN variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id LEFT JOIN suppliers s ON s.id = p.supplier_id
  WHERE p.track_batch AND b.quantity > 0`;

export function registerBatches(app: Express) {
  app.get('/api/expiry', async (_req, res) => {
    res.json((await pool.query(`SELECT * FROM (${EXPIRY_SELECT}) x WHERE status <> 'ok' ORDER BY expiry_date NULLS LAST, product_name`)).rows);
  });

  // Date the "expiry unknown" stock: split it into dated batches after checking the packs.
  // Posted as a stock adjustment (out of the unknown batch, into the dated ones), so the history explains it.
  app.post('/api/batches/:id/dates', async (req, res) => {
    const bid = id.parse(req.params.id);
    const b = z.object({ parts: z.array(z.object({ expiry: z.string().trim().min(1, 'Enter the expiry date'), quantity: z.coerce.number().int().positive(),
      batch_no: z.string().trim().max(40).optional() })).min(1) }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      const batch = (await c.query('SELECT * FROM batches WHERE id = $1 FOR UPDATE', [bid])).rows[0] ?? fail(404, 'Batch not found');
      if (batch.expiry_date) fail(409, 'This batch already has an expiry date. Use Stock count to correct quantities');
      const total = b.parts.reduce((t, p) => t + p.quantity, 0);
      if (total > batch.quantity) fail(400, `Only ${batch.quantity} in this batch`);
      const no = await nextNo(c, 'ADJ');
      const a = (await c.query(`INSERT INTO adjustments (adj_no, reason, note, prepared_by, warehouse_id) VALUES ($1, 'Expiry dates entered', $2, $3, $4) RETURNING *`,
        [no, `Batch ${batch.batch_no}`, by, batch.warehouse_id])).rows[0];
      const doc = { type: 'adjustment', id: a.id, no };
      await moveStock(c, { variantId: batch.variant_id, change: -total, reason: 'adjustment', doc, batchId: bid, by });
      await c.query('INSERT INTO adjustment_lines (adjustment_id, variant_id, before_qty, change, batch_id) VALUES ($1, $2, $3, $4, $5)',
        [a.id, batch.variant_id, batch.quantity, -total, bid]);
      const m = await moveStock(c, { variantId: batch.variant_id, change: total, reason: 'adjustment', doc, by, warehouseId: batch.warehouse_id,
        batches: b.parts.map((p, i) => ({ batch_no: p.batch_no || `${no}-${i + 1}`, expiry: p.expiry, quantity: p.quantity })) });
      for (const p of m.parts)
        await c.query('INSERT INTO adjustment_lines (adjustment_id, variant_id, before_qty, change, batch_id) VALUES ($1, $2, 0, $3, $4)',
          [a.id, batch.variant_id, p.change, p.batch_id]);
      await postDoc(c, 'adjustment', a.id, { by }); // nets to zero today; kept so every adjustment goes through the books
      return a;
    });
    res.status(201).json(out);
  });
}
