import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { pool, tx } from './core/db.js';
import { rebuildBooks } from './accounting/postings.js';
import { type Db, loadUnits, logPrice, moveStock, nextNo, preparedBy, reverseDoc, StockError } from './inventory/stock.js';
import { registerPurchasing } from './purchasing/orders.js';
import { registerPayables } from './purchasing/payables.js';
import { EXPIRY_SELECT, registerBatches } from './inventory/batches.js';
import { registerAccounting } from './accounting/controller.js';
import { registerCustomers } from './customers/customers.js';
import { registerOffers } from './offers/routes.js';
import { checkKisti, kistiBody, saveKisti } from './customers/kisti.js';
import { priceCart } from './offers/engine.js';
import { checkVoidPoints, pointBalance, pointRules, pointsEarned, pointsOnReturn, usePoints } from './customers/points.js';
import { customerBalance } from './accounting/engine.js';
import { postDoc, voidDoc } from './accounting/postings.js';
import { cents, code, fail, fmtMoney, HttpError, id, money, setCurrency } from './core/util.js';

export const app = express();
app.use(express.json());
registerPurchasing(app);
registerPayables(app);
registerBatches(app);
registerAccounting(app);
registerCustomers(app);
registerOffers(app);
// Currency for server messages; refreshed on every settings save.
pool.query('SELECT currency_symbol, currency_after, number_format FROM shop_settings').then((r) => setCurrency(r.rows[0])).catch(() => {});

const SHOP = process.env.SHOP_CODE ?? 'XS';


// ---------- categories ----------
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

// ---------- attributes & units ----------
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
  res.json((await pool.query('SELECT u.*, (SELECT count(*) FROM variant_units vu WHERE vu.unit_id = u.id)::int AS used FROM units u ORDER BY u.id')).rows);
});

app.post('/api/units', async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(30), code }).parse(req.body);
  res.status(201).json((await pool.query('INSERT INTO units (name, code) VALUES ($1, $2) RETURNING *', [b.name, b.code])).rows[0]);
});

app.post('/api/units/:id', async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1, 'Enter a name').max(30) }).parse(req.body);
  const r = await pool.query('UPDATE units SET name = $2 WHERE id = $1 RETURNING *', [id.parse(req.params.id), b.name]);
  res.json(r.rows[0] ?? fail(404, 'Unit not found'));
});

app.post('/api/units/:id/delete', async (req, res) => {
  const uid = id.parse(req.params.id);
  if ((await pool.query('SELECT 1 FROM variant_units WHERE unit_id = $1 LIMIT 1', [uid])).rowCount) fail(409, 'Items are sold in this unit, so it stays');
  await pool.query('DELETE FROM units WHERE id = $1', [uid]);
  res.status(204).end();
});

// ---------- products ----------
const productBody = z.object({
  category_id: id,
  name: z.string().trim().min(1).max(150),
  model_code: code,
  description: z.string().default(''),
  supplier_id: id.nullish(),
  track_batch: z.boolean().default(false),
  expiry_warn_days: z.coerce.number().int().min(1).max(365).default(30),
  variants: z.array(z.object({
    value_ids: z.array(id).default([]),
    cost_price: money,
    units: z.array(z.object({
      unit_id: id,
      quantity: z.coerce.number().int().positive(),
      selling_price: money,
      barcode: z.string().trim().max(50).optional().transform((s) => s || null),
    })).min(1),
  })).min(1),
});

app.post('/api/products', async (req, res) => {
  const b = productBody.parse(req.body);
  const product = await tx(async (c) => {
    const cat = (await c.query(
      'SELECT code, EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) AS has_children FROM categories c WHERE id = $1',
      [b.category_id])).rows[0] ?? fail(404, 'Category not found');
    if (cat.has_children) fail(409, 'Pick the deepest category; this one has sub-categories');

    const p = (await c.query(
      'INSERT INTO products (category_id, name, model_code, description, supplier_id, track_batch, expiry_warn_days) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
      [b.category_id, b.name, b.model_code, b.description, b.supplier_id ?? null, b.track_batch, b.expiry_warn_days])).rows[0];

    const allIds = [...new Set(b.variants.flatMap((v) => v.value_ids))];
    const vals = new Map<number, { id: number; attribute_id: number; code: string; position: number }>(
      (await c.query(
        `SELECT v.id, v.attribute_id, v.code, a.position FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id WHERE v.id = ANY($1)`,
        [allIds])).rows.map((r) => [r.id, r]));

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
        'INSERT INTO variants (product_id, sku, cost_price) VALUES ($1, $2, $3) RETURNING id',
        [p.id, sku, v.cost_price])).rows[0];
      for (const x of picked)
        await c.query('INSERT INTO variant_values (variant_id, attribute_id, attribute_value_id) VALUES ($1, $2, $3)',
          [variant.id, x.attribute_id, x.id]);
      for (const u of v.units)
        await c.query('INSERT INTO variant_units (variant_id, unit_id, quantity, selling_price, barcode) VALUES ($1, $2, $3, $4, $5)',
          [variant.id, u.unit_id, u.quantity, u.selling_price, u.barcode]);
    }
    return p;
  });
  res.status(201).json(product);
});

