// Scan as you shop (Setup → Features): the customer scans items on a shop scanner or their own phone; a till opens
// the basket, may spot check it, and charges it as a normal sale. Tables: database/migrations/018_scan_shop.sql.
// Shopper calls (/api/shop/*) work only with the basket's secret token and never show stock, costs or other baskets.
// Prices are always worked out on the server; the phone only shows them. The till prices the bill again when it pays.
import { randomBytes, randomInt } from 'node:crypto';
import type { Express, Request } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { fail, fmtMoney, id } from '../core/util.js';
import { mustTill } from '../core/till.js';
import { deviceOf } from '../core/devices.js';
import { featureOn, featureRules } from '../settings/features.js';
import { lookupCode, variantSelect } from '../catalog/routes.js';
import { linePaisa, loadUnits, preparedBy, type Db } from '../inventory/stock.js';
import { checkScaleLines } from '../sales/scale.js';
import { priceCart } from '../offers/engine.js';
import { tillGuard } from '../sales/guard.js';

export type ScanRules = Awaited<ReturnType<typeof featureRules<'scan_shop'>>>;
type BLine = { variant_unit_id: number; quantity: number; label?: string };
type Basket = { id: number; token: string; basket_no: string; branch_id: number; device_id: number | null; customer_id: number | null; phone: string; lang: string;
  lines: BLine[]; removals: number; status: string; check_kind: 'none' | 'spot' | 'full' | null; check_done: boolean; check_picks: number[]; check_why: string;
  till_id: number | null; sale_id: number | null; started_at: string };

const LIVE = ['open', 'finished', 'at_till'];
const rulesAt = async (c: Db, branchId: number) => (await featureOn(c, 'scan_shop', branchId)) ? featureRules(c, 'scan_shop') : null;
const digits = (s: string) => s.replace(/\D/g, '');

/** Baskets left alone go to Abandoned; history past the privacy limit loses its phone number and its steps. */
async function tidy(c: Db) {
  const r = await featureRules(c, 'scan_shop');
  const gone = await c.query(`UPDATE baskets SET status = 'abandoned', closed_at = now() WHERE status IN ('open', 'finished')
    AND last_seen_at < now() - make_interval(hours => $1) RETURNING id`, [r.expire_hours]);
  for (const g of gone.rows) await c.query("INSERT INTO basket_events (basket_id, kind) VALUES ($1, 'expire')", [g.id]);
  await c.query(`DELETE FROM basket_events WHERE basket_id IN (SELECT id FROM baskets WHERE closed_at < now() - make_interval(days => $1))`, [r.privacy_days]);
  await c.query(`UPDATE baskets SET phone = '' WHERE phone <> '' AND closed_at < now() - make_interval(days => $1)`, [r.privacy_days]);
}

