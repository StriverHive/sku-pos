// Catalog engine routes: categories, attributes, units, products and their variants, and editing them.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { rebuildBooks } from '../accounting/postings.js';
import { preparedBy, type Db } from '../inventory/stock.js';
import { drawerLock, setPrice } from './prices.js';
import { cents, code, fail, id, money, pageOf, sendPage } from '../core/util.js';
import { currentTill } from '../core/till.js';
import { featureOn, featureRules } from '../settings/features.js';
import { readSticker, type Sticker } from '../sales/scale.js';
import { barcodesOnSave } from './labels.js';

const SHOP = process.env.SHOP_CODE ?? 'XS';
// Sold by measure (weighing scale): the price is per measure_unit (e.g. per kg), amounts are in the measure's smallest unit (g).
const qty = z.coerce.number().int().min(0).max(100_000_000);
const measureFields = {
  measure_unit_id: id.nullish(),
  tare: qty.default(0),
  min_qty: qty.default(0),
  confirm_qty: qty.positive().nullish(),
  quick_qty: z.array(qty.positive()).max(6).default([]),
  shelf_hours: z.coerce.number().int().min(1).max(8760).nullish(),
};
const scaleCode = z.string().trim().regex(/^[0-9]{0,6}$/, 'Scale code is up to 6 digits').optional().transform((s) => s || null);
const scaleTaken = (e: unknown) => { if ((e as { constraint?: string }).constraint === 'variants_scale_code') fail(409, 'Another item already has that scale code'); throw e; };
const productBody = z.object({
  category_id: id,
  name: z.string().trim().min(1).max(150),
  model_code: code,
  description: z.string().default(''),
  supplier_id: id.nullish(),
  track_batch: z.boolean().default(false),
  expiry_warn_days: z.coerce.number().int().min(1).max(365).default(30),
  ...measureFields,
  variants: z.array(z.object({
    scale_code: scaleCode,
    value_ids: z.array(id).default([]),
    cost_price: money,
    units: z.array(z.object({
      unit_id: id,
      quantity: z.coerce.number().int().positive(),
      selling_price: money,
      barcode: z.string().trim().max(50).optional().transform((s) => s || null),
      mrp: money.nullish(),
    })).min(1),
  })).min(1),
});

export const variantSelect = `
  SELECT v.id, v.sku, v.cost_price, v.stock_quantity, v.reorder_level, v.is_active, p.is_active AS product_active,
         p.id AS product_id, p.name AS product_name, p.supplier_id, p.category_id, c.name AS category_name,
         p.track_batch, p.expiry_warn_days, p.restrictions AS own_restrict, v.scale_code,
         p.tare, p.min_qty, p.confirm_qty, p.quick_qty, p.shelf_hours, p.label_name, v.net_qty, v.net_unit_id, v.reorder_mode, v.max_level,
         (SELECT json_build_object('unit_id', mu.id, 'name', mu.name, 'code', mu.code, 'measure', mu.measure, 'size', mu.size::float) FROM units mu WHERE mu.id = p.measure_unit_id) AS measure, restriction_of(p.id) AS restrict,
         CASE WHEN p.track_batch THEN (SELECT json_agg(json_build_object('id', b.id, 'batch_no', b.batch_no, 'expiry_date', b.expiry_date,
             'quantity', b.quantity, 'expired', b.expiry_date < current_date, 'warehouse_id', b.warehouse_id) ORDER BY b.expiry_date NULLS FIRST, b.id)
           FROM batches b WHERE b.variant_id = v.id AND b.quantity > 0) END AS batches,
         (SELECT json_agg(json_build_object('warehouse_id', s.warehouse_id, 'name', w.name, 'quantity', s.quantity) ORDER BY w.id)
           FROM stock_levels s JOIN warehouses w ON w.id = s.warehouse_id WHERE s.variant_id = v.id AND s.quantity > 0) AS stores,
         CASE WHEN p.track_batch THEN (SELECT COALESCE(sum(b.quantity), 0)::int FROM batches b WHERE b.variant_id = v.id AND b.expiry_date < current_date) ELSE 0 END AS expired_qty,
         COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position)
                   FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id
                   JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options,
         (SELECT json_agg(json_build_object('id', vu.id, 'unit_id', u.id, 'unit', u.name, 'unit_code', u.code,
                   'quantity', vu.quantity, 'selling_price', vu.selling_price, 'barcode', vu.barcode, 'mrp', vu.mrp, 'measure', u.measure,
                   'next_price', (SELECT w.new_price FROM price_changes w WHERE w.variant_unit_id = vu.id AND w.status = 'waiting')) ORDER BY vu.quantity)
          FROM variant_units vu JOIN units u ON u.id = vu.unit_id WHERE vu.variant_id = v.id) AS units
  FROM variants v JOIN products p ON p.id = v.product_id JOIN categories c ON c.id = p.category_id`;