const variantSelect = `
  SELECT v.id, v.sku, v.cost_price, v.stock_quantity, v.reorder_level, v.is_active, p.is_active AS product_active,
         p.id AS product_id, p.name AS product_name, p.supplier_id, p.category_id, c.name AS category_name,
         p.track_batch, p.expiry_warn_days,
         CASE WHEN p.track_batch THEN (SELECT json_agg(json_build_object('id', b.id, 'batch_no', b.batch_no, 'expiry_date', b.expiry_date,
             'quantity', b.quantity, 'expired', b.expiry_date < current_date) ORDER BY b.expiry_date NULLS FIRST, b.id)
           FROM batches b WHERE b.variant_id = v.id AND b.quantity > 0) END AS batches,
         CASE WHEN p.track_batch THEN (SELECT COALESCE(sum(b.quantity), 0)::int FROM batches b WHERE b.variant_id = v.id AND b.expiry_date < current_date) ELSE 0 END AS expired_qty,
         COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position)
                   FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id
                   JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options,
         (SELECT json_agg(json_build_object('id', vu.id, 'unit_id', u.id, 'unit', u.name, 'unit_code', u.code,
                   'quantity', vu.quantity, 'selling_price', vu.selling_price, 'barcode', vu.barcode) ORDER BY vu.quantity)
          FROM variant_units vu JOIN units u ON u.id = vu.unit_id WHERE vu.variant_id = v.id) AS units
  FROM variants v JOIN products p ON p.id = v.product_id JOIN categories c ON c.id = p.category_id`;

app.get('/api/variants', async (req, res) => {
  const q = z.object({ q: z.string().default(''), category_id: id.optional(), all: z.string().optional() }).parse(req.query);
  res.json((await pool.query(`${variantSelect}
    WHERE ((v.is_active AND p.is_active) OR $3)
      AND ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR v.sku ILIKE '%' || $1 || '%')
      AND ($2::bigint IS NULL OR p.category_id = $2)
    ORDER BY p.name, v.sku LIMIT 500`, [q.q.trim(), q.category_id ?? null, q.all === '1'])).rows);
});

// Scan: exact SKU (base unit) or a pack barcode.
app.get('/api/lookup/:code', async (req, res) => {
  const c = req.params.code.trim();
  const row = (await pool.query(`${variantSelect}
    WHERE v.is_active AND p.is_active AND (upper(v.sku) = upper($1) OR EXISTS (SELECT 1 FROM variant_units b WHERE b.variant_id = v.id AND b.barcode = $1))`, [c])).rows[0];
  if (!row) return fail(404, 'Nothing matches that code');
  const hit = row.units.find((u: { barcode: string | null }) => u.barcode === c) ?? row.units.find((u: { quantity: number }) => u.quantity === 1);
  res.json({ variant: row, variant_unit_id: hit.id });
});

// ---------- sales lines ----------
const lines = z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive() })).min(1);


// ---------- sales ----------
const saleBody = z.object({
  lines,
  discount: money.default(0),
  payment_method: z.enum(['Cash', 'Card', 'Mobile']),
  cash_received: money.optional(),
  confirm_expired: z.boolean().default(false), // the cashier said yes to selling expired goods (Warn rule only)
  customer_id: id.nullish(),
  on_credit: money.default(0),                  // part of the bill the customer owes (baki)
  confirm_credit: z.boolean().default(false),   // the cashier said yes to going over the credit limit (Warn rule only)
  points_used: z.coerce.number().int().min(0).default(0), // loyalty points spent as money off
  kisti: kistiBody.optional(),                  // installments: on_credit is the part paid monthly
  promo_code: z.string().trim().max(30).optional(), // offers engine: shared or personal promo code
});

