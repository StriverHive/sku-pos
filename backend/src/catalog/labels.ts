// Labels (Setup → Features → Labels): price stickers, shelf labels, hang tags and carton labels.
// The price always comes from the system (never typed), every print is recorded, and Inventory → Labels to print
// lists what needs a new label: a price changed, an offer started or ended, a new item, a delivery.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { linePaisa, preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, id } from '../core/util.js';
import { currentTill } from '../core/till.js';
import { featureOn, featureRules } from '../settings/features.js';
import { eanCheck, measureText } from '../sales/scale.js';
import { shelfOffers } from '../offers/engine.js';

const KIND = z.enum(['sticker', 'shelf', 'tag', 'carton']);
type Rules = Awaited<ReturnType<typeof featureRules<'labels'>>>;

async function labelsOn(c: Db) {
  if (!(await featureOn(c, 'labels', (await currentTill(c))?.branch_id ?? null))) fail(409, 'Labels are turned off in Setup → Features');
}

/**
 * Gives a barcode to selling units that have none. EAN-13 in the in-store range (prefix 20–29 + 10 digits + check), or
 * Code128 from the SKU: a base unit scans by its SKU already, a pack gets SKU.UNIT. Returns how many were given.
 */
export async function makeBarcodes(c: Db, unitIds: number[], r?: Rules) {
  r ??= await featureRules(c, 'labels');
  const rows = (await c.query(`SELECT vu.id, vu.quantity, v.sku, u.code FROM variant_units vu JOIN variants v ON v.id = vu.variant_id JOIN units u ON u.id = vu.unit_id
    WHERE vu.id = ANY($1) AND vu.barcode IS NULL ORDER BY vu.id`, [unitIds])).rows;
  if (!rows.length) return 0;
  let made = 0;
  if (r.own_code === 'code128') {
    for (const x of rows.filter((x) => x.quantity > 1)) { await c.query('UPDATE variant_units SET barcode = $2 WHERE id = $1', [x.id, `${x.sku}.${x.code}`]); made++; }
    return made;
  }
  if (await featureOn(c, 'weighing_scale')) {
    const s = await featureRules(c, 'weighing_scale');
    if ((s.ways.sticker || s.ways.station) && r.prefix.startsWith(s.prefix))
      fail(409, `Scale stickers start with ${s.prefix}, so barcodes starting ${r.prefix} would be read as stickers. Pick another barcode start in Setup → Features → Labels, or set the scale sticker start to two digits (e.g. 20)`);
  }
  await c.query("SELECT pg_advisory_xact_lock(hashtext('label_barcodes'))");
  let next = Number((await c.query(`SELECT COALESCE(max(substr(barcode, 3, 10)::bigint), 0) AS n FROM variant_units WHERE barcode ~ ('^' || $1 || '[0-9]{11}$')`, [r.prefix])).rows[0].n) + 1;
  for (const x of rows) {
    for (;;) {
      const d12 = r.prefix + String(next++).padStart(10, '0');
      if (d12.length > 12) fail(409, `Every barcode starting ${r.prefix} is used. Pick another start in Setup → Features → Labels`);
      const code = d12 + eanCheck(d12);
      // A code typed by hand on another item (or a SKU) is skipped.
      if ((await c.query('SELECT 1 FROM variant_units WHERE barcode = $1 UNION ALL SELECT 1 FROM variants WHERE upper(sku) = $1', [code])).rowCount) continue;
      await c.query('UPDATE variant_units SET barcode = $2 WHERE id = $1', [x.id, code]); made++;
      break;
    }
  }
  return made;
}

/** New products: barcodes as soon as they are saved, when Labels is on and set so. */
export async function barcodesOnSave(c: Db, unitIds: number[]) {
  if (!(await featureOn(c, 'labels'))) return;
  const r = await featureRules(c, 'labels');
  // A barcode-start clash with scale stickers never stops a product being saved: it gets barcodes on printing, or the message then.
  if (r.auto_barcode === 'save') await makeBarcodes(c, unitIds, r).catch((e) => { if ((e as { status?: number }).status !== 409) throw e; });
}

