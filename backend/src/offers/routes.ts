// Offers engine routes: offers and promo codes, customer groups and personal discounts, the till's price preview,
// and the offers report.
import crypto from 'node:crypto';
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { linePaisa, loadUnits, preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, fmtMoney, id } from '../core/util.js';
import { priceCart } from './engine.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');
const time = z.string().regex(/^\d{2}:\d{2}$/).nullable().default(null);
const r2 = (n: number) => Math.round(n * 100) / 100;

const offerBody = z.object({
  name: z.string().trim().min(2, 'Give the offer a name').max(80),
  kind: z.enum(['pct', 'amount', 'price', 'bxgy', 'bill']),
  value: z.coerce.number().min(0),
  bill_pct: z.boolean().default(false),
  buy_qty: z.coerce.number().int().min(0).default(0), get_qty: z.coerce.number().int().min(0).default(0),
  min_bill: z.coerce.number().min(0).default(0), max_off: z.coerce.number().min(0).default(0),
  all_items: z.boolean().default(true),
  targets: z.array(z.object({ kind: z.enum(['product', 'variant', 'category', 'department']), ref_id: id })).default([]),
  audience: z.enum(['everyone', 'members', 'groups', 'customers']).default('everyone'),
  audience_ids: z.array(id).default([]),
  starts_on: date, ends_on: date,
  days: z.array(z.number().int().min(0).max(6)).nullable().default(null),
  time_from: time, time_to: time,
  per_bill: z.coerce.number().int().min(0).default(0), stock_limit: z.coerce.number().int().min(0).default(0),
  code_mode: z.enum(['none', 'shared', 'personal']).default('none'),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,30}$/, 'A code is 3–30 letters, numbers or dashes').nullable().default(null),
  uses_limit: z.coerce.number().int().min(0).default(0), per_customer: z.coerce.number().int().min(0).default(0),
  combine: z.boolean().default(false),
}).superRefine((o, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (o.ends_on < o.starts_on) bad('The end date is before the start date');
  if (o.time_from && o.time_to && o.time_to <= o.time_from) bad('The end time must be later than the start time (for example 5:10 PM to 9:10 PM)');
  if (o.kind === 'pct' && (o.value <= 0 || o.value > 100)) bad('Enter a % between 1 and 100');
  if (['amount', 'price'].includes(o.kind) && o.value <= 0) bad('Enter the amount');
  if (o.kind === 'bxgy' && (o.buy_qty < 1 || o.get_qty < 1 || o.value <= 0 || o.value > 100)) bad('Buy X get Y needs X, Y and the % off the Y pieces (100 = free)');
  if (o.kind === 'bill' && (o.value <= 0 || (o.bill_pct && o.value > 100))) bad('Enter the bill discount');
  if (!o.all_items && !o.targets.length) bad('Choose the items, or apply it to all items');
  if (['groups', 'customers'].includes(o.audience) && !o.audience_ids.length) bad(o.audience === 'groups' ? 'Choose the customer groups' : 'Choose the customers');
  if (o.code_mode === 'shared' && !o.code) bad('Enter the promo code');
  if (o.code_mode !== 'none' && !['bill', 'pct', 'amount'].includes(o.kind)) bad('A promo code can give % off, an amount off, or money off the bill');
  if (o.code_mode === 'personal' && o.audience !== 'everyone') bad('Personal codes already name their customer; keep "Who" as everyone');
});
type OfferIn = z.infer<typeof offerBody>;

export const describe = (o: { kind: string; value: number | string; bill_pct: boolean; buy_qty: number; get_qty: number; min_bill: number | string; max_off: number | string }) => {
  const v = Number(o.value), tk = fmtMoney;
  const min = Number(o.min_bill) ? ` on bills of ${tk(Number(o.min_bill))} or more` : '';
  switch (o.kind) {
    case 'pct': return `${v}% off`;
    case 'amount': return `${tk(v)} off each`;
    case 'price': return `special price ${tk(v)} each`;
    case 'bxgy': return `buy ${o.buy_qty} get ${o.get_qty} ${v >= 100 ? 'free' : `at ${v}% off`}`;
    default: return (o.bill_pct ? `${v}% off the bill${Number(o.max_off) ? ` (up to ${tk(Number(o.max_off))})` : ''}` : `${tk(v)} off the bill`) + min;
  }
};