// creditCents: value of goods returned in an exchange, taken off what the customer must pay now.
async function createSale(c: Db, b: z.infer<typeof saleBody>, by: string, creditCents = 0) {
  const units = await loadUnits(c, b.lines.map((l) => l.variant_unit_id));
  let subtotal = 0;
  const priced = b.lines.map((l) => {
    const u = units.get(l.variant_unit_id) ?? fail(400, `Unknown unit ${l.variant_unit_id}`);
    const line = cents(u.selling_price) * l.quantity;
    subtotal += line;
    return { ...l, u, base: l.quantity * u.quantity, line };
  });
  // Offers (item offers, bill offers, personal discount, promo code), then the cashier's own discount.
  // ponytail: offer limits (pieces, uses) are checked without a lock; two tills at the same instant could pass one over.
  const offer = await priceCart(c, priced.map((l) => ({ variant_id: l.u.variant_id, line: l.line, base: l.base })), { customerId: b.customer_id ?? null, code: b.promo_code });
  const manual = cents(b.discount);
  if (manual > 0 && offer.total > 0 && !(await c.query('SELECT manual_with_offers FROM shop_settings')).rows[0].manual_with_offers)
    fail(400, 'This bill already has an offer; a discount on top is not allowed (Setup → Rules → Offers)');
  const discount = offer.total + manual;
  if (discount > subtotal) fail(400, 'Discount is larger than the bill');
  // Each line's share of all discounts, so returns refund what the item really cost.
  const manualParts = (() => {
    const w = priced.map((l, i) => l.line - offer.lines[i].discount), sum = w.reduce((t, x) => t + x, 0);
    if (!manual || !sum) return w.map(() => 0);
    const parts = w.map((x) => Math.floor(manual * x / sum));
    parts[w.indexOf(Math.max(...w))] += manual - parts.reduce((t, x) => t + x, 0);
    return parts;
  })();
  if (b.promo_code && offer.code && !offer.code.ok) fail(400, offer.code.message); // a typed code that can't apply stops the bill, never silently dropped
  const customerId = b.customer_id ?? offer.code?.customer_id ?? null;
  const { vat_percent: vatPct, expired_sale_rule: rule } = (await c.query('SELECT vat_percent, expired_sale_rule FROM shop_settings')).rows[0];
  // Batch-tracked items: is there enough stock that has not expired?
  const need = new Map<number, number>();
  for (const l of priced) need.set(l.u.variant_id, (need.get(l.u.variant_id) ?? 0) + l.base);
  const short = (await c.query(`SELECT v.id, v.sku, p.name, COALESCE(sum(b.quantity) FILTER (WHERE b.expiry_date IS NULL OR b.expiry_date >= current_date), 0)::int AS good,
      COALESCE(sum(b.quantity) FILTER (WHERE b.expiry_date < current_date), 0)::int AS expired
    FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN batches b ON b.variant_id = v.id AND b.quantity > 0
    WHERE v.id = ANY($1) AND p.track_batch GROUP BY v.id, p.name`, [[...need.keys()]])).rows
    .filter((r) => r.good < need.get(r.id)! && r.expired > 0).map((r) => ({ ...r, need: need.get(r.id) }));
  if (short.length && rule === 'block')
    fail(409, `Expired: ${short.map((s) => `${s.name} (${s.good} good, ${s.expired} expired)`).join(', ')}. Take the expired items off the shelf`, { expired: short });
  if (short.length && !b.confirm_expired)
    fail(409, `Some of these are past their expiry date: ${short.map((s) => s.name).join(', ')}. Sell anyway?`, { expired: short, confirm: true });
  const expiredMode = short.length ? 'last' as const : 'block' as const;
  const vat = Math.round((subtotal - discount) * vatPct / 100);
  const total = subtotal - discount + vat;
  const credit = Math.min(creditCents, total);
  const onCredit = cents(b.on_credit);
  if (onCredit > total - credit) fail(400, 'The credit part is more than the bill');
  const customer = customerId ? (await c.query('SELECT * FROM customers WHERE id = $1 FOR UPDATE', [customerId])).rows[0] ?? fail(404, 'Customer not found') : null;
  if (customer && !customer.is_active) fail(409, `${customer.name} is not active`);
  if (onCredit > 0 && !b.kisti) {
    if (!customer) fail(400, 'Choose the customer for a credit sale');
    const owes = await customerBalance(c, customer.id);
    const limit = cents(customer.credit_limit);
    if (owes + onCredit > limit) {
      const { credit_limit_rule: rule } = (await c.query('SELECT credit_limit_rule FROM shop_settings')).rows[0];
      const msg = `${customer.name} owes ${fmtMoney(owes / 100)}; this makes it ${fmtMoney((owes + onCredit) / 100)}, over the limit of ${fmtMoney(limit / 100)}`;
      if (rule === 'block' || limit === 0) fail(409, limit === 0 ? `${customer.name} has no credit limit. Set one in Customers first` : `${msg}. Take payment first`);
      if (!b.confirm_credit) fail(409, `${msg}. Allow it?`, { credit_over: true, confirm: true });
    }
  }
  const rules = await pointRules(c);
  const pointsPaid = await usePoints(c, rules, customer?.id ?? null, b.points_used, total - credit - onCredit);
  const due = total - credit - onCredit - pointsPaid;
  const kisti = b.kisti ? await checkKisti(c, b.kisti, { customer, variantIds: priced.map((l) => l.u.variant_id), total: total - credit, rest: onCredit,
    today: (await c.query('SELECT current_date::text AS d')).rows[0].d }) : null;
  let change: number | null = null;
  if (b.payment_method === 'Cash') {
    const got = cents(b.cash_received ?? (due === 0 ? 0 : -1));
    if (got < due) fail(400, 'Cash received is less than the amount due');
    change = got - due;
  }
  const no = await nextNo(c, 'INV');
  const s = (await c.query(
    `INSERT INTO sales (invoice_no, prepared_by, subtotal, discount, vat, total, credit, payment_method, cash_received, change_due, customer_id, on_credit)
     VALUES ($9, $10, $1/100.0, $2/100.0, $7/100.0, $3/100.0, $8/100.0, $4, $5/100.0, $6/100.0, $11, $12/100.0) RETURNING *`,
    [subtotal, discount, total, b.payment_method, b.payment_method === 'Cash' ? cents(b.cash_received ?? 0) : null, change, vat, credit, no, by, customer?.id ?? null, onCredit])).rows[0];
  // Same variant on two lines (bottle + carton) is summed by sequential updates in one transaction.
  for (const [i, l] of priced.entries()) {
    const after = await moveStock(c, { variantId: l.u.variant_id, change: -l.base, reason: 'sale', doc: { type: 'sale', id: s.id, no }, by, expired: expiredMode });
    const line = (await c.query(
      `INSERT INTO sale_lines (sale_id, variant_unit_id, variant_id, quantity, base_quantity, unit_price, line_total, cost_price, discount, offer_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7/100.0, $8, $9/100.0, $10) RETURNING id`,
      [s.id, l.variant_unit_id, l.u.variant_id, l.quantity, l.base, l.u.selling_price, l.line, after.cost_price, offer.lines[i].discount + manualParts[i], offer.lines[i].label])).rows[0];
    for (const p of after.parts) if (p.batch_id)
      await c.query('INSERT INTO sale_line_batches (sale_line_id, batch_id, quantity) VALUES ($1, $2, $3)', [line.id, p.batch_id, -p.change]);
  }
  const earned = customer ? await pointsEarned(c, rules, { lines: priced.map((l) => ({ variant_id: l.u.variant_id, paisa: l.line })), subtotal, discount, total, notEarning: credit + pointsPaid }) : 0;
  if (offer.total) {
    await c.query('UPDATE sales SET offer_discount = $2 / 100.0 WHERE id = $1', [s.id, offer.total]);
    for (const a of offer.applied) await c.query('INSERT INTO sale_offers (sale_id, offer_id, label, code, amount, pieces) VALUES ($1, $2, $3, $4, $5 / 100.0, $6)',
      [s.id, a.offer_id, a.label, a.code, a.amount, a.pieces]);
  }
  if (kisti) {
    await c.query('UPDATE sales SET kisti_charge = $2 / 100.0 WHERE id = $1', [s.id, kisti.charge]);
    await saveKisti(c, b.kisti!, { saleId: s.id, customerId: customer!.id, down: total - credit - onCredit, rest: onCredit, charge: kisti.charge, pct: kisti.pct });
  }
  if (earned || pointsPaid) await c.query('UPDATE sales SET points_earned = $2, points_used = $3, points_paid = $4 / 100.0, point_value = $5 WHERE id = $1',
    [s.id, earned, b.points_used, pointsPaid, rules.value]);
  await postDoc(c, 'sale', s.id, { by });
  return { sale: s, leftover: creditCents - credit };
}