/** What a scanned code is: a SKU (base unit), a pack barcode, or a scale sticker (Setup → Features → Weighing scale). null = nothing. */
export async function lookupCode(c: Db, code: string, branchId: number | null) {
  code = code.trim();
  const row = (await c.query(`${variantSelect}
    WHERE v.is_active AND p.is_active AND (upper(v.sku) = upper($1) OR EXISTS (SELECT 1 FROM variant_units b WHERE b.variant_id = v.id AND b.barcode = $1))`, [code])).rows[0];
  if (!row) {
    const r = await featureOn(c, 'weighing_scale', branchId) ? await featureRules(c, 'weighing_scale') : null;
    const s = await readSticker(c, code, r);
    if (!s) return null;
    const v = (await c.query(`${variantSelect} WHERE v.id = $1`, [s.variant_id])).rows[0];
    return { variant: v, variant_unit_id: s.variant_unit_id, sticker: s as Sticker | undefined };
  }
  const hit = row.units.find((u: { barcode: string | null }) => u.barcode === code) ?? row.units.find((u: { quantity: number }) => u.quantity === 1);
  return { variant: row, variant_unit_id: Number(hit.id), sticker: undefined as Sticker | undefined };
}

const unitMeasure = { measure: z.enum(['count', 'weight', 'length', 'volume']).default('count'), size: z.coerce.number().positive().max(10_000_000).default(1) };
const baseTaken = (e: unknown) => { if ((e as { constraint?: string }).constraint === 'units_one_base') fail(409, 'That measure already has its smallest unit (size 1)'); throw e; };