const status = (o: { stopped_at: unknown; starts_on: string; ends_on: string; on_now: boolean }, today: string) =>
  o.stopped_at ? 'stopped' : today < o.starts_on ? 'scheduled' : today > o.ends_on ? 'ended' : o.on_now ? 'running' : 'waiting';

async function saveOffer(c: Db, b: OfferIn, by: string, oid?: number) {
  if (b.code) {
    const clash = (await c.query('SELECT name FROM offers WHERE code = $1 AND id <> $2', [b.code, oid ?? 0])).rows[0];
    if (clash) fail(409, `The code ${b.code} is already used by "${clash.name}"`);
  }
  const cols = [b.name, b.kind, b.value, b.bill_pct, b.buy_qty, b.get_qty, b.min_bill, b.max_off, b.all_items, b.audience, b.starts_on, b.ends_on, b.days,
    b.time_from, b.time_to, b.per_bill, b.stock_limit, b.code_mode, b.code_mode === 'shared' ? b.code : null, b.uses_limit, b.per_customer, b.combine];
  const set = 'name, kind, value, bill_pct, buy_qty, get_qty, min_bill, max_off, all_items, audience, starts_on, ends_on, days, time_from, time_to, per_bill, stock_limit, code_mode, code, uses_limit, per_customer, combine';
  const ph = cols.map((_, i) => `$${i + 1}`).join(', ');
  const row = oid
    ? (await c.query(`UPDATE offers SET (${set}) = (${ph}) WHERE id = $${cols.length + 1} RETURNING id`, [...cols, oid])).rows[0] ?? fail(404, 'Offer not found')
    : (await c.query(`INSERT INTO offers (${set}, prepared_by) VALUES (${ph}, $${cols.length + 1}) RETURNING id`, [...cols, by])).rows[0];
  await c.query('DELETE FROM offer_targets WHERE offer_id = $1', [row.id]);
  await c.query('DELETE FROM offer_audience WHERE offer_id = $1', [row.id]);
  if (!b.all_items) for (const t of b.targets) await c.query('INSERT INTO offer_targets (offer_id, kind, ref_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [row.id, t.kind, t.ref_id]);
  if (['groups', 'customers'].includes(b.audience)) for (const a of b.audience_ids)
    await c.query('INSERT INTO offer_audience (offer_id, kind, ref_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [row.id, b.audience === 'groups' ? 'group' : 'customer', a]);
  return Number(row.id);
}

// Items an offer covers with their price, cost and offer price per piece, flagging any sold below cost or below the minimum profit.
async function marginPreview(c: Db, b: OfferIn) {
  if (b.kind === 'bill') return { items: [], below_cost: 0, below_margin: 0 };
  const t = (k: string) => b.targets.filter((x) => x.kind === k).map((x) => x.ref_id);
  const rows = (await c.query(`
    SELECT v.id, v.sku, p.name, v.cost_price, u.selling_price,
      COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id
        JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options
    FROM variants v JOIN products p ON p.id = v.product_id JOIN variant_units u ON u.variant_id = v.id AND u.quantity = 1
    WHERE p.is_active AND ($1 OR v.id = ANY($2) OR p.id = ANY($3) OR dept_of_variant(v.id) = ANY($5)
      OR EXISTS (WITH RECURSIVE up AS (SELECT p.category_id AS cat UNION SELECT c.parent_id FROM up JOIN categories c ON c.id = up.cat WHERE c.parent_id IS NOT NULL)
        SELECT 1 FROM up WHERE cat = ANY($4)))
    ORDER BY p.name, v.sku LIMIT 300`, [b.all_items, t('variant'), t('product'), t('category'), t('department')])).rows;
  const minPct = Number((await c.query('SELECT min_margin_pct FROM shop_settings')).rows[0].min_margin_pct);
  const items = rows.map((r) => {
    const price = Number(r.selling_price), cost = Number(r.cost_price);
    const now = b.kind === 'pct' ? price * (1 - b.value / 100) : b.kind === 'amount' ? price - b.value : b.kind === 'price' ? b.value
      : (price * b.buy_qty + price * b.get_qty * (1 - b.value / 100)) / (b.buy_qty + b.get_qty); // bxgy: average per piece
    const offer = r2(Math.max(0, now));
    const margin = offer > 0 ? r2((offer - cost) / offer * 100) : -100;
    return { id: Number(r.id), sku: r.sku, name: r.name, options: r.options, price, cost: r2(cost), offer, margin, below_cost: offer < cost, below_margin: offer >= cost && margin < minPct };
  });
  return { items, below_cost: items.filter((i) => i.below_cost).length, below_margin: items.filter((i) => i.below_margin).length, min_margin_pct: minPct };
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomPart = () => Array.from(crypto.randomBytes(4), (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');

export function registerOffers(app: Express) {
  // ---------- the till ----------
  app.post('/api/offers/price', async (req, res) => {
    const b = z.object({ lines: z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive() })),
      customer_id: id.nullish(), promo_code: z.string().trim().max(30).optional() }).parse(req.body);
    if (!b.lines.length) return res.json({ lines: [], applied: [], total: 0, hints: [], code: null });
    const units = await loadUnits(pool, b.lines.map((l) => l.variant_unit_id));
    const cart = b.lines.map((l) => { const u = units.get(l.variant_unit_id) ?? fail(400, 'Unknown item'); return { variant_id: u.variant_id, line: linePaisa(u, l.quantity), base: l.quantity * u.quantity, per: u.per }; });
    const p = await priceCart(pool, cart, { customerId: b.customer_id ?? null, code: b.promo_code });
    let customer = null;
    if (!b.customer_id && p.code?.customer_id) customer = (await pool.query('SELECT id, name, phone FROM customers WHERE id = $1', [p.code.customer_id])).rows[0];
    res.json({ lines: p.lines.map((l) => ({ discount: l.discount / 100, label: l.label })), applied: p.applied.map((a) => ({ ...a, amount: a.amount / 100 })),
      total: p.total / 100, hints: p.hints, code: p.code, customer });
  });

  // ---------- offers ----------
  app.get('/api/offers', async (_req, res) => {
    const today = (await pool.query('SELECT current_date::text AS d')).rows[0].d;
    const rows = (await pool.query(`
      SELECT o.*, o.starts_on::text AS starts_on, o.ends_on::text AS ends_on,
        COALESCE(u.bills, 0)::int AS bills, COALESCE(u.amount, 0) AS given, COALESCE(u.pieces, 0)::int AS pieces,
        (SELECT count(*) FROM offer_codes k WHERE k.offer_id = o.id)::int AS codes,
        ((o.days IS NULL OR extract(dow FROM now())::int = ANY (o.days))
          AND (o.time_from IS NULL OR localtime >= o.time_from) AND (o.time_to IS NULL OR localtime <= o.time_to)) AS on_now
      FROM offers o LEFT JOIN LATERAL (SELECT count(DISTINCT so.sale_id) AS bills, sum(so.amount) AS amount, sum(so.pieces) AS pieces
        FROM sale_offers so JOIN sales s ON s.id = so.sale_id WHERE so.offer_id = o.id AND s.voided_at IS NULL) u ON true
      ORDER BY o.stopped_at IS NOT NULL, o.ends_on < current_date, o.starts_on DESC, o.id DESC`)).rows;
    res.json(rows.map((o) => ({ ...o, value: Number(o.value), given: Number(o.given), status: status(o, today), describe: describe(o) })));
  });

  app.get('/api/offers/:id', async (req, res) => {
    const oid = id.parse(req.params.id);
    const o = (await pool.query(`SELECT *, starts_on::text AS starts_on, ends_on::text AS ends_on, to_char(time_from, 'HH24:MI') AS time_from, to_char(time_to, 'HH24:MI') AS time_to
      FROM offers WHERE id = $1`, [oid])).rows[0] ?? fail(404, 'Offer not found');
    const targets = (await pool.query(`SELECT t.kind, t.ref_id, CASE t.kind
        WHEN 'product' THEN (SELECT name FROM products WHERE id = t.ref_id)
        WHEN 'variant' THEN (SELECT p.name || ' · ' || v.sku FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = t.ref_id)
        WHEN 'category' THEN (SELECT name FROM categories WHERE id = t.ref_id)
        ELSE (SELECT name FROM departments WHERE id = t.ref_id) END AS name FROM offer_targets t WHERE t.offer_id = $1`, [oid])).rows;
    const audience = (await pool.query(`SELECT a.ref_id, CASE a.kind WHEN 'group' THEN (SELECT name FROM customer_groups WHERE id = a.ref_id)
        ELSE (SELECT name || ' · ' || phone FROM customers WHERE id = a.ref_id) END AS name FROM offer_audience a WHERE a.offer_id = $1`, [oid])).rows;
    res.json({ ...o, value: Number(o.value), min_bill: Number(o.min_bill), max_off: Number(o.max_off),
      targets: targets.map((t) => ({ kind: t.kind, ref_id: Number(t.ref_id), name: t.name })), audience_ids: audience.map((a) => Number(a.ref_id)), audience_names: audience });
  });

  app.post('/api/offers/preview', async (req, res) => { res.json(await marginPreview(pool, offerBody.parse(req.body))); });

  app.post('/api/offers', async (req, res) => {
    const b = offerBody.parse(req.body);
    res.status(201).json({ id: await tx((c) => saveOffer(c, b, preparedBy(req))) });
  });

  app.post('/api/offers/:id', async (req, res) => {
    const oid = id.parse(req.params.id);
    const b = offerBody.parse(req.body);
    // An offer already given on bills keeps its terms: those bills must still explain their prices. Copy it instead.
    const used = Number((await pool.query('SELECT count(*) AS n FROM sale_offers WHERE offer_id = $1', [oid])).rows[0].n);
    const was = (await pool.query('SELECT kind, value, bill_pct, buy_qty, get_qty FROM offers WHERE id = $1', [oid])).rows[0] ?? fail(404, 'Offer not found');
    if (used && (was.kind !== b.kind || Number(was.value) !== b.value || was.bill_pct !== b.bill_pct || was.buy_qty !== b.buy_qty || was.get_qty !== b.get_qty))
      fail(409, 'This offer is already on bills, so its discount can\'t change. Stop it and make a copy with the new discount');
    await tx((c) => saveOffer(c, b, preparedBy(req), oid));
    res.json({ id: oid });
  });

  app.post('/api/offers/:id/stop', async (req, res) => {
    const r = await pool.query('UPDATE offers SET stopped_at = now() WHERE id = $1 AND stopped_at IS NULL', [id.parse(req.params.id)]);
    if (!r.rowCount) fail(409, 'Offer not found or already stopped');
    res.status(204).end();
  });

  // Personal codes: one per customer, one use, ready-written messages to send on WhatsApp.
  app.post('/api/offers/:id/codes', async (req, res) => {
    const oid = id.parse(req.params.id);
    const b = z.object({ customer_ids: z.array(id).min(1, 'Choose the customers').max(500), days: z.coerce.number().int().min(1).max(365).default(30),
      lang: z.enum(['en', 'bn']).optional() }).parse(req.body);
    const o = (await pool.query('SELECT * FROM offers WHERE id = $1', [oid])).rows[0] ?? fail(404, 'Offer not found');
    if (o.code_mode !== 'personal') fail(400, 'This offer does not use personal codes');
    if (o.stopped_at) fail(409, 'This offer was stopped');
    const shop = (await pool.query('SELECT name, remind_lang FROM shop_settings')).rows[0];
    const lang = b.lang ?? shop.remind_lang;
    const prefix = (o.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 4) || 'OFR').toUpperCase();
    const out = await tx(async (c) => {
      const list = [];
      for (const cid of b.customer_ids) {
        const cu = (await c.query('SELECT id, name, phone FROM customers WHERE id = $1', [cid])).rows[0] ?? fail(404, 'Customer not found');
        let code = '';
        for (let i = 0; i < 5 && !code; i++) {
          const k = `${prefix}-${randomPart()}`;
          const r = await c.query(`INSERT INTO offer_codes (code, offer_id, customer_id, expires_on) VALUES ($1, $2, $3, LEAST(current_date + $4::int, $5::date))
            ON CONFLICT DO NOTHING RETURNING expires_on::text`, [k, oid, cid, b.days, o.ends_on]);
          if (r.rowCount) code = k;
        }
        const until = (await c.query('SELECT expires_on::text AS d FROM offer_codes WHERE code = $1', [code])).rows[0].d;
        const d = new Date(until + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        const message = lang === 'bn'
          ? `প্রিয় ${cu.name}, ${shop.name}-এ শুধু আপনার জন্য বিশেষ অফার: ${describe(o)}। ${d}-এর মধ্যে কোড ${code} ব্যবহার করুন।`
          : `Dear ${cu.name}, a special offer just for you at ${shop.name}: ${describe(o)}. Use code ${code} before ${d}.`;
        list.push({ customer_id: Number(cu.id), name: cu.name, phone: cu.phone, code, expires_on: until, message });
      }
      return list;
    });
    res.status(201).json(out);
  });

  app.get('/api/offers/:id/codes', async (req, res) => {
    res.json((await pool.query(`SELECT k.code, k.expires_on::text AS expires_on, cu.name, cu.phone,
        (SELECT s.invoice_no FROM sale_offers so JOIN sales s ON s.id = so.sale_id WHERE so.code = k.code AND s.voided_at IS NULL LIMIT 1) AS used_on
      FROM offer_codes k JOIN customers cu ON cu.id = k.customer_id WHERE k.offer_id = $1 ORDER BY k.created_at DESC LIMIT 500`, [id.parse(req.params.id)])).rows);
  });

  // ---------- customer groups and personal discounts ----------
  app.get('/api/customer-groups', async (_req, res) => {
    res.json((await pool.query(`SELECT g.*, (SELECT count(*) FROM customer_group_members m WHERE m.group_id = g.id)::int AS members FROM customer_groups g ORDER BY g.name`)).rows);
  });
  app.post('/api/customer-groups', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(2, 'Name the group').max(40) }).parse(req.body);
    const r = (await pool.query('INSERT INTO customer_groups (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING *', [b.name])).rows[0] ?? fail(409, 'That group already exists');
    res.status(201).json(r);
  });
  app.post('/api/customer-groups/:id/delete', async (req, res) => {
    const gid = id.parse(req.params.id);
    if ((await pool.query(`SELECT 1 FROM offer_audience WHERE kind = 'group' AND ref_id = $1`, [gid])).rowCount) fail(409, 'An offer is for this group; change the offer first');
    await pool.query('DELETE FROM customer_groups WHERE id = $1', [gid]);
    res.status(204).end();
  });

  app.get('/api/customers/:id/special', async (req, res) => {
    const cid = id.parse(req.params.id);
    const c = (await pool.query('SELECT personal_pct, personal_depts, personal_cap FROM customers WHERE id = $1', [cid])).rows[0] ?? fail(404, 'Customer not found');
    const groups = (await pool.query('SELECT g.id, g.name FROM customer_group_members m JOIN customer_groups g ON g.id = m.group_id WHERE m.customer_id = $1 ORDER BY g.name', [cid])).rows;
    const used = Number((await pool.query(`SELECT COALESCE(sum(so.amount), 0) AS a FROM sale_offers so JOIN sales s ON s.id = so.sale_id
      WHERE so.offer_id IS NULL AND s.customer_id = $1 AND s.voided_at IS NULL AND s.created_at >= date_trunc('month', now())`, [cid])).rows[0].a);
    res.json({ personal_pct: Number(c.personal_pct), personal_depts: c.personal_depts?.map(Number) ?? null, personal_cap: Number(c.personal_cap),
      used_this_month: used, groups: groups.map((g) => ({ id: Number(g.id), name: g.name })) });
  });
  app.post('/api/customers/:id/special', async (req, res) => {
    const cid = id.parse(req.params.id);
    const b = z.object({ group_ids: z.array(id).default([]), personal_pct: z.coerce.number().min(0).max(100).default(0),
      personal_depts: z.array(id).nullable().default(null), personal_cap: z.coerce.number().min(0).default(0) }).parse(req.body);
    await tx(async (c) => {
      const r = await c.query('UPDATE customers SET personal_pct = $2, personal_depts = $3, personal_cap = $4 WHERE id = $1',
        [cid, b.personal_pct, b.personal_depts?.length ? b.personal_depts : null, b.personal_cap]);
      if (!r.rowCount) fail(404, 'Customer not found');
      await c.query('DELETE FROM customer_group_members WHERE customer_id = $1', [cid]);
      for (const g of b.group_ids) await c.query('INSERT INTO customer_group_members (customer_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [cid, g]);
    });
    res.status(204).end();
  });

  app.get('/api/offers-settings', async (_req, res) => {
    res.json((await pool.query('SELECT manual_with_offers FROM shop_settings')).rows[0]);
  });
  app.post('/api/offers-settings', async (req, res) => {
    const b = z.object({ manual_with_offers: z.boolean() }).parse(req.body);
    await pool.query('UPDATE shop_settings SET manual_with_offers = $1', [b.manual_with_offers]);
    res.status(204).end();
  });

  // ---------- Reports → Offers ----------
  app.get('/api/reports/offers', async (req, res) => {
    const q = z.object({ from: date, to: date }).parse(req.query);
    // Per offer: bills, pieces, what those bills sold, the discount, and profit after it (lines with the offer, without VAT).
    const offers = (await pool.query(`
      SELECT so.offer_id, max(so.label) AS label, max(o.kind) AS kind, count(DISTINCT so.sale_id)::int AS bills, sum(so.pieces)::int AS pieces, sum(so.amount) AS discount,
        count(DISTINCT so.code)::int AS codes_used, count(DISTINCT s.customer_id)::int AS customers
      FROM sale_offers so JOIN sales s ON s.id = so.sale_id LEFT JOIN offers o ON o.id = so.offer_id
      WHERE s.voided_at IS NULL AND branch_day(s.created_at, s.branch_id) BETWEEN $1 AND $2 GROUP BY so.offer_id ORDER BY sum(so.amount) DESC`, [q.from, q.to])).rows;
    const lines = (await pool.query(`
      SELECT so.offer_id, sum(l.line_total) AS gross, sum(l.line_total - l.discount) AS net, sum(l.base_quantity * l.cost_price) AS cost
      FROM (SELECT DISTINCT sale_id, offer_id, label FROM sale_offers) so JOIN sales s ON s.id = so.sale_id
      JOIN sale_lines l ON l.sale_id = s.id AND (l.offer_label = so.label OR (SELECT kind FROM offers WHERE id = so.offer_id) = 'bill')
      WHERE s.voided_at IS NULL AND branch_day(s.created_at, s.branch_id) BETWEEN $1 AND $2 GROUP BY so.offer_id`, [q.from, q.to])).rows;
    const by = new Map(lines.map((l) => [l.offer_id === null ? 'p' : String(l.offer_id), l]));
    const customers = (await pool.query(`
      SELECT cu.id, cu.name, cu.phone, sum(so.amount) AS discount, count(DISTINCT so.sale_id)::int AS bills
      FROM sale_offers so JOIN sales s ON s.id = so.sale_id JOIN customers cu ON cu.id = s.customer_id
      WHERE s.voided_at IS NULL AND branch_day(s.created_at, s.branch_id) BETWEEN $1 AND $2 GROUP BY cu.id ORDER BY sum(so.amount) DESC LIMIT 50`, [q.from, q.to])).rows;
    const total = Number((await pool.query(`SELECT COALESCE(sum(offer_discount), 0) AS d FROM sales WHERE voided_at IS NULL AND branch_day(created_at, branch_id) BETWEEN $1 AND $2`, [q.from, q.to])).rows[0].d);
    res.json({
      total_discount: total,
      offers: offers.map((o) => { const l = by.get(o.offer_id === null ? 'p' : String(o.offer_id));
        return { offer_id: o.offer_id === null ? null : Number(o.offer_id), label: o.offer_id === null ? 'Personal discounts' : o.label, kind: o.kind ?? 'personal',
          bills: o.bills, pieces: o.pieces, customers: o.customers, codes_used: o.codes_used, discount: r2(Number(o.discount)),
          sales: r2(Number(l?.net ?? 0)), profit: r2(Number(l?.net ?? 0) - Number(l?.cost ?? 0)) }; }),
      customers: customers.map((c) => ({ id: Number(c.id), name: c.name, phone: c.phone, discount: r2(Number(c.discount)), bills: c.bills })),
    });
  });
}