app.post('/api/sales', async (req, res) => {
  const b = saleBody.parse(req.body);
  const { sale } = await tx((c) => createSale(c, b, preparedBy(req)));
  res.status(201).json({ ...(await saleById(sale.id)), points_balance: sale.customer_id ? await pointBalance(pool, sale.customer_id) : null });
});

// ---------- returns & exchanges ----------
// Accepts the full number (INV-2026-00123) or just the digits (123 = this year's 123rd bill).
app.get('/api/sales/find/:no', async (req, res) => {
  const raw = req.params.no.trim().toUpperCase();
  const digits = /^\d+$/.test(raw) ? `INV-${new Date().getFullYear()}-${raw.padStart(5, '0')}` : raw;
  const r = (await pool.query('SELECT id FROM sales WHERE invoice_no = $1', [digits])).rows[0] ?? fail(404, `No sale with invoice number ${req.params.no}`);
  res.json(await saleById(r.id));
});

app.get('/api/returns', async (_req, res) => {
  res.json((await pool.query(`
    SELECT r.*, (SELECT invoice_no FROM sales WHERE id = r.sale_id) AS sale_no,
           (SELECT invoice_no FROM sales WHERE id = r.exchange_sale_id) AS exchange_sale_no,
           json_agg(json_build_object('name', p.name, 'sku', v.sku, 'quantity', rl.quantity, 'unit', u.name,
             'amount', rl.amount, 'restock', rl.restock) ORDER BY rl.id) AS lines
    FROM returns r JOIN return_lines rl ON rl.return_id = r.id JOIN variants v ON v.id = rl.variant_id
    JOIN products p ON p.id = v.product_id JOIN sale_lines sl ON sl.id = rl.sale_line_id
    JOIN variant_units vu ON vu.id = sl.variant_unit_id JOIN units u ON u.id = vu.unit_id
    GROUP BY r.id ORDER BY r.id DESC LIMIT 100`)).rows);
});