const event = (c: Db, b: { id: number }, kind: string, o: { variant_id?: number; quantity?: number; price?: number; note?: string; till_id?: number; by?: string } = {}) =>
  c.query('INSERT INTO basket_events (basket_id, kind, variant_id, quantity, price, note, till_id, by_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [b.id, kind, o.variant_id ?? null, o.quantity ?? null, o.price ?? null, (o.note ?? '').slice(0, 200), o.till_id ?? null, o.by ?? '']);

// Category marks (counter only, security tag, high theft) cover every category below the marked one.
async function marksOf(c: Db, r: ScanRules, categoryIds: number[]) {
  const cats = new Map<number, number | null>((await c.query('SELECT id, parent_id FROM categories')).rows.map((x) => [Number(x.id), x.parent_id === null ? null : Number(x.parent_id)]));
  const out = new Map<number, { counter?: boolean; tag?: boolean; theft?: boolean }>();
  for (const cid of categoryIds) {
    const m: { counter?: boolean; tag?: boolean; theft?: boolean } = {};
    for (let k: number | null | undefined = cid, n = 0; k && n < 20; k = cats.get(k), n++) {
      const own = r.marks[String(k)];
      if (own) for (const f of ['counter', 'tag', 'theft'] as const) if (own[f] && m[f] === undefined) m[f] = true;
    }
    out.set(cid, m);
  }
  return out;
}

/**
 * A basket priced as the till would price it now: each line's price (stickers read again), offers, total.
 * A line that can no longer be sold (an expired sticker) is shown with its problem and left out of the total.
 */
export async function priceBasket(c: Db, lines: BLine[], customerId: number | null) {
  if (!lines.length) return { rows: [], subtotal: 0, saved: 0, total: 0 };
  const units = await loadUnits(c, lines.map((l) => l.variant_unit_id));
  const vids = [...new Set([...units.values()].map((u) => u.variant_id))];
  const vs = new Map((await c.query(`${variantSelect} WHERE v.id = ANY($1)`, [vids])).rows.map((v) => [Number(v.id), v]));
  const rows = [];
  for (const l of lines) {
    const u = units.get(l.variant_unit_id), v = u && vs.get(Number(u.variant_id));
    let line = 0, problem = '';
    if (!u || !v) problem = 'No longer sold';
    else try { line = (await checkScaleLines(c, [l], units)).lines[0].line; } catch (e) { problem = (e as Error).message; }
    rows.push({ ...l, variant_id: u?.variant_id ?? null, name: v?.product_name ?? '', options: v?.options ?? '', category_id: v ? Number(v.category_id) : null,
      unit: v?.units.find((x: { id: number }) => Number(x.id) === l.variant_unit_id)?.unit ?? '', measure: v?.measure ?? null,
      price: u ? Number(u.selling_price) : 0, per: u?.per ?? 1, line: line / 100, problem, restricted: Boolean(v && Object.keys(v.restrict ?? {}).length),
      base: l.quantity * (u?.quantity ?? 1), discount: 0, offer: '' as string });
  }
  const ok = rows.filter((x) => !x.problem);
  const offer = await priceCart(c, ok.map((x) => ({ variant_id: Number(x.variant_id), line: Math.round(x.line * 100), base: x.base, per: x.per })), { customerId });
  ok.forEach((x, i) => { x.discount = (offer.lines[i]?.discount ?? 0) / 100; x.offer = offer.lines[i]?.label ?? ''; });
  const subtotal = ok.reduce((t, x) => t + Math.round(x.line * 100), 0);
  return { rows, subtotal: subtotal / 100, saved: offer.total / 100, total: (subtotal - offer.total) / 100 };
}

// Items in a basket for the limit: a weighed line counts as one.
const itemCount = (rows: { per: number; quantity: number }[]) => rows.reduce((t, x) => t + (x.per !== 1 ? 1 : x.quantity), 0);

// ponytail: per-process limiter; one server per shop, so this is enough. Move to the database if there are several.
const hits = new Map<string, { n: number; t: number }>();
function limit(key: string, max: number, ms: number) {
  const now = Date.now(), h = hits.get(key);
  if (!h || now - h.t > ms) { hits.set(key, { n: 1, t: now }); if (hits.size > 5000) hits.clear(); return; }
  if (++h.n > max) fail(429, 'Too many requests. Wait a moment', { reason: 'busy' });
}

async function byToken(c: Db, token: unknown, lock = false) {
  const t = z.string().regex(/^[A-Za-z0-9_-]{32}$/).safeParse(token);
  if (!t.success) fail(404, 'Basket not found', { reason: 'gone' });
  limit(`b:${t.data}`, 60, 60_000);
  return ((await c.query(`SELECT * FROM baskets WHERE token = $1${lock ? ' FOR UPDATE' : ''}`, [t.data])).rows[0] as Basket | undefined) ?? fail(404, 'Basket not found', { reason: 'gone' });
}
const mustOpen = (b: Basket) => { if (b.status !== 'open') fail(409, b.status === 'at_till' ? 'Your basket is at the counter' : 'This basket is closed', { reason: b.status === 'at_till' ? 'at_till' : 'gone' }); };

/** What the shopper page shows. */
async function shopperView(c: Db, b: Basket) {
  const p = await priceBasket(c, b.lines, b.customer_id);
  const till = b.till_id ? (await c.query('SELECT name FROM tills WHERE id = $1', [b.till_id])).rows[0]?.name ?? '' : '';
  return { code: `SG${b.id}`, basket_no: b.basket_no, status: b.status, till, lang: b.lang, items: itemCount(p.rows.filter((x) => !x.problem)),
    lines: p.rows.map((x) => ({ name: x.name, options: x.options, unit: x.unit, measure: x.measure, quantity: x.quantity, label: x.label ?? null, price: x.price,
      line: x.line, discount: x.discount, offer: x.offer, problem: x.problem, restricted: x.restricted })),
    subtotal: p.subtotal, saved: p.saved, total: p.total };
}

const save = (c: Db, b: Basket, total: number) =>
  c.query('UPDATE baskets SET lines = $2, removals = $3, total_shown = $4, last_seen_at = now() WHERE id = $1', [b.id, JSON.stringify(b.lines), b.removals, total]);

// ---- Spot check ----------------------------------------------------------------------------------------------

type Trust = 'new' | 'normal' | 'trusted' | 'watch';
/**
 * How the till checks a basket. Full: Watch customer, many removals, a big bill. Spot: new customer, restricted or
 * tagged items, a weighed line over the reweigh amount, or the random share for the trust level. Picks favour dear
 * and high-theft lines; a weighed line over the amount is always picked. The cashier never chooses.
 */
export function decide(r: ScanRules, o: { trust: Trust; removals: number; total: number;
  rows: { line: number; per: number; restricted: boolean; tag?: boolean; theft?: boolean; problem: string }[] }, rnd = (n: number) => randomInt(0, n)) {
  const why: string[] = [];
  if (o.trust === 'watch') why.push('customer on Watch');
  if (o.removals > r.full_removals) why.push(`${o.removals} items removed`);
  if (r.full_bill > 0 && o.total > r.full_bill) why.push(`bill over ${fmtMoney(r.full_bill)}`);
  if (why.length) return { kind: 'full' as const, why: why.join(', '), picks: [] as number[] };
  const live = o.rows.map((x, i) => ({ ...x, i })).filter((x) => !x.problem);
  const heavy = live.filter((x) => x.per !== 1 && x.line > r.reweigh_over);
  if (o.trust === 'new') why.push('new customer');
  if (live.some((x) => x.restricted || x.tag)) why.push('restricted or tagged item');
  if (heavy.length) why.push('weighed item to reweigh');
  const pct = o.trust === 'trusted' ? r.spot_trusted : o.trust === 'normal' ? r.spot_normal : 100;
  if (!why.length && rnd(100) < pct) why.push('random check');
  if (!why.length || !live.length) return { kind: 'none' as const, why: '', picks: [] as number[] };
  const picks = heavy.map((x) => x.i);
  const pool2 = live.filter((x) => !picks.includes(x.i));
  while (picks.length < Math.min(r.spot_items, live.length) && pool2.length) {
    const w = pool2.map((x) => Math.max(1, Math.round(x.line)) * (x.theft ? 3 : 1));
    let k = rnd(w.reduce((a, b) => a + b, 0)), j = 0;
    while (k >= w[j]) k -= w[j++];
    picks.push(pool2.splice(j, 1)[0].i);
  }
  return { kind: 'spot' as const, why: why.join(', '), picks: picks.sort((a, b) => a - b) };
}

async function trustOf(c: Db, customerId: number | null): Promise<Trust> {
  if (!customerId) return 'new';
  const t = (await c.query('SELECT trust, clean_checks, watch_until FROM customers WHERE id = $1', [customerId])).rows[0];
  return (t?.trust ?? 'new') as Trust;
}

/** A clean check moves the customer up: New → Normal → Trusted; Watch ends after its days and 3 clean checks. */
async function clean(c: Db, r: ScanRules, customerId: number | null) {
  if (!customerId) return;
  const t = (await c.query('UPDATE customers SET clean_checks = clean_checks + 1 WHERE id = $1 RETURNING trust, clean_checks, watch_until', [customerId])).rows[0];
  if (!t) return;
  const n = Number(t.clean_checks);
  const next = t.trust === 'new' && n >= r.to_normal ? 'normal'
    : t.trust === 'normal' && n >= r.to_normal + r.to_trusted ? 'trusted'
    : t.trust === 'watch' && n >= 3 && (!t.watch_until || new Date(t.watch_until) < new Date()) ? 'normal' : null;
  if (next) await c.query('UPDATE customers SET trust = $2, clean_checks = $3 WHERE id = $1', [customerId, next, next === 'normal' && t.trust === 'watch' ? r.to_normal : n]);
}

// ---- Routes --------------------------------------------------------------------------------------------------

export function registerBaskets(app: Express) {
  // The shopper page's first call: the shop's name, languages and how money is written. Nothing private.
  app.get('/api/shop/info', async (req, res) => {
    const s = (await pool.query('SELECT name, currency_symbol, currency_after, number_format, time_zone FROM shop_settings')).rows[0];
    const dev = await deviceOf(pool, req);
    const scanner = dev?.approved_at && dev.kind === 'scanner' ? dev : null;
    const branchId = scanner?.branch_id ?? (z.coerce.number().int().positive().safeParse(req.query.b).data ?? null);
    const branch = branchId ? (await pool.query('SELECT id, name FROM branches WHERE id = $1 AND is_active', [branchId])).rows[0] : null;
    const r = branch ? await rulesAt(pool, branch.id) : null;
    const way = scanner ? r?.ways.devices : r?.ways.phone;
    res.json({ shop: s.name, currency: { currency_symbol: s.currency_symbol, currency_after: s.currency_after, number_format: s.number_format, time_zone: s.time_zone },
      branch: branch ? { id: branch.id, name: branch.name } : null, on: Boolean(r && way), scanner: Boolean(scanner),
      device_name: scanner?.name ?? '', who: r?.who ?? 'anyone', langs: r?.langs ?? ['en'], privacy_days: r?.privacy_days ?? 90 });
  });

  app.post('/api/shop/start', async (req, res) => {
    const b = z.object({ branch_id: id.optional(), phone: z.string().trim().max(30).default(''), lang: z.enum(['en', 'bn', 'ar']).default('en') }).parse(req.body);
    const out = await tx(async (c) => {
      const dev = await deviceOf(c, req);
      const scanner = dev?.approved_at && dev.kind === 'scanner' ? dev : null;
      const branchId = scanner?.branch_id ?? b.branch_id ?? fail(400, 'Open the shop page from the poster at the entrance', { reason: 'off' });
      const r = await rulesAt(c, branchId) ?? fail(409, 'Scan as you shop is not available here today', { reason: 'off' });
      if (scanner ? !r.ways.devices : !r.ways.phone) fail(409, scanner ? 'Shop scanners are switched off' : 'Please use a shop scanner from the entrance', { reason: 'off' });
      await tidy(c);
      const phone = digits(b.phone);
      if (phone && phone.length < 6) fail(400, 'Check the phone number', { reason: 'phone' });
      const cust = phone ? (await c.query(`SELECT id, trust FROM customers WHERE regexp_replace(phone, '\\D', '', 'g') = $1 AND is_active IS NOT FALSE`, [phone])).rows[0] : null;
      if (r.who !== 'anyone' && !phone) fail(400, 'Type your phone number to start', { reason: 'phone' });
      if (r.who === 'members' && !(cust && r.member_group_id && (await c.query('SELECT 1 FROM customer_group_members WHERE customer_id = $1 AND group_id = $2', [cust.id, r.member_group_id])).rowCount))
        fail(403, 'Scan as you shop is for members. Ask at the counter how to join', { reason: 'members' });
      if (r.who === 'trusted' && !(cust && ['normal', 'trusted'].includes(cust.trust))) fail(403, 'Please shop at the counter this time', { reason: 'members' });
      if (phone && Number((await c.query("SELECT count(*) AS n FROM baskets WHERE phone = $1 AND started_at > now() - interval '1 hour'", [phone])).rows[0].n) >= 10)
        fail(429, 'Too many baskets started. Ask staff for help', { reason: 'busy' });
      // One open basket per phone: starting again continues it.
      const same = phone ? (await c.query(`SELECT * FROM baskets WHERE phone = $1 AND branch_id = $2 AND status IN ('open', 'finished') ORDER BY id DESC LIMIT 1`, [phone, branchId])).rows[0] : null;
      if (same) return { token: same.token, basket_no: same.basket_no };
      let no = '';
      for (let i = 0; i < 50 && !no; i++) {
        const n = String(randomInt(0, 10000)).padStart(4, '0');
        if (!(await c.query(`SELECT 1 FROM baskets WHERE branch_id = $1 AND basket_no = $2 AND status = ANY($3)`, [branchId, n, LIVE])).rowCount) no = n;
      }
      if (!no) fail(503, 'The shop is very busy. Try again in a minute', { reason: 'busy' });
      const token = randomBytes(24).toString('base64url');
      const row = (await c.query(`INSERT INTO baskets (token, basket_no, branch_id, device_id, customer_id, phone, lang) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [token, no, branchId, scanner?.id ?? null, cust?.id ?? null, phone, b.lang])).rows[0];
      await event(c, row, 'start', { note: scanner ? `Scanner ${scanner.name}` : 'Own phone' });
      return { token, basket_no: no };
    });
    res.json(out);
  });

  app.get('/api/shop/basket', async (req, res) => {
    const out = await tx(async (c) => {
      const b = await byToken(c, req.query.t);
      if (b.status === 'open' || b.status === 'finished') await c.query('UPDATE baskets SET last_seen_at = now() WHERE id = $1', [b.id]);
      return shopperView(c, b);
    });
    res.json(out);
  });

  app.post('/api/shop/scan', async (req, res) => {
    const q = z.object({ t: z.string(), code: z.string().trim().min(1).max(60) }).parse(req.body);
    const out = await tx(async (c) => {
      const b = await byToken(c, q.t, true);
      mustOpen(b);
      const r = await rulesAt(c, b.branch_id) ?? fail(409, 'Scan as you shop is switched off. Please pay at the counter', { reason: 'off' });
      let hit;
      try { hit = await lookupCode(c, q.code, b.branch_id); } catch (e) { fail(409, (e as Error).message, { reason: 'sticker' }); }
      if (!hit) fail(404, 'Not found. Please take it to the counter', { reason: 'not_found' });
      const v = hit!.variant, unit = v.units.find((u: { id: number }) => Number(u.id) === hit!.variant_unit_id);
      const m = (await marksOf(c, r, [Number(v.category_id)])).get(Number(v.category_id))!;
      if (m.counter) fail(409, 'Please buy this item at the counter', { reason: 'counter' });
      if (v.measure && Number(unit.quantity) === 1 && !hit!.sticker) fail(409, 'Weigh it at the scale and scan the sticker', { reason: 'weigh' });
      if (hit!.sticker && b.lines.some((l) => l.label === hit!.sticker!.code)) fail(409, 'This sticker is already in your basket', { reason: 'sticker' });
      const st = hit!.sticker;
      const i = st ? -1 : b.lines.findIndex((l) => l.variant_unit_id === hit!.variant_unit_id && !l.label);
      if (i >= 0) b.lines[i].quantity += 1;
      else b.lines.push(st ? { variant_unit_id: st.variant_unit_id, quantity: st.quantity, label: st.code } : { variant_unit_id: hit!.variant_unit_id, quantity: 1 });
      const p = await priceBasket(c, b.lines, b.customer_id);
      if (itemCount(p.rows) > r.max_items || p.total > r.max_bill) fail(409, 'Your basket is full. Please finish at the counter', { reason: 'full' });
      await save(c, b, p.total);
      await event(c, b, 'scan', { variant_id: Number(v.id), quantity: st ? st.quantity : 1, price: st ? st.amount / 100 : Number(unit.selling_price), note: st?.code });
      return { ...(await shopperView(c, b)), added: { name: v.product_name, options: v.options, check: Object.keys(v.restrict ?? {}).length > 0, tag: Boolean(m.tag), sticker: Boolean(st) } };
    });
    res.json(out);
  });

  // quantity 0 removes the line; every removal is counted (many removals mean a full check).
  app.post('/api/shop/qty', async (req, res) => {
    const q = z.object({ t: z.string(), line: z.coerce.number().int().min(0), quantity: z.coerce.number().int().min(0).max(999) }).parse(req.body);
    const out = await tx(async (c) => {
      const b = await byToken(c, q.t, true);
      mustOpen(b);
      const l = b.lines[q.line] ?? fail(404, 'That line is not in the basket');
      if (l.label && q.quantity > 0) fail(409, 'A weighed item keeps its sticker. Remove it, or scan another sticker', { reason: 'sticker' });
      if (q.quantity < l.quantity) b.removals += 1;
      const was = l.quantity;
      if (q.quantity === 0) b.lines.splice(q.line, 1); else l.quantity = q.quantity;
      const p = await priceBasket(c, b.lines, b.customer_id);
      const r = await rulesAt(c, b.branch_id);
      if (r && q.quantity > was && (itemCount(p.rows) > r.max_items || p.total > r.max_bill)) fail(409, 'Your basket is full. Please finish at the counter', { reason: 'full' });
      await save(c, b, p.total);
      const u = (await loadUnits(c, [l.variant_unit_id])).get(l.variant_unit_id);
      await event(c, b, q.quantity === 0 ? 'remove' : 'qty', { variant_id: u?.variant_id, quantity: q.quantity - was, note: l.label });
      return shopperView(c, b);
    });
    res.json(out);
  });

  const move = (from: string[], to: string, kind: string) => async (req: Request, res: import('express').Response) => {
    const q = z.object({ t: z.string() }).parse(req.body);
    const out = await tx(async (c) => {
      const b = await byToken(c, q.t, true);
      if (!from.includes(b.status)) mustOpen(b);
      if (to === 'finished' && !b.lines.length) fail(400, 'Your basket is empty', { reason: 'empty' });
      await c.query(`UPDATE baskets SET status = $2::text, last_seen_at = now(), finished_at = CASE WHEN $2::text = 'finished' THEN now() ELSE finished_at END,
        closed_at = CASE WHEN $2::text = 'cancelled' THEN now() ELSE closed_at END WHERE id = $1`, [b.id, to]);
      await event(c, b, kind);
      return shopperView(c, { ...b, status: to });
    });
    res.json(out);
  };
  app.post('/api/shop/finish', move(['open'], 'finished', 'finish'));
  app.post('/api/shop/reopen', move(['finished'], 'open', 'reopen'));
  app.post('/api/shop/cancel', move(['open', 'finished'], 'cancelled', 'cancel'));

  // ---- At the till (staff only) ----

  // Phone died or no barcode: find this branch's live baskets by basket number or phone.
  app.get('/api/baskets/find', async (req, res) => {
    const t = await mustTill(pool);
    await tidy(pool);
    const q = digits(String(req.query.q ?? '')).slice(0, 30);
    res.json((await pool.query(`SELECT b.id, b.basket_no, b.phone, b.status, b.total_shown::float AS total, jsonb_array_length(b.lines) AS lines, b.started_at, c.name AS customer, tl.name AS till
      FROM baskets b LEFT JOIN customers c ON c.id = b.customer_id LEFT JOIN tills tl ON tl.id = b.till_id
      WHERE b.branch_id = $1 AND b.status = ANY($2) AND ($3 = '' OR b.basket_no = $3 OR b.phone LIKE '%' || $3 || '%') ORDER BY b.last_seen_at DESC LIMIT 20`, [t.branch_id, LIVE, q])).rows);
  });

  // The till opens a basket: it is locked to this counter, and the check is decided once (re-opening keeps it).
  app.post('/api/baskets/open', async (req, res) => {
    const q = z.object({ id: id.optional(), code: z.string().trim().max(40).optional() }).parse(req.body);
    const out = await tx(async (c) => {
      const t = await mustTill(c);
      await tidy(c);
      const m = /^SG(\d{1,12})$/i.exec(q.code ?? '');
      const bid = q.id ?? (m ? Number(m[1]) : null);
      const b = ((bid ? await c.query('SELECT * FROM baskets WHERE id = $1 FOR UPDATE', [bid])
        : await c.query(`SELECT * FROM baskets WHERE branch_id = $1 AND basket_no = $2 AND status = ANY($3) FOR UPDATE`, [t.branch_id, digits(q.code ?? ''), LIVE])).rows[0] as Basket | undefined)
        ?? fail(404, 'No basket with that number');
      if (b.branch_id !== t.branch_id) fail(409, 'That basket was started at another branch');
      if (b.status === 'at_till' && b.till_id !== t.id) fail(409, `That basket is already open at ${(await c.query('SELECT name FROM tills WHERE id = $1', [b.till_id])).rows[0]?.name ?? 'another counter'}`);
      if (!LIVE.includes(b.status)) fail(409, b.status === 'paid' ? 'That basket was already paid' : `That basket is ${b.status.replace('_', ' ')}`);
      if (!b.lines.length) fail(409, 'That basket is empty');
      const r = await featureRules(c, 'scan_shop');
      const p = await priceBasket(c, b.lines, b.customer_id);
      const marks = await marksOf(c, r, p.rows.flatMap((x) => x.category_id ? [x.category_id] : []));
      if (!b.check_kind) {
        const d = decide(r, { trust: await trustOf(c, b.customer_id), removals: b.removals, total: p.total,
          rows: p.rows.map((x) => ({ ...x, ...(x.category_id ? marks.get(x.category_id) : {}) })) });
        Object.assign(b, { check_kind: d.kind, check_picks: d.picks, check_why: d.why, check_done: d.kind === 'none' });
      }
      await c.query(`UPDATE baskets SET status = 'at_till', till_id = $2, check_kind = $3, check_picks = $4, check_why = $5, check_done = $6 WHERE id = $1`,
        [b.id, t.id, b.check_kind, JSON.stringify(b.check_picks), b.check_why, b.check_done]);
      if (b.status !== 'at_till') await event(c, b, 'open_till', { till_id: t.id, by: preparedBy(req), note: `${b.check_kind} check${b.check_why ? `: ${b.check_why}` : ''}` });
      const cust = b.customer_id ? (await c.query('SELECT id, name, phone, trust FROM customers WHERE id = $1', [b.customer_id])).rows[0] : null;
      const tags = p.rows.filter((x) => x.category_id && marks.get(x.category_id)?.tag).map((x) => `${x.name}${x.options ? ` ${x.options}` : ''}`);
      return { id: b.id, basket_no: b.basket_no, phone: b.phone, customer: cust, total: p.total, lines: b.lines, tags: [...new Set(tags)],
        check: { kind: b.check_kind, done: b.check_done, why: b.check_why,
          picks: b.check_picks.map((n) => ({ n, variant_id: p.rows[n].variant_id, name: p.rows[n].name, options: p.rows[n].options, unit: p.rows[n].unit, variant_unit_id: p.rows[n].variant_unit_id,
            weighed: p.rows[n].per !== 1, label: p.rows[n].label ?? null })) } };
    });
    res.json(out);
  });

  // The cashier's check. Spot: counts of the picked lines (smallest unit; weighed items reweighed in g).
  // Full: every item in the bag, as bill lines; the basket becomes what is really in the bag.
  app.post('/api/baskets/:id/check', async (req, res) => {
    const bid = id.parse(req.params.id);
    const q = z.object({
      counts: z.array(z.object({ n: z.coerce.number().int().min(0), base: z.coerce.number().int().min(0) })).max(50).optional(),
      bag: z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive(), label: z.string().trim().max(30).optional() })).max(500).optional(),
    }).parse(req.body);
    const out = await tx(async (c) => {
      const t = await mustTill(c);
      const b = ((await c.query('SELECT * FROM baskets WHERE id = $1 FOR UPDATE', [bid])).rows[0] as Basket | undefined) ?? fail(404, 'Basket not found');
      if (b.status !== 'at_till' || b.till_id !== t.id) fail(409, 'Open the basket at this counter first');
      if (b.check_done) fail(409, 'This basket is already checked');
      const r = await featureRules(c, 'scan_shop');
      const by = preparedBy(req);
      const units = await loadUnits(c, [...b.lines.map((l) => l.variant_unit_id), ...(q.bag ?? []).map((l) => l.variant_unit_id)]);
      // The cashier may always choose a full check instead (bag sent), e.g. when something looks wrong.
      if (q.bag && b.check_kind !== 'full') { b.check_kind = 'full'; await c.query("UPDATE baskets SET check_kind = 'full', check_why = 'cashier chose a full check' WHERE id = $1", [b.id]); }
      if (b.check_kind === 'spot') {
        const counts = q.counts ?? fail(400, 'Count the picked items');
        const bad: string[] = [];
        for (const n of b.check_picks) {
          const l = b.lines[n], u = units.get(l.variant_unit_id)!;
          const want = l.quantity * u.quantity, got = counts.find((x) => x.n === n)?.base ?? 0;
          const ok = u.per !== 1 ? Math.abs(got - want) * 100 <= want * r.reweigh_pct : got === want;
          if (!ok) bad.push(`${u.name}: ${u.per !== 1 ? `${got / u.per} ${u.unit.toLowerCase()}, sticker ${want / u.per}` : `${got} in the bag, ${want} scanned`}`);
        }
        await c.query('INSERT INTO basket_checks (basket_id, kind, result, detail, till_id, checked_by) VALUES ($1, $2, $3, $4, $5, $6)',
          [b.id, 'spot', bad.length ? 'mismatch' : 'pass', bad.join('; '), t.id, by]);
        await event(c, b, 'check', { till_id: t.id, by, note: bad.length ? `Spot check mismatch: ${bad.join('; ')}` : 'Spot check passed' });
        if (bad.length) {
          await c.query("UPDATE baskets SET check_kind = 'full', check_why = $2 WHERE id = $1", [b.id, `spot check found: ${bad.join('; ')}`.slice(0, 200)]);
          return { result: 'mismatch', next: 'full', detail: bad };
        }
        await c.query('UPDATE baskets SET check_done = TRUE WHERE id = $1', [b.id]);
        await clean(c, r, b.customer_id);
        return { result: 'pass', lines: b.lines };
      }
      const bag = q.bag ?? fail(400, 'Scan everything in the bag');
      // Compare by item (smallest units) and by sticker; what is in the bag but was not scanned is the missing value.
      const sum = (ls: BLine[]) => { const m = new Map<string, number>(); for (const l of ls) { const k = l.label ? `L${l.label}` : `V${units.get(l.variant_unit_id)!.variant_id}`; m.set(k, (m.get(k) ?? 0) + (l.label ? 1 : l.quantity * units.get(l.variant_unit_id)!.quantity)); } return m; };
      const had = sum(b.lines), got = sum(bag);
      let missing = 0;
      const diff: string[] = [];
      for (const [k, n] of got) {
        const extra = n - (had.get(k) ?? 0);
        if (extra <= 0) continue;
        const l = bag.find((x) => (x.label ? `L${x.label}` : `V${units.get(x.variant_unit_id)!.variant_id}`) === k)!, u = units.get(l.variant_unit_id)!;
        const value = l.label ? (await checkScaleLines(c, [l], units).then((s) => s.lines[0].line).catch(() => 0)) : linePaisa(u, extra / u.quantity);
        missing += value;
        diff.push(`${u.name}${l.label ? ` (${l.label})` : ''}: ${l.label ? 1 : extra} not scanned`);
      }
      const result = diff.length ? 'mismatch' : 'pass';
      await c.query('INSERT INTO basket_checks (basket_id, kind, result, missing, detail, till_id, checked_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [b.id, 'full', result, missing / 100, diff.join('; ').slice(0, 300), t.id, by]);
      await event(c, b, 'check', { till_id: t.id, by, price: missing / 100, note: diff.length ? `Full check: ${diff.join('; ')}` : 'Full check passed' });
      await c.query('UPDATE baskets SET check_done = TRUE, lines = $2 WHERE id = $1', [b.id, JSON.stringify(bag)]);
      if (diff.length) {
        if (b.customer_id) await c.query("UPDATE customers SET trust = 'watch', clean_checks = 0, watch_until = now() + make_interval(days => $2) WHERE id = $1", [b.customer_id, r.watch_days]);
        await tillGuard(c, { action: 'scan_mismatch', value: missing / 100, by, detail: `Basket ${b.basket_no}: ${diff.join('; ')}`, doc: { type: 'basket', id: b.id, no: b.basket_no } });
      } else await clean(c, r, b.customer_id);
      return { result, missing: missing / 100, detail: diff, lines: bag };
    });
    res.json(out);
  });

  // Send back to the shopper (they keep shopping), or close it and sell at the counter as a normal bill.
  app.post('/api/baskets/:id/release', async (req, res) => {
    const bid = id.parse(req.params.id);
    await tx(async (c) => {
      const t = await mustTill(c);
      const r = await c.query("UPDATE baskets SET status = 'open', till_id = NULL, last_seen_at = now() WHERE id = $1 AND status = 'at_till' AND till_id = $2 RETURNING id", [bid, t.id]);
      if (!r.rowCount) fail(409, 'That basket is not open at this counter');
      await event(c, { id: bid }, 'release', { till_id: t.id, by: preparedBy(req) });
    });
    res.status(204).end();
  });
  app.post('/api/baskets/:id/to-counter', async (req, res) => {
    const bid = id.parse(req.params.id);
    await tx(async (c) => {
      const t = await mustTill(c);
      const r = await c.query("UPDATE baskets SET status = 'to_counter', closed_at = now() WHERE id = $1 AND status = 'at_till' AND till_id = $2 RETURNING id", [bid, t.id]);
      if (!r.rowCount) fail(409, 'That basket is not open at this counter');
      await event(c, { id: bid }, 'to_counter', { till_id: t.id, by: preparedBy(req) });
    });
    res.status(204).end();
  });

  // Reports → Scan & go.
  app.get('/api/reports/scan-go', async (req, res) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    await tidy(pool);
    const day = 'branch_day(b.started_at, b.branch_id) BETWEEN $1 AND $2';
    const sum = (await pool.query(`SELECT count(*)::int AS started, count(*) FILTER (WHERE b.status = 'paid')::int AS paid,
        count(*) FILTER (WHERE b.status = 'abandoned')::int AS abandoned, count(*) FILTER (WHERE b.status = 'cancelled')::int AS cancelled,
        count(*) FILTER (WHERE b.status = 'to_counter')::int AS to_counter, count(*) FILTER (WHERE b.status IN ('open', 'finished', 'at_till'))::int AS live,
        COALESCE(avg(s.total) FILTER (WHERE b.status = 'paid'), 0)::float AS avg_bill, COALESCE(sum(s.total), 0)::float AS sales,
        COALESCE(avg(extract(epoch FROM b.closed_at - b.started_at) / 60) FILTER (WHERE b.status = 'paid'), 0)::float AS avg_minutes,
        COALESCE(sum(b.total_shown) FILTER (WHERE b.status = 'abandoned'), 0)::float AS abandoned_value
      FROM baskets b LEFT JOIN sales s ON s.id = b.sale_id WHERE ${day}`, [q.from, q.to])).rows[0];
    const checks = (await pool.query(`SELECT k.kind, k.result, count(*)::int AS n, COALESCE(sum(k.missing), 0)::float AS missing
      FROM basket_checks k JOIN baskets b ON b.id = k.basket_id WHERE ${day} GROUP BY 1, 2`, [q.from, q.to])).rows;
    const cashiers = (await pool.query(`SELECT k.checked_by AS name, count(*)::int AS checks, count(*) FILTER (WHERE k.result = 'mismatch')::int AS mismatches,
        COALESCE(sum(k.missing), 0)::float AS missing FROM basket_checks k JOIN baskets b ON b.id = k.basket_id WHERE ${day} GROUP BY 1 ORDER BY 2 DESC`, [q.from, q.to])).rows;
    const watch = (await pool.query(`SELECT c.id, c.name, c.phone, c.watch_until, (SELECT count(*)::int FROM basket_checks k JOIN baskets b ON b.id = k.basket_id
        WHERE b.customer_id = c.id AND k.result = 'mismatch' AND k.kind = 'full') AS mismatches FROM customers c WHERE c.trust = 'watch' ORDER BY c.watch_until DESC NULLS LAST LIMIT 100`)).rows;
    const baskets = (await pool.query(`SELECT b.id, b.basket_no, b.status, b.phone, c.name AS customer, b.started_at, b.closed_at, b.total_shown::float AS shown, s.invoice_no, s.total::float AS paid,
        jsonb_array_length(b.lines) AS lines, b.removals, b.check_kind, br.name AS branch, d.name AS device,
        (SELECT k.result FROM basket_checks k WHERE k.basket_id = b.id ORDER BY k.id DESC LIMIT 1) AS check_result
      FROM baskets b LEFT JOIN customers c ON c.id = b.customer_id LEFT JOIN sales s ON s.id = b.sale_id JOIN branches br ON br.id = b.branch_id
      LEFT JOIN devices d ON d.id = b.device_id WHERE ${day} ORDER BY b.id DESC LIMIT 500`, [q.from, q.to])).rows;
    res.json({ summary: sum, checks, cashiers, watch, baskets });
  });

  // One basket's steps (from the report).
  app.get('/api/baskets/:id/events', async (req, res) => {
    const bid = id.parse(req.params.id);
    res.json((await pool.query(`SELECT e.*, p.name AS item, t.name AS till FROM basket_events e LEFT JOIN variants v ON v.id = e.variant_id
      LEFT JOIN products p ON p.id = v.product_id LEFT JOIN tills t ON t.id = e.till_id WHERE e.basket_id = $1 ORDER BY e.id`, [bid])).rows);
  });
}

/** Before a sale with a basket: it must be open at this till and its check finished. Locks it. */
export async function basketForSale(c: Db, basketId: number, tillId: number) {
  const b = (await c.query('SELECT * FROM baskets WHERE id = $1 FOR UPDATE', [basketId])).rows[0] as Basket | undefined ?? fail(404, 'Basket not found');
  if (b.status !== 'at_till' || b.till_id !== tillId) fail(409, 'That basket is not open at this counter');
  if (!b.check_done) fail(409, b.check_kind === 'full' ? 'Finish the full check of this basket first' : 'Finish the spot check of this basket first', { basket_check: true });
}
/** After the sale is saved: the basket is paid. */
export async function payBasket(c: Db, basketId: number, saleId: number, by: string) {
  await c.query("UPDATE baskets SET status = 'paid', sale_id = $2, closed_at = now() WHERE id = $1", [basketId, saleId]);
  await c.query('UPDATE sales SET basket_id = $1 WHERE id = $2', [basketId, saleId]);
  await event(c, { id: basketId }, 'pay', { by });
}