// Everything a label shows, worked out on the server. Prices in Tk (offer price while an offer runs today).
async function labelData(c: Db, items: { variant_unit_id: number; batch_id?: number | null }[], r: Rules) {
  const rows = new Map((await c.query(`
    SELECT vu.id, vu.variant_id, vu.quantity, vu.selling_price, vu.barcode, vu.mrp, u.name AS unit, v.sku, v.net_qty, p.name, p.label_name,
      nu.measure AS net_measure, nu.size::float AS net_size, mu.code AS mcode, mu.measure AS mmeasure, mu.size::float AS msize,
      COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id
        JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options
    FROM variant_units vu JOIN variants v ON v.id = vu.variant_id JOIN products p ON p.id = v.product_id JOIN units u ON u.id = vu.unit_id
    LEFT JOIN units mu ON mu.id = p.measure_unit_id LEFT JOIN units nu ON nu.id = v.net_unit_id WHERE vu.id = ANY($1)`,
  [items.map((i) => i.variant_unit_id)])).rows.map((x) => [Number(x.id), x]));
  const lines = items.map((i) => {
    const x = rows.get(i.variant_unit_id) ?? fail(404, `Item ${i.variant_unit_id} not found`);
    const per = x.quantity === 1 && x.mcode ? x.msize : 1;
    return { x, cart: { variant_id: Number(x.variant_id), line: linePaisa({ selling_price: x.selling_price, per }, per), base: per * x.quantity, per } };
  });
  const offers = r.price === 'offer' ? await shelfOffers(c, lines.map((l) => l.cart)) : lines.map(() => ({ discount: 0, until: null }));
  const batches = new Map((await c.query('SELECT id, variant_id, batch_no, expiry_date FROM batches WHERE id = ANY($1)',
    [items.map((i) => i.batch_id).filter(Boolean)])).rows.map((b) => [Number(b.id), b]));
  return lines.map(({ x, cart }, k) => {
    const normal = Number(x.selling_price), o = offers[k];
    const price = (cart.line - o.discount) / 100;
    // Price per kg / litre / metre (or per 100 g / 100 ml): from the weight sold, or the net content of a counted item.
    let content = 0, measure = '';
    if (x.mcode && x.quantity > 1) { content = x.quantity; measure = x.mmeasure; }
    else if (!x.mcode && x.net_qty && x.net_measure && x.net_measure !== 'count') { content = Number(x.net_qty) * x.net_size * x.quantity; measure = x.net_measure; }
    const ref = r.unit_price === 'per_100' && measure !== 'length' ? 100 : 1000;
    const per_text = { weight: ref === 100 ? '100 g' : 'kg', volume: ref === 100 ? '100 ml' : 'L', length: 'm' }[measure] ?? '';
    const b = items[k].batch_id ? batches.get(Number(items[k].batch_id)) : null;
    if (items[k].batch_id && (!b || Number(b.variant_id) !== Number(x.variant_id))) fail(400, `That batch is not ${x.name}'s`);
    return {
      variant_unit_id: Number(x.id), name: x.name, second: x.label_name, options: x.options, sku: x.sku,
      pack: x.mcode ? (x.quantity === 1 ? `per ${x.mcode.toLowerCase()}` : measureText(x.quantity, { code: x.mcode, size: x.msize })) : x.quantity > 1 ? `${x.unit} of ${x.quantity}` : '',
      price, normal_price: normal, offer: o.discount > 0, until: o.discount > 0 ? o.until : null,
      mrp: r.mrp && x.mrp !== null ? Number(x.mrp) : null,
      unit_price: r.unit_price !== 'off' && content ? Math.round(price / content * ref * 100) / 100 : null, per_text,
      barcode: (x.barcode ?? (x.quantity === 1 ? x.sku : '')) as string,
      batch_id: b ? Number(b.id) : null, batch: b?.batch_no ?? '', expiry: b?.expiry_date ?? null,
    };
  });
}

const printBody = z.object({
  kind: KIND,
  items: z.array(z.object({ variant_unit_id: id, copies: z.coerce.number().int().min(0).max(1000).default(1), batch_id: id.nullish() })).min(1).max(500),
  dry: z.boolean().default(false),       // preview only: nothing given, nothing recorded
  skip: z.boolean().default(false),      // "done without printing": recorded with 0 copies
  reason: z.enum(['asked', 'price', 'offer', 'new', 'received']).default('asked'),
});