app.post('/api/returns', async (req, res) => {
  const b = z.object({
    sale_id: id,
    lines: z.array(z.object({ sale_line_id: id, quantity: z.coerce.number().int().positive(), restock: z.boolean().default(true) })).min(1),
    reason: z.string().trim().max(200).default(''),
    refund_method: z.enum(['Cash', 'Card', 'Mobile']).default('Cash'),
    exchange: saleBody.optional(),
  }).parse(req.body);
  const by = preparedBy(req);
  const out = await tx(async (c) => {
    // Lock the sale so two returns of the same bill can't both pass the quantity check.
    const sale = (await c.query('SELECT * FROM sales WHERE id = $1 FOR UPDATE', [b.sale_id])).rows[0] ?? fail(404, 'Sale not found');
    if (sale.voided_at) fail(409, 'That sale was cancelled');
    const sold = new Map<number, { variant_id: number; quantity: number; base_quantity: number; line_total: number; cost_price: number; returned: number; discount: number }>(
      (await c.query(`SELECT l.*, COALESCE((SELECT sum(r.quantity) FROM return_lines r WHERE r.sale_line_id = l.id), 0)::int AS returned
        FROM sale_lines l WHERE l.sale_id = $1`, [b.sale_id])).rows.map((r) => [r.id, r]));
    // What the customer actually paid per line: the line after its discounts (offers, bill discount), plus its VAT.
    const net = Number(sale.subtotal) - Number(sale.discount);
    const ratio = net > 0 ? sale.total / net : 0;
    let amount = 0;
    const rows = b.lines.map((l) => {
      const s = sold.get(l.sale_line_id) ?? fail(400, 'That item is not on this bill');
      if (l.quantity > s.quantity - s.returned) fail(400, `Only ${s.quantity - s.returned} of that item can still be returned`);
      const a = Math.round((cents(s.line_total) - cents(s.discount)) * ratio * l.quantity / s.quantity);
      amount += a;
      return { ...l, s, a, base: (s.base_quantity / s.quantity) * l.quantity };
    });
    if (new Set(b.lines.map((l) => l.sale_line_id)).size !== b.lines.length) fail(400, 'An item is listed twice');

    const ex = b.exchange ? await createSale(c, b.exchange, by, amount) : null;
    // Points: its share of the points earned is taken back; its share of the points used goes back as points, not cash.
    const pts = await pointsOnReturn(c, sale, amount);
    const backPaid = Math.min(pts.backPaid, ex ? ex.leftover : amount);
    let refund = (ex ? ex.leftover : amount) - backPaid;
    // A bill bought on credit: the return first lowers what the customer still owes; only the rest is paid out.
    let owed = 0;
    if (sale.customer_id && cents(sale.on_credit) > 0) {
      owed = Math.min(refund, Math.max(0, await customerBalance(c, sale.customer_id)));
      refund -= owed;
    }
    const no = await nextNo(c, 'RET');
    const r = (await c.query(
      `INSERT INTO returns (return_no, prepared_by, sale_id, exchange_sale_id, amount, refund_amount, refund_method, reason, customer_credit)
       VALUES ($7, $8, $1, $2, $3/100.0, $4/100.0, $5, $6, $9/100.0) RETURNING *`,
      [b.sale_id, ex?.sale.id ?? null, amount, refund, b.refund_method, b.reason, no, by, owed])).rows[0];
    if (pts.taken || pts.back) Object.assign(r, (await c.query('UPDATE returns SET points_taken = $2, points_back = $3, points_back_paid = $4 / 100.0, point_value = $5 WHERE id = $1 RETURNING *',
      [r.id, pts.taken, pts.back, backPaid, pts.value])).rows[0]);
    for (const l of rows) {
      await c.query(`INSERT INTO return_lines (return_id, sale_line_id, variant_id, quantity, base_quantity, amount, restock)
        VALUES ($1, $2, $3, $4, $5, $6/100.0, $7)`, [r.id, l.sale_line_id, l.s.variant_id, l.quantity, l.base, l.a, l.restock]);
      // Back into the batches it was sold from (latest expiry first), at what it cost when it was sold.
      let left = l.base;
      const parts = (await c.query(`SELECT x.*, x.quantity - x.returned AS open FROM sale_line_batches x JOIN batches b ON b.id = x.batch_id
        WHERE x.sale_line_id = $1 AND x.quantity > x.returned ORDER BY b.expiry_date DESC NULLS LAST, b.id DESC`, [l.sale_line_id])).rows;
      for (const p of parts) {
        if (!left) break;
        const n = Math.min(left, p.open);
        left -= n;
        await c.query('UPDATE sale_line_batches SET returned = returned + $3 WHERE sale_line_id = $1 AND batch_id = $2', [l.sale_line_id, p.batch_id, n]);
        if (l.restock) await moveStock(c, { variantId: l.s.variant_id, change: n, reason: 'return', doc: { type: 'return', id: r.id, no }, unitCost: l.s.cost_price, batchId: p.batch_id, by });
      }
      if (left && l.restock) await moveStock(c, { variantId: l.s.variant_id, change: left, reason: 'return', doc: { type: 'return', id: r.id, no }, unitCost: l.s.cost_price, by });
    }
    await postDoc(c, 'return', r.id, { by });
    return { r, exId: ex?.sale.id };
  });
  res.status(201).json({ return: { ...out.r, sale_no: (await saleById(b.sale_id)).invoice_no }, exchange_sale: out.exId ? await saleById(out.exId) : null });
});

const salesSelect = `
  SELECT s.*, json_agg(json_build_object('sku', v.sku, 'name', p.name, 'options',
           COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv
             JOIN attribute_values av ON av.id = vv.attribute_value_id JOIN attributes a ON a.id = vv.attribute_id
             WHERE vv.variant_id = v.id), ''),
           'id', l.id, 'unit', u.name, 'quantity', l.quantity, 'unit_price', l.unit_price, 'line_total', l.line_total,
           'returned', COALESCE((SELECT sum(r.quantity) FROM return_lines r WHERE r.sale_line_id = l.id), 0),
           'discount', l.discount, 'offer_label', l.offer_label) ORDER BY l.id) AS lines,
         (SELECT json_agg(json_build_object('label', so.label, 'code', so.code, 'amount', so.amount)) FROM sale_offers so WHERE so.sale_id = s.id) AS offers,
         COALESCE((SELECT sum(r.amount) FROM returns r WHERE r.sale_id = s.id), 0) AS returned_amount,
         (SELECT o.invoice_no FROM returns r JOIN sales o ON o.id = r.sale_id WHERE r.exchange_sale_id = s.id) AS exchange_of,
         (SELECT json_build_object('id', cu.id, 'name', cu.name, 'phone', cu.phone) FROM customers cu WHERE cu.id = s.customer_id) AS customer,
         (SELECT json_build_object('plan_no', k.plan_no, 'months', k.months, 'charge', k.charge, 'imei', k.imei,
            'parts', (SELECT json_agg(json_build_object('n', i.n, 'due_date', i.due_date::text, 'amount', i.amount) ORDER BY i.n) FROM kisti_installments i WHERE i.plan_id = k.id))
          FROM kisti_plans k WHERE k.sale_id = s.id) AS kisti
  FROM sales s JOIN sale_lines l ON l.sale_id = s.id JOIN variants v ON v.id = l.variant_id
  JOIN products p ON p.id = v.product_id JOIN variant_units vu ON vu.id = l.variant_unit_id JOIN units u ON u.id = vu.unit_id`;