export function registerCatalog(app: Express) {
  app.get('/api/categories', async (_req, res) => {
    res.json((await pool.query(`
      SELECT c.*, EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) AS has_children,
             (SELECT count(*)::int FROM products p WHERE p.category_id = c.id) AS product_count
      FROM categories c ORDER BY c.level, c.name`)).rows);
  });

  app.post('/api/categories', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(100), code, parent_id: id.nullable().default(null) }).parse(req.body);
    const level = b.parent_id === null ? 1
      : ((await pool.query('SELECT level FROM categories WHERE id = $1', [b.parent_id])).rows[0]?.level ?? fail(404, 'Parent category not found')) + 1;
    if (b.parent_id !== null && (await pool.query('SELECT 1 FROM products WHERE category_id = $1', [b.parent_id])).rowCount)
      fail(409, 'That category already holds products; products live only in the deepest category');
    res.status(201).json((await pool.query(
      'INSERT INTO categories (parent_id, level, name, code) VALUES ($1, $2, $3, $4) RETURNING *',
      [b.parent_id, level, b.name, b.code])).rows[0]);
  });

  // Rename, change the code, or move under another parent.
  app.post('/api/categories/:id', async (req, res) => {
    const cid = id.parse(req.params.id);
    const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(100), code, parent_id: id.nullable() }).parse(req.body);
    const cat = (await pool.query(`SELECT c.*, EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) AS has_children FROM categories c WHERE id = $1`, [cid])).rows[0]
      ?? fail(404, 'Category not found');
    // SKUs already printed carry the code, so it stays once any product below uses it.
    if (b.code !== cat.code && (await pool.query(`WITH RECURSIVE t AS (SELECT $1::bigint AS id UNION SELECT k.id FROM categories k JOIN t ON k.parent_id = t.id)
        SELECT 1 FROM products WHERE category_id IN (SELECT id FROM t) LIMIT 1`, [cid])).rowCount)
      fail(409, 'The code is in SKUs of products already made, so it cannot change');
    let level = Number(cat.level);
    if (b.parent_id !== (cat.parent_id === null ? null : Number(cat.parent_id))) {
      if (b.parent_id !== null) {
        const p = (await pool.query(`WITH RECURSIVE up AS (SELECT id, parent_id FROM categories WHERE id = $1 UNION SELECT c.id, c.parent_id FROM categories c JOIN up ON c.id = up.parent_id)
          SELECT (SELECT level FROM categories WHERE id = $1) AS level, EXISTS (SELECT 1 FROM up WHERE id = $2) AS loop,
                 EXISTS (SELECT 1 FROM products WHERE category_id = $1) AS has_products`, [b.parent_id, cid])).rows[0];
        if (p.level === null) fail(404, 'Parent category not found');
        if (p.loop) fail(409, 'A category cannot go inside itself or its own sub-category');
        if (p.has_products) fail(409, 'That category holds products; products live only in the deepest category');
        level = Number(p.level) + 1;
      } else level = 1;
      // ponytail: levels are fixed by a composite key, so a branch moves only to the same depth; a single category can go anywhere
      if (level !== Number(cat.level) && cat.has_children) fail(409, 'A category with sub-categories can only move to the same depth. Move its sub-categories first');
    }
    const moved = b.parent_id !== (cat.parent_id === null ? null : Number(cat.parent_id));
    res.json(await tx(async (c) => {
      const row = (await c.query('UPDATE categories SET name = $2, code = $3, parent_id = $4, level = $5 WHERE id = $1 RETURNING *',
        [cid, b.name, b.code, b.parent_id, level])).rows[0];
      if (moved) await rebuildBooks(c); // its products may now count in another department; totals never change
      return row;
    }));
  });

  app.delete('/api/categories/:id', async (req, res) => {
    await pool.query('DELETE FROM categories WHERE id = $1', [id.parse(req.params.id)]); // FKs refuse if in use
    res.status(204).end();
  });
  app.get('/api/attributes', async (_req, res) => {
    res.json((await pool.query(`
      SELECT a.*, COALESCE(json_agg(json_build_object('id', v.id, 'attribute_id', v.attribute_id, 'value', v.value, 'code', v.code,
          'used', (SELECT count(*) FROM variant_values vv WHERE vv.attribute_value_id = v.id)) ORDER BY v.id) FILTER (WHERE v.id IS NOT NULL), '[]') AS "values"
      FROM attributes a LEFT JOIN attribute_values v ON v.attribute_id = a.id
      GROUP BY a.id ORDER BY a.position`)).rows);
  });

  app.post('/api/attributes', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(50) }).parse(req.body);
    res.status(201).json((await pool.query('INSERT INTO attributes (name, position) VALUES ($1, (SELECT COALESCE(max(position), 0) + 1 FROM attributes)) RETURNING *', [b.name])).rows[0]);
  });

  app.post('/api/attributes/:id', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(50) }).parse(req.body);
    const r = await pool.query('UPDATE attributes SET name = $2 WHERE id = $1 RETURNING *', [id.parse(req.params.id), b.name]);
    res.json(r.rows[0] ?? fail(404, 'Attribute not found'));
  });

  // Swap with the neighbour above or below. Only new SKUs follow the new order; made SKUs never change.
  app.post('/api/attributes/:id/move', async (req, res) => {
    const aid = id.parse(req.params.id);
    const b = z.object({ dir: z.enum(['up', 'down']) }).parse(req.body);
    await tx(async (c) => {
      const a = (await c.query('SELECT position FROM attributes WHERE id = $1', [aid])).rows[0] ?? fail(404, 'Attribute not found');
      const n = (await c.query(b.dir === 'up' ? 'SELECT id, position FROM attributes WHERE position < $1 ORDER BY position DESC LIMIT 1'
        : 'SELECT id, position FROM attributes WHERE position > $1 ORDER BY position LIMIT 1', [a.position])).rows[0];
      if (!n) return;
      await c.query('UPDATE attributes SET position = 32000 WHERE id = $1', [aid]);
      await c.query('UPDATE attributes SET position = $2 WHERE id = $1', [n.id, a.position]);
      await c.query('UPDATE attributes SET position = $2 WHERE id = $1', [aid, n.position]);
    });
    res.status(204).end();
  });

  app.post('/api/attributes/:id/values', async (req, res) => {
    const b = z.object({ value: z.string().trim().min(1, 'Enter a value').max(50), code }).parse(req.body);
    res.status(201).json((await pool.query(
      'INSERT INTO attribute_values (attribute_id, value, code) VALUES ($1, $2, $3) RETURNING *',
      [id.parse(req.params.id), b.value, b.code])).rows[0]);
  });

  // A value's name can change any time; its code only while no product uses it (SKUs carry the code).
  app.post('/api/attribute-values/:id', async (req, res) => {
    const vid = id.parse(req.params.id);
    const b = z.object({ value: z.string().trim().min(1, 'Enter a value').max(50), code }).parse(req.body);
    const v = (await pool.query('SELECT code, (SELECT count(*) FROM variant_values WHERE attribute_value_id = $1)::int AS used FROM attribute_values WHERE id = $1', [vid])).rows[0]
      ?? fail(404, 'Value not found');
    if (v.used && v.code !== b.code) fail(409, `The code is in the SKU of ${v.used} item(s), so it cannot change`);
    res.json((await pool.query('UPDATE attribute_values SET value = $2, code = $3 WHERE id = $1 RETURNING *', [vid, b.value, b.code])).rows[0]);
  });

  app.post('/api/attribute-values/:id/delete', async (req, res) => {
    const vid = id.parse(req.params.id);
    if ((await pool.query('SELECT 1 FROM variant_values WHERE attribute_value_id = $1 LIMIT 1', [vid])).rowCount) fail(409, 'Items use this value, so it stays');
    await pool.query('DELETE FROM attribute_values WHERE id = $1', [vid]);
    res.status(204).end();
  });

  app.get('/api/units', async (_req, res) => {
    res.json((await pool.query(`SELECT u.*, u.size::float AS size, ((SELECT count(*) FROM variant_units vu WHERE vu.unit_id = u.id) + (SELECT count(*) FROM products p WHERE p.measure_unit_id = u.id))::int AS used FROM units u ORDER BY u.measure <> 'count', u.measure, u.size, u.id`)).rows);
  });

  app.post('/api/units', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(30), code, ...unitMeasure }).parse(req.body);
    if (b.measure === 'count' && b.size !== 1) fail(400, 'A counting unit has size 1; packs get their size on each product');
    res.status(201).json((await pool.query('INSERT INTO units (name, code, measure, size) VALUES ($1, $2, $3, $4) RETURNING *', [b.name, b.code, b.measure, b.size]).catch(baseTaken)).rows[0]);
  });

  app.post('/api/units/:id', async (req, res) => {
    const uid = id.parse(req.params.id);
    const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(30), measure: unitMeasure.measure.optional(), size: unitMeasure.size.optional() }).parse(req.body);
    const u = (await pool.query('SELECT * FROM units WHERE id = $1', [uid])).rows[0] ?? fail(404, 'Unit not found');
    const changes = (b.measure && b.measure !== u.measure) || (b.size !== undefined && b.size !== Number(u.size));
    // Stock and prices of items already sold by this unit depend on its size, so it is fixed once used.
    if (changes && ((await pool.query('SELECT 1 FROM variant_units WHERE unit_id = $1 UNION ALL SELECT 1 FROM products WHERE measure_unit_id = $1 LIMIT 1', [uid])).rowCount))
      fail(409, 'Items use this unit, so its measure and size stay');
    const measure = b.measure ?? u.measure, size = b.size ?? Number(u.size);
    if (measure === 'count' && size !== 1) fail(400, 'A counting unit has size 1');
    res.json((await pool.query('UPDATE units SET name = $2, measure = $3, size = $4 WHERE id = $1 RETURNING *', [uid, b.name, measure, size]).catch(baseTaken)).rows[0]);
  });

  app.post('/api/units/:id/delete', async (req, res) => {
    const uid = id.parse(req.params.id);
    if ((await pool.query('SELECT 1 FROM variant_units WHERE unit_id = $1 UNION ALL SELECT 1 FROM products WHERE measure_unit_id = $1 LIMIT 1', [uid])).rowCount) fail(409, 'Items are sold in this unit, so it stays');
    await pool.query('DELETE FROM units WHERE id = $1', [uid]);
    res.status(204).end();
  });

  app.post('/api/products', async (req, res) => {
    const b = productBody.parse(req.body);
    const product = await tx(async (c) => {
      const cat = (await c.query(
        'SELECT code, EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) AS has_children FROM categories c WHERE id = $1',
        [b.category_id])).rows[0] ?? fail(404, 'Category not found');
      if (cat.has_children) fail(409, 'Pick the deepest category; this one has sub-categories');
      // Sold by measure: every variant's base unit is the measure's smallest unit (g, mm, ml).
      let baseUnit: number | null = null;
      if (b.measure_unit_id) {
        const m = (await c.query('SELECT measure, name FROM units WHERE id = $1', [b.measure_unit_id])).rows[0] ?? fail(404, 'Unit not found');
        if (m.measure === 'count') fail(400, `${m.name} is not a weight, length or volume unit`);
        baseUnit = (await c.query("SELECT id FROM units WHERE measure = $1 AND size = 1", [m.measure])).rows[0]?.id
          ?? fail(409, `No smallest ${m.measure} unit (size 1) in Setup → Units`);
        if (b.variants.some((v) => v.units.find((u) => u.quantity === 1)?.unit_id !== Number(baseUnit))) fail(400, 'The base unit of an item sold by measure must be the smallest unit (e.g. Gram)');
      }

      const p = (await c.query(
        `INSERT INTO products (category_id, name, model_code, description, supplier_id, track_batch, expiry_warn_days, measure_unit_id, tare, min_qty, confirm_qty, quick_qty, shelf_hours)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
        [b.category_id, b.name, b.model_code, b.description, b.supplier_id ?? null, b.track_batch, b.expiry_warn_days,
          b.measure_unit_id ?? null, b.tare, b.min_qty, b.confirm_qty ?? null, b.quick_qty, b.shelf_hours ?? null])).rows[0];

      const allIds = [...new Set(b.variants.flatMap((v) => v.value_ids))];
      const vals = new Map<number, { id: number; attribute_id: number; code: string; position: number }>(
        (await c.query(
          `SELECT v.id, v.attribute_id, v.code, a.position FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id WHERE v.id = ANY($1)`,
          [allIds])).rows.map((r) => [r.id, r]));

      const unitIds: number[] = [];
      let usedAttrs: string | null = null;
      const combos = new Set<string>();
      for (const v of b.variants) {
        const picked = v.value_ids.map((vid) => vals.get(vid) ?? fail(400, `Unknown option value ${vid}`))
          .sort((x, y) => x.position - y.position);
        const attrs = picked.map((x) => x.attribute_id);
        if (new Set(attrs).size !== attrs.length) fail(400, 'A variant can pick only one value per attribute');
        const attrKey = attrs.join(',');
        if (usedAttrs !== null && usedAttrs !== attrKey) fail(400, 'Every variant must answer the same attributes');
        usedAttrs = attrKey;
        const combo = v.value_ids.slice().sort((x, y) => x - y).join(',');
        if (combos.has(combo)) fail(400, 'Two variants have the same options');
        combos.add(combo);
        if (v.units.filter((u) => u.quantity === 1).length !== 1) fail(400, 'Each variant needs exactly one base unit (quantity 1)');

        const sku = [SHOP, cat.code, b.model_code, ...picked.map((x) => x.code)].join('-');
        const variant = (await c.query(
          'INSERT INTO variants (product_id, sku, cost_price, scale_code) VALUES ($1, $2, $3, $4) RETURNING id',
          [p.id, sku, v.cost_price, v.scale_code]).catch(scaleTaken)).rows[0];
        for (const x of picked)
          await c.query('INSERT INTO variant_values (variant_id, attribute_id, attribute_value_id) VALUES ($1, $2, $3)',
            [variant.id, x.attribute_id, x.id]);
        for (const u of v.units)
          unitIds.push(Number((await c.query('INSERT INTO variant_units (variant_id, unit_id, quantity, selling_price, barcode, mrp) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
            [variant.id, u.unit_id, u.quantity, u.selling_price, u.barcode, u.mrp ?? null])).rows[0].id));
      }
      await barcodesOnSave(c, unitIds);
      return p;
    });
    res.status(201).json(product);
  });

  app.get('/api/variants', async (req, res) => {
    const q = z.object({ q: z.string().default(''), category_id: id.optional(), all: z.string().optional() }).parse(req.query);
    const pg = pageOf(req.query, 500);
    sendPage(res, (await pool.query(`SELECT x.*, count(*) OVER () AS total_rows FROM (${variantSelect}
      WHERE ((v.is_active AND p.is_active) OR $3)
        AND ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR v.sku ILIKE '%' || $1 || '%')
        AND ($2::bigint IS NULL OR p.category_id = $2)) x
      ORDER BY x.product_name, x.sku LIMIT $4 OFFSET $5`, [q.q.trim(), q.category_id ?? null, q.all === '1', pg.limit, pg.offset])).rows);
  });

  // Scan: exact SKU (base unit) or a pack barcode.
  app.get('/api/lookup/:code', async (req, res) => {
    res.json(await lookupCode(pool, req.params.code, (await currentTill(pool))?.branch_id ?? null) ?? fail(404, 'Nothing matches that code'));
  });
  app.post('/api/products/:id', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(150).optional(), description: z.string().optional(), is_active: z.boolean().optional(),
      supplier_id: id.nullable().optional(), track_batch: z.boolean().optional(), expiry_warn_days: z.coerce.number().int().min(1).max(365).optional(),
      tare: qty.optional(), min_qty: qty.optional(), confirm_qty: qty.positive().nullish(), quick_qty: z.array(qty.positive()).max(6).optional(),
      shelf_hours: z.coerce.number().int().min(1).max(8760).nullish(), label_name: z.string().trim().max(150).optional() }).parse(req.body);
    const pid = id.parse(req.params.id);
    const out = await tx(async (c) => {
      const was = (await c.query('SELECT track_batch FROM products WHERE id = $1 FOR UPDATE', [pid])).rows[0] ?? fail(404, 'Product not found');
      const r = (await c.query(`UPDATE products SET name = COALESCE($2, name), description = COALESCE($3, description),
        is_active = COALESCE($4, is_active), supplier_id = CASE WHEN $5 THEN $6 ELSE supplier_id END,
        track_batch = COALESCE($7, track_batch), expiry_warn_days = COALESCE($8, expiry_warn_days),
        tare = COALESCE($9, tare), min_qty = COALESCE($10, min_qty), confirm_qty = CASE WHEN $11 THEN $12 ELSE confirm_qty END,
        quick_qty = COALESCE($13, quick_qty), shelf_hours = CASE WHEN $14 THEN $15 ELSE shelf_hours END, label_name = COALESCE($16, label_name) WHERE id = $1 RETURNING *`,
        [pid, b.name ?? null, b.description ?? null, b.is_active ?? null, b.supplier_id !== undefined, b.supplier_id ?? null,
          b.track_batch ?? null, b.expiry_warn_days ?? null, b.tare ?? null, b.min_qty ?? null, b.confirm_qty !== undefined, b.confirm_qty ?? null,
          b.quick_qty ?? null, b.shelf_hours !== undefined, b.shelf_hours ?? null, b.label_name ?? null])).rows[0];
      if (b.track_batch === true && !was.track_batch) {
        // Switched on: what is already on the shelf becomes one "expiry unknown" batch per variant, to be dated on the Expiry page.
        await c.query('UPDATE batches SET quantity = 0 WHERE variant_id IN (SELECT id FROM variants WHERE product_id = $1)', [pid]);
        await c.query(`INSERT INTO batches (variant_id, warehouse_id, batch_no, expiry_date, quantity, unit_cost)
          SELECT v.id, l.warehouse_id, 'BEFORE-' || to_char(now(), 'YYYYMMDD-HH24MISS'), NULL, l.quantity, v.cost_price
          FROM variants v JOIN stock_levels l ON l.variant_id = v.id WHERE v.product_id = $1 AND l.quantity > 0`, [pid]);
      }
      // Switched off: batches stop counting (their history stays in the stock history).
      if (b.track_batch === false && was.track_batch)
        await c.query('UPDATE batches SET quantity = 0 WHERE variant_id IN (SELECT id FROM variants WHERE product_id = $1)', [pid]);
      return r;
    });
    res.json(out);
  });

  // Products → Stores: the item in every open store (zeros too), its batches there, and what is on the way.
  app.get('/api/variants/:id/stores', async (req, res) => {
    const vid = id.parse(req.params.id);
    const v = (await pool.query('SELECT id, reorder_level, cost_price FROM variants WHERE id = $1', [vid])).rows[0] ?? fail(404, 'Item not found');
    const stores = (await pool.query(`SELECT w.id, w.name, b.name AS branch, COALESCE(l.quantity, 0) AS quantity,
        (SELECT json_agg(json_build_object('expiry_date', x.expiry_date, 'quantity', x.quantity) ORDER BY x.expiry_date NULLS FIRST)
           FROM batches x WHERE x.variant_id = $1 AND x.warehouse_id = w.id AND x.quantity > 0) AS batches
      FROM warehouses w LEFT JOIN branches b ON b.id = w.branch_id LEFT JOIN stock_levels l ON l.warehouse_id = w.id AND l.variant_id = $1
      WHERE w.is_active AND NOT w.is_system ORDER BY w.branch_id NULLS LAST, w.id`, [vid])).rows;
    const moving = (await pool.query(`SELECT t.id, t.trf_no, f.name AS from_name, w.name AS to_name, (l.sent_qty - l.received_qty - l.damaged_qty) AS quantity
      FROM stock_transfer_lines l JOIN stock_transfers t ON t.id = l.transfer_id JOIN warehouses f ON f.id = t.from_id JOIN warehouses w ON w.id = t.to_id
      WHERE l.variant_id = $1 AND t.status = 'sent' AND l.sent_qty > l.received_qty + l.damaged_qty ORDER BY t.id`, [vid])).rows;
    res.json({ min: v.reorder_level, cost: Number(v.cost_price), stores, moving });
  });

  app.get('/api/variants/:id/prices', async (req, res) => {
    res.json((await pool.query(`SELECT x.*, u.name AS unit, vu.quantity AS pack FROM price_changes x JOIN variant_units vu ON vu.id = x.variant_unit_id
      JOIN units u ON u.id = vu.unit_id WHERE vu.variant_id = $1 ORDER BY x.id DESC LIMIT 100`, [id.parse(req.params.id)])).rows);
  });

  // SKU and pack sizes never change once saved; prices, barcodes, reorder level and active flag can.
  app.post('/api/variants/:id', async (req, res) => {
    const vid = id.parse(req.params.id);
    const by = preparedBy(req);
    const b = z.object({
      reorder_level: z.coerce.number().int().min(0).optional(),
      is_active: z.boolean().optional(),
      scale_code: z.string().trim().regex(/^[0-9]{0,6}$/, 'Scale code is up to 6 digits').nullish(),
      units: z.array(z.object({ id, selling_price: money, barcode: z.string().trim().max(50).nullish().transform((s) => s || null), mrp: money.nullish() })).default([]),
      net_qty: z.coerce.number().positive().max(1e7).nullish(), net_unit_id: id.nullish(),
      reorder_mode: z.enum(['auto', 'minmax', 'off']).optional(), max_level: z.coerce.number().int().min(0).nullish(),
    }).parse(req.body);
    await tx(async (c) => {
      const r = await c.query('UPDATE variants SET reorder_level = COALESCE($2, reorder_level), is_active = COALESCE($3, is_active) WHERE id = $1',
        [vid, b.reorder_level ?? null, b.is_active ?? null]);
      if (!r.rowCount) fail(404, 'Variant not found');
      if (b.scale_code !== undefined) await c.query('UPDATE variants SET scale_code = $2 WHERE id = $1', [vid, b.scale_code || null]).catch(scaleTaken);
      if (b.reorder_mode) await c.query('UPDATE variants SET reorder_mode = $2 WHERE id = $1', [vid, b.reorder_mode]);
      if (b.max_level !== undefined) await c.query('UPDATE variants SET max_level = $2 WHERE id = $1', [vid, b.max_level]);
      if (b.net_qty !== undefined) await c.query('UPDATE variants SET net_qty = $2, net_unit_id = $3 WHERE id = $1', [vid, b.net_qty || null, b.net_qty ? b.net_unit_id ?? null : null]);
      if (b.units.length) await drawerLock(c);
      for (const u of b.units) {
        const old = (await c.query('SELECT selling_price FROM variant_units WHERE id = $1 AND variant_id = $2 FOR UPDATE', [u.id, vid])).rows[0]
          ?? fail(400, `Unit ${u.id} is not part of this variant`);
        await c.query('UPDATE variant_units SET barcode = $2, mrp = CASE WHEN $3 THEN $4 ELSE mrp END WHERE id = $1', [u.id, u.barcode, u.mrp !== undefined, u.mrp ?? null])
          .catch((e) => { if ((e as { constraint?: string }).constraint === 'variant_units_barcode_key') fail(409, `Barcode ${u.barcode} is already on another item`); throw e; });
        await setPrice(c, { unitId: u.id, price: u.selling_price, reason: 'Edited on Products', by });
      }
    });
    res.status(204).end();
  });
}