export function registerLabels(app: Express) {
  app.post('/api/labels/print', async (req, res) => {
    const b = printBody.parse(req.body);
    if (b.items.reduce((t, i) => t + i.copies, 0) > 5000) fail(400, 'Print at most 5,000 labels at a time');
    const out = await tx(async (c) => {
      await labelsOn(c);
      const r = await featureRules(c, 'labels');
      if (!b.dry) await makeBarcodes(c, b.items.map((i) => i.variant_unit_id), r);
      const data = await labelData(c, b.items, r);
      if (!b.dry) for (const [k, d] of data.entries()) {
        if (!d.barcode) fail(409, `${d.name} has no barcode`);
        await c.query(`INSERT INTO label_prints (variant_unit_id, kind, copies, price, normal_price, barcode, batch_id, reason, printed_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [d.variant_unit_id, b.kind, b.skip ? 0 : b.items[k].copies, d.price, d.normal_price, d.barcode, d.batch_id, b.reason, preparedBy(req)]);
      }
      return data.map((d, k) => ({ ...d, copies: b.skip ? 0 : b.items[k].copies }));
    });
    res.json({ labels: out });
  });

  // Give barcodes to items without one: some variants, or every active item.
  app.post('/api/labels/barcodes', async (req, res) => {
    const b = z.object({ variant_ids: z.array(id).max(5000).optional() }).parse(req.body);
    const made = await tx(async (c) => {
      await labelsOn(c);
      const ids = (await c.query(`SELECT vu.id FROM variant_units vu JOIN variants v ON v.id = vu.variant_id JOIN products p ON p.id = v.product_id
        WHERE vu.barcode IS NULL AND v.is_active AND p.is_active AND ($1::bigint[] IS NULL OR v.id = ANY($1))`, [b.variant_ids ?? null])).rows.map((x) => Number(x.id));
      return makeBarcodes(c, ids);
    });
    res.json({ made });
  });

  // A delivery's labels: one sticker per piece received (items sold by weight are left out: they are weighed).
  app.get('/api/labels/receipt/:id', async (req, res) => {
    res.json((await pool.query(`SELECT b.id AS variant_unit_id, sum(rl.base_quantity)::int AS copies,
        (SELECT max(m.batch_id) FROM stock_movements m WHERE m.doc_type = 'receipt' AND m.doc_id = rl.receipt_id AND m.variant_id = rl.variant_id) AS batch_id
      FROM receipt_lines rl JOIN variants v ON v.id = rl.variant_id JOIN products p ON p.id = v.product_id
      JOIN variant_units b ON b.variant_id = v.id AND b.quantity = 1
      WHERE rl.receipt_id = $1 AND rl.base_quantity > 0 AND p.measure_unit_id IS NULL GROUP BY b.id, rl.receipt_id, rl.variant_id ORDER BY b.id`, [id.parse(req.params.id)])).rows);
  });

  // Labels to print: printed at a price that is no longer right (price change or offer), new items, deliveries.
  app.get('/api/labels/queue', async (_req, res) => {
    const r = await featureRules(pool, 'labels');
    const rows = (await pool.query(`
      WITH last AS (SELECT DISTINCT ON (variant_unit_id) variant_unit_id, price, kind, printed_at FROM label_prints ORDER BY variant_unit_id, printed_at DESC, id DESC)
      SELECT vu.id, vu.created_at, l.price AS printed_price, l.kind AS printed_kind, l.printed_at, p.measure_unit_id IS NOT NULL AS weighed,
        EXISTS (SELECT 1 FROM price_changes x WHERE x.variant_unit_id = vu.id AND x.status = 'done' AND x.started_at > l.printed_at) AS changed,
        CASE WHEN vu.quantity = 1 AND p.measure_unit_id IS NULL THEN (SELECT COALESCE(sum(rl.base_quantity), 0)::int FROM receipt_lines rl JOIN receipts rc ON rc.id = rl.receipt_id
          WHERE rl.variant_id = v.id AND rc.voided_at IS NULL AND rc.created_at > COALESCE(l.printed_at, s.labels_since)) ELSE 0 END AS received,
        (SELECT max(rc.created_at) FROM receipt_lines rl JOIN receipts rc ON rc.id = rl.receipt_id WHERE rl.variant_id = v.id AND rc.voided_at IS NULL) AS received_at
      FROM variant_units vu JOIN variants v ON v.id = vu.variant_id JOIN products p ON p.id = v.product_id CROSS JOIN shop_settings s
      LEFT JOIN last l ON l.variant_unit_id = vu.id
      WHERE v.is_active AND p.is_active`)).rows;
    // ponytail: every printed item is re-priced on each open (one offers query); fine to tens of thousands of items, cache if it gets slow.
    const printed = rows.filter((x) => x.printed_at);
    const now = printed.length ? await labelData(pool, printed.map((x) => ({ variant_unit_id: Number(x.id) })), r) : [];
    const price = new Map(now.map((d) => [d.variant_unit_id, d]));
    const want: { id: number; reason: string; kind: string; copies: number; old: number | null; when: string }[] = [];
    for (const x of rows) {
      const d = price.get(Number(x.id));
      if (d && cents(d.price) !== cents(Number(x.printed_price))) {
        const reason = x.changed ? 'price' : 'offer';
        if (r.queue[reason]) { want.push({ id: Number(x.id), reason, kind: x.printed_kind, copies: 1, old: Number(x.printed_price), when: x.printed_at }); continue; }
      }
      if (!x.printed_at && x.created_at && r.queue.new) { want.push({ id: Number(x.id), reason: 'new', kind: x.weighed ? 'shelf' : 'sticker', copies: 1, old: null, when: x.created_at }); continue; }
      if (x.received > 0 && r.queue.received) want.push({ id: Number(x.id), reason: 'received', kind: 'sticker', copies: x.received, old: null, when: x.received_at });
    }
    const data = want.length ? await labelData(pool, want.map((w) => ({ variant_unit_id: w.id })), r) : [];
    res.json(want.map((w, k) => ({ ...w, label: data[k] })).sort((a, b) => String(b.when).localeCompare(String(a.when))));
  });

  // The print record: who printed what, how many, at what price.
  app.get('/api/labels/prints', async (req, res) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    res.json((await pool.query(`SELECT l.*, p.name, v.sku, u.name AS unit, vu.quantity AS pack,
        COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id
          JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options
      FROM label_prints l JOIN variant_units vu ON vu.id = l.variant_unit_id JOIN variants v ON v.id = vu.variant_id JOIN products p ON p.id = v.product_id JOIN units u ON u.id = vu.unit_id
      WHERE l.printed_at::date BETWEEN $1 AND $2 ORDER BY l.id DESC LIMIT 1000`, [q.from, q.to])).rows);
  });
}