const saleById = async (sid: number) => (await pool.query(`${salesSelect} WHERE s.id = $1 GROUP BY s.id`, [sid])).rows[0];

app.get('/api/sales', async (req, res) => {
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().parse(req.query.date);
  const cust = id.optional().parse(req.query.customer_id);
  res.json((await pool.query(`${salesSelect} WHERE ($1::date IS NULL OR s.created_at::date = $1::date) AND ($2::bigint IS NULL OR s.customer_id = $2)
    GROUP BY s.id ORDER BY s.id DESC LIMIT 300`, [day ?? null, cust ?? null])).rows);
});

app.post('/api/sales/:id/void', async (req, res) => {
  const sid = id.parse(req.params.id);
  const by = preparedBy(req);
  await tx(async (c) => {
    if ((await c.query('SELECT 1 FROM returns WHERE sale_id = $1 OR exchange_sale_id = $1', [sid])).rowCount)
      fail(409, 'This bill has a return or exchange; use Returns instead of cancelling');
    await checkVoidPoints(c, sid);
    const s = (await c.query('UPDATE sales SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id, invoice_no', [sid])).rows[0];
    if (!s) fail(409, 'Sale not found or already cancelled');
    await reverseDoc(c, { docType: 'sale', docId: sid, from: 'sale', reason: 'sale_void', no: s.invoice_no, by });
    await voidDoc(c, 'sale', sid, { by });
  });
  res.status(204).end();
});

// ---------- stock history & adjustments ----------
// Latest stock movements across all items, for the Stock history page.
app.get('/api/movements', async (_req, res) => {
  res.json((await pool.query(`
    SELECT m.*, v.sku, p.name AS product_name, b.batch_no, b.expiry_date FROM stock_movements m
    JOIN variants v ON v.id = m.variant_id JOIN products p ON p.id = v.product_id LEFT JOIN batches b ON b.id = m.batch_id
    ORDER BY m.id DESC LIMIT 300`)).rows);
});

app.get('/api/variants/:id/movements', async (req, res) => {
  res.json((await pool.query(`SELECT m.*, b.batch_no, b.expiry_date FROM stock_movements m LEFT JOIN batches b ON b.id = m.batch_id
    WHERE m.variant_id = $1 ORDER BY m.id DESC LIMIT 500`, [id.parse(req.params.id)])).rows);
});

const ADJ_REASONS = ['Count correction', 'Damaged', 'Expired', 'Lost / stolen', 'Found', 'Own use / sample', 'Expiry dates entered'] as const;

// The shelf count is the truth: type what is really there and the difference is posted.
// Batch-tracked items are counted per batch (batch_id); stock found without a batch on record comes in as a new batch.
app.post('/api/adjustments', async (req, res) => {
  const b = z.object({
    reason: z.enum(ADJ_REASONS),
    note: z.string().trim().max(200).default(''),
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
    const vs = new Map<number, { stock_quantity: number; track_batch: boolean; sku: string }>((await c.query(
      'SELECT v.id, v.sku, v.stock_quantity, p.track_batch FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1) FOR UPDATE OF v',
      [b.lines.map((l) => l.variant_id)])).rows.map((r) => [r.id, r]));
    const changes = [];
    for (const l of b.lines) {
      const v = vs.get(l.variant_id) ?? fail(400, `Unknown variant ${l.variant_id}`);
      let before = v.stock_quantity;
      if (v.track_batch && l.batch_id) {
        before = (await c.query('SELECT quantity FROM batches WHERE id = $1 AND variant_id = $2 FOR UPDATE', [l.batch_id, l.variant_id])).rows[0]?.quantity
          ?? fail(400, `That batch is not part of ${v.sku}`);
      } else if (v.track_batch) {
        before = 0; // a batch found on the shelf that the system does not know
        if (!l.counted) continue;
      } else if (l.batch_id) fail(400, `${v.sku} does not track batches`);
      if (l.counted !== before) changes.push({ ...l, before, track: v.track_batch });
    }
    if (!changes.length) fail(400, 'The counts match the system; nothing to adjust');
    const no = await nextNo(c, 'ADJ');
    const a = (await c.query('INSERT INTO adjustments (adj_no, reason, note, prepared_by) VALUES ($1, $2, $3, $4) RETURNING *', [no, b.reason, b.note, by])).rows[0];
    for (const l of changes) {
      const m = await moveStock(c, { variantId: l.variant_id, change: l.counted - l.before, reason: 'adjustment', doc: { type: 'adjustment', id: a.id, no }, by,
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

// ---------- edits ----------
app.post('/api/products/:id', async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1).max(150).optional(), description: z.string().optional(), is_active: z.boolean().optional(),
    supplier_id: id.nullable().optional(), track_batch: z.boolean().optional(), expiry_warn_days: z.coerce.number().int().min(1).max(365).optional() }).parse(req.body);
  const pid = id.parse(req.params.id);
  const out = await tx(async (c) => {
    const was = (await c.query('SELECT track_batch FROM products WHERE id = $1 FOR UPDATE', [pid])).rows[0] ?? fail(404, 'Product not found');
    const r = (await c.query(`UPDATE products SET name = COALESCE($2, name), description = COALESCE($3, description),
      is_active = COALESCE($4, is_active), supplier_id = CASE WHEN $5 THEN $6 ELSE supplier_id END,
      track_batch = COALESCE($7, track_batch), expiry_warn_days = COALESCE($8, expiry_warn_days) WHERE id = $1 RETURNING *`,
      [pid, b.name ?? null, b.description ?? null, b.is_active ?? null, b.supplier_id !== undefined, b.supplier_id ?? null,
        b.track_batch ?? null, b.expiry_warn_days ?? null])).rows[0];
    if (b.track_batch === true && !was.track_batch) {
      // Switched on: what is already on the shelf becomes one "expiry unknown" batch per variant, to be dated on the Expiry page.
      await c.query('UPDATE batches SET quantity = 0 WHERE variant_id IN (SELECT id FROM variants WHERE product_id = $1)', [pid]);
      await c.query(`INSERT INTO batches (variant_id, batch_no, expiry_date, quantity, unit_cost)
        SELECT id, 'BEFORE-' || to_char(now(), 'YYYYMMDD-HH24MISS'), NULL, stock_quantity, cost_price FROM variants WHERE product_id = $1 AND stock_quantity > 0`, [pid]);
    }
    // Switched off: batches stop counting (their history stays in the stock history).
    if (b.track_batch === false && was.track_batch)
      await c.query('UPDATE batches SET quantity = 0 WHERE variant_id IN (SELECT id FROM variants WHERE product_id = $1)', [pid]);
    return r;
  });
  res.json(out);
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
    units: z.array(z.object({ id, selling_price: money, barcode: z.string().trim().max(50).nullish().transform((s) => s || null) })).default([]),
  }).parse(req.body);
  await tx(async (c) => {
    const r = await c.query('UPDATE variants SET reorder_level = COALESCE($2, reorder_level), is_active = COALESCE($3, is_active) WHERE id = $1',
      [vid, b.reorder_level ?? null, b.is_active ?? null]);
    if (!r.rowCount) fail(404, 'Variant not found');
    for (const u of b.units) {
      const old = (await c.query('SELECT selling_price FROM variant_units WHERE id = $1 AND variant_id = $2 FOR UPDATE', [u.id, vid])).rows[0]
        ?? fail(400, `Unit ${u.id} is not part of this variant`);
      await c.query('UPDATE variant_units SET selling_price = $2, barcode = $3 WHERE id = $1', [u.id, u.selling_price, u.barcode]);
      if (cents(old.selling_price) !== cents(u.selling_price)) await logPrice(c, u.id, old.selling_price, u.selling_price, 'Edited on Products', by);
    }
  });
  res.status(204).end();
});

// ---------- settings & suppliers ----------
app.get('/api/settings', async (_req, res) => {
  res.json((await pool.query('SELECT * FROM shop_settings')).rows[0]);
});

app.post('/api/settings', async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(1).max(100), address: z.string().trim().max(200), phone: z.string().trim().max(30),
    vat_percent: z.coerce.number().min(0).max(100), receipt_footer: z.string().trim().max(200),
    over_receipt_rule: z.enum(['block', 'warn', 'limit']).default('warn'), over_receipt_limit_pct: z.coerce.number().min(0).max(100).default(10),
    expired_sale_rule: z.enum(['block', 'warn']).default('block'), min_margin_pct: z.coerce.number().min(0).max(100).default(10),
    drawer_required: z.boolean().default(true), cash_short_flag: money.default(100),
    credit_limit_rule: z.enum(['block', 'warn']).default('block'), credit_days: z.coerce.number().int().min(1).max(365).default(30),
    currency_symbol: z.string().trim().min(1, 'Enter the currency symbol').max(8).default('Tk'), currency_after: z.boolean().default(false),
    number_format: z.enum(['en-US', 'en-IN', 'de-DE', 'fr-FR']).default('en-US'),
  }).parse(req.body);
  const saved = (await pool.query(`UPDATE shop_settings SET name = $1, address = $2, phone = $3, vat_percent = $4, receipt_footer = $5,
    over_receipt_rule = $6, over_receipt_limit_pct = $7, expired_sale_rule = $8, min_margin_pct = $9,
    drawer_required = $10, cash_short_flag = $11, credit_limit_rule = $12, credit_days = $13,
    currency_symbol = $14, currency_after = $15, number_format = $16 RETURNING *`,
    [b.name, b.address, b.phone, b.vat_percent, b.receipt_footer, b.over_receipt_rule, b.over_receipt_limit_pct, b.expired_sale_rule, b.min_margin_pct,
      b.drawer_required, b.cash_short_flag, b.credit_limit_rule, b.credit_days, b.currency_symbol, b.currency_after, b.number_format])).rows[0];
  setCurrency(saved);
  res.json(saved);
});

app.get('/api/suppliers', async (_req, res) => {
  res.json((await pool.query(`SELECT s.*, (SELECT max(r.created_at) FROM receipts r WHERE r.supplier_id = s.id) AS last_delivery
    FROM suppliers s ORDER BY s.name`)).rows);
});

app.post('/api/suppliers', async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1).max(100), phone: z.string().trim().max(30).default(''), address: z.string().trim().max(200).default('') }).parse(req.body);
  res.status(201).json((await pool.query('INSERT INTO suppliers (name, phone, address) VALUES ($1, $2, $3) RETURNING *', [b.name, b.phone, b.address])).rows[0]);
});

// ---------- dashboard ----------
// Profit = what was charged (before VAT, after discount) − cost of the goods at the time of sale.
app.get('/api/dashboard', async (_req, res) => {
  const days = (await pool.query(`
    WITH s AS (
      SELECT s.created_at::date AS day, count(*)::int AS sales, sum(s.total) AS revenue,
             sum(s.subtotal - s.discount - (SELECT sum(l.cost_price * l.base_quantity) FROM sale_lines l WHERE l.sale_id = s.id)) AS profit
      FROM sales s WHERE s.voided_at IS NULL GROUP BY 1),
    r AS ( -- returned goods take their money back off the day they came back; restocked ones give their cost back
      SELECT r.created_at::date AS day, sum(rl.amount) AS amount,
             sum(rl.amount - CASE WHEN rl.restock THEN sl.cost_price * rl.base_quantity ELSE 0 END) AS lost_profit
      FROM returns r JOIN return_lines rl ON rl.return_id = r.id JOIN sale_lines sl ON sl.id = rl.sale_line_id GROUP BY 1)
    SELECT d::date AS day, COALESCE(s.sales, 0) AS sales,
           COALESCE(s.revenue, 0) - COALESCE(r.amount, 0) AS revenue,
           COALESCE(s.profit, 0) - COALESCE(r.lost_profit, 0) AS profit,
           COALESCE(r.amount, 0) AS returns
    FROM generate_series(current_date - 6, current_date, '1 day') d
    LEFT JOIN s ON s.day = d::date LEFT JOIN r ON r.day = d::date ORDER BY d`)).rows;
  const low = (await pool.query(`${variantSelect}
    WHERE v.is_active AND p.is_active AND v.stock_quantity <= v.reorder_level ORDER BY v.stock_quantity, p.name LIMIT 50`)).rows;
  const top = (await pool.query(`
    SELECT p.name, v.sku, sum(l.base_quantity)::int AS sold, sum(l.line_total) AS revenue
    FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
    WHERE s.voided_at IS NULL AND s.created_at >= current_date - 6
    GROUP BY p.name, v.sku ORDER BY revenue DESC LIMIT 8`)).rows;
  const stock = (await pool.query(`SELECT COALESCE(sum(stock_quantity * cost_price), 0) AS value, count(*)::int AS items FROM variants WHERE is_active`)).rows[0];
  const pos = (await pool.query(`SELECT count(*)::int AS count, COALESCE(sum((SELECT sum((l.quantity - l.received_qty) * l.unit_price)
      FROM purchase_order_lines l WHERE l.po_id = o.id AND l.quantity > l.received_qty)), 0) AS value,
      count(*) FILTER (WHERE o.expected_date < current_date)::int AS late
    FROM purchase_orders o WHERE o.status IN ('sent', 'partial')`)).rows[0];
  const bal = (await pool.query(`SELECT s.id,
      COALESCE((SELECT sum(amount) FROM supplier_bills WHERE supplier_id = s.id AND voided_at IS NULL), 0)
      + COALESCE((SELECT sum(amount) FROM supplier_refunds WHERE supplier_id = s.id AND voided_at IS NULL), 0)
      - COALESCE((SELECT sum(amount) FROM supplier_payments WHERE supplier_id = s.id AND voided_at IS NULL), 0)
      - COALESCE((SELECT sum(amount) FROM supplier_returns WHERE supplier_id = s.id AND voided_at IS NULL), 0) AS b FROM suppliers s`)).rows;
  const payable = (await pool.query(`SELECT $1::numeric AS owed, $2::numeric AS advance,
      (SELECT count(*)::int FROM receipts WHERE voided_at IS NULL AND supplier_bill_id IS NULL AND supplier_id IS NOT NULL) AS unbilled`,
    [bal.reduce((t, r) => t + Math.max(0, r.b), 0), bal.reduce((t, r) => t + Math.max(0, -r.b), 0)])).rows[0];
  const expiry = (await pool.query(`SELECT
      COALESCE(sum(value) FILTER (WHERE status = 'expired'), 0) AS expired_value, count(*) FILTER (WHERE status = 'expired')::int AS expired,
      COALESCE(sum(value) FILTER (WHERE status = 'soon'), 0) AS soon_value, count(*) FILTER (WHERE status = 'soon')::int AS soon,
      count(*) FILTER (WHERE status = 'unknown')::int AS unknown
    FROM (${EXPIRY_SELECT}) x`)).rows[0];
  res.json({ days, low, top, stock, pos, payable, expiry });
});

// ---------- errors ----------
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message, ...err.extra });
  if (err instanceof StockError) return void res.status(409).json({ error: err.message });
  if (err instanceof z.ZodError) return void res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  const pgErr = err as { code?: string; detail?: string; constraint?: string };
  if (pgErr.code === '23505') return void res.status(409).json({ error: `Already exists: ${pgErr.detail ?? pgErr.constraint}` });
  if (pgErr.code === '23503') return void res.status(409).json({ error: 'It is still in use, or refers to something missing' });
  if (pgErr.code === '23514') return void res.status(400).json({ error: `Rejected by rule ${pgErr.constraint}` });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});
