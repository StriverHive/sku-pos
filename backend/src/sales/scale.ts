// Weighing scale (Setup → Features): items sold by weight, length or volume. Reads scale stickers (EAN-13 in-store
// codes from any label scale, or our own numbered stickers from the Weigh & label counter), checks hand-written weights,
// and keeps the stickers printed here so each sells only once.
import type { Express } from 'express';
import { z } from 'zod';
import { pool } from '../core/db.js';
import { currentTill, mustTill } from '../core/till.js';
import { fail, fmtMoney } from '../core/util.js';
import { variantSelect } from '../catalog/routes.js';
import { linePaisa, preparedBy, type Db, type UnitInfo } from '../inventory/stock.js';
import { featureOn, featureRules } from '../settings/features.js';
import type { Action } from './guard.js';

export type ScaleRules = Awaited<ReturnType<typeof featureRules<'weighing_scale'>>>;
const rulesFor = async (c: Db) => {
  const t = await currentTill(c);
  return (await featureOn(c, 'weighing_scale', t?.branch_id ?? null)) ? featureRules(c, 'weighing_scale') : null;
};

/** EAN-13 check digit of the first 12 digits. */
export const eanCheck = (d12: string) => String((10 - ([...d12].reduce((t, ch, i) => t + Number(ch) * (i % 2 ? 3 : 1), 0) % 10)) % 10);

/** Our own EAN-13 sticker in the shop's scale layout (when stickers are not numbered). */
export function eanSticker(r: ScaleRules, scaleCode: string, quantity: number, amountPaisa: number) {
  const vlen = 12 - r.prefix.length - r.code_len;
  const value = r.carries === 'weight' ? quantity : amountPaisa;
  if (String(value).length > vlen) fail(400, `Too big for the sticker: ${r.carries === 'weight' ? 'weight' : 'price'} has only ${vlen} digits`);
  const d12 = r.prefix + scaleCode.padStart(r.code_len, '0').slice(-r.code_len) + String(value).padStart(vlen, '0');
  return d12 + eanCheck(d12);
}

export type Sticker = {
  code: string; kind: 'ours' | 'scale'; variant_unit_id: number; variant_id: number; quantity: number;
  amount: number;              // paisa, what the line costs by the rule
  today: number; printed: number | null; // paisa at today's price, and on the sticker (ours, or price-carrying stickers)
  label_id: number | null; text: string;
};

/**
 * What a scanned code means as a scale sticker. null = it does not look like one (an ordinary barcode).
 * A code that looks like a sticker but cannot be read fails with the reason.
 */
export async function readSticker(c: Db, code: string, r: ScaleRules | null): Promise<Sticker | null> {
  if (!r || !r.ways.sticker && !r.ways.station) return null;
  const own = /^W(\d{1,12})$/i.exec(code);
  if (!own && !(code.length === 13 && /^\d+$/.test(code) && code.startsWith(r.prefix))) return null;
  let item: NonNullable<Awaited<ReturnType<typeof stickerItem>>>, quantity: number, printed: number | null = null, labelId: number | null = null;
  if (own) {
    const l = (await c.query(`SELECT l.*, s.invoice_no FROM scale_labels l LEFT JOIN sales s ON s.id = l.sale_id WHERE l.id = $1`, [Number(own[1])])).rows[0]
      ?? fail(404, `Sticker ${code} was never printed here`);
    if (l.sale_id) fail(409, `Sticker ${code} was already sold on ${l.invoice_no}`);
    if (l.expires_at && new Date(l.expires_at) < new Date()) fail(409, `Sticker ${code} ran out at ${new Date(l.expires_at).toLocaleString('en-GB')}. Weigh it again`);
    item = (await stickerItem(c, 'v.id = $1', [l.variant_id])) ?? fail(404, 'The item on this sticker is no longer sold');
    quantity = l.quantity; printed = Math.round(Number(l.amount) * 100); labelId = Number(l.id);
  } else {
    if (eanCheck(code.slice(0, 12)) !== code[12]) fail(400, `Sticker ${code}: the last digit does not match. Scan it again`);
    const sc = code.slice(r.prefix.length, r.prefix.length + r.code_len), value = Number(code.slice(r.prefix.length + r.code_len, 12));
    item = (await stickerItem(c, "ltrim(v.scale_code, '0') = ltrim($1, '0')", [sc])) ?? fail(404, `No item has scale code ${sc}. Set it on the product (Products → the item → Scale code)`);
    if (r.carries === 'weight') quantity = value;
    else { printed = value; quantity = Math.max(1, Math.round(value * item.per / Math.max(1, Math.round(Number(item.unit.selling_price) * 100)))); }
    if (!value) fail(400, `Sticker ${code} shows nothing weighed`);
  }
  const today = round(linePaisa({ selling_price: item.unit.selling_price, per: item.per }, quantity), r);
  // Price-carrying stickers from a scale always charge what the customer saw; ours follow the rule.
  const amount = printed === null ? today : !own ? printed : r.price_wins === 'sticker' ? printed : today;
  return { code, kind: own ? 'ours' : 'scale', variant_unit_id: Number(item.unit.id), variant_id: Number(item.v.id), quantity, amount, today, printed,
    label_id: labelId, text: `${item.v.product_name}${item.v.options ? ` ${item.v.options}` : ''} · ${measureText(quantity, item.v.measure)} · ${fmtMoney(amount / 100)}` };
}

async function stickerItem(c: Db, where: string, p: unknown[]) {
  const v = (await c.query(`${variantSelect} WHERE v.is_active AND p.is_active AND p.measure_unit_id IS NOT NULL AND ${where}`, p)).rows[0];
  if (!v) return null;
  const unit = v.units.find((u: { quantity: number }) => u.quantity === 1);
  return { v, unit, per: Number(v.measure.size) };
}

const round = (paisa: number, r: ScaleRules | null) => !r || r.rounding <= 1 ? paisa : Math.round(paisa / r.rounding) * r.rounding;

/** 1235 (g) with kg → "1.235 kg". */
export const measureText = (q: number, m: { code: string; size: number } | null) =>
  !m ? String(q) : `${Number((q / m.size).toFixed(3)).toLocaleString('en-US', { maximumFractionDigits: 3 })} ${m.code.toLowerCase()}`;

type Line = { variant_unit_id: number; quantity: number; hand_written?: boolean; label?: string; sticker_price?: boolean };
/**
 * The bill's measured lines: stickers are read again on the server (their weight and price win), the same sticker
 * cannot sell twice, hand-written weights follow the rule. Returns each line's price (paisa) and the guards to record.
 */
export async function checkScaleLines(c: Db, lines: Line[], units: Map<number, UnitInfo>) {
  const r = await rulesFor(c);
  const guards: { action: Action; value: number; detail: string }[] = [];
  const out: { quantity: number; line: number; hand: boolean; label: string | null; label_id: number | null }[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const u = units.get(l.variant_unit_id) ?? fail(400, `Unknown unit ${l.variant_unit_id}`);
    if (l.label) {
      const s = await readSticker(c, l.label, r) ?? fail(400, `${l.label} is not a scale sticker`);
      if (s.variant_unit_id !== l.variant_unit_id) fail(409, `Sticker ${l.label} is for another item`);
      if (seen.has(s.code) && (s.kind === 'ours' || r!.twice === 'block')) fail(409, `Sticker ${s.code} is on this bill twice`);
      seen.add(s.code);
      // Ask rule: the cashier chose the price printed on our sticker.
      const line = r!.price_wins === 'ask' && l.sticker_price && s.printed !== null ? s.printed : s.amount;
      out.push({ quantity: s.quantity, line, hand: false, label: s.code, label_id: s.label_id });
      continue;
    }
    const measured = u.per !== 1;
    if (measured && l.quantity < Math.max(1, u.min_qty)) fail(400, `${u.name}: the smallest amount is ${u.min_qty / u.per} ${u.unit.toLowerCase()}`);
    const hand = measured && l.hand_written !== false;
    if (hand && r?.hand_written === 'off') fail(409, `${u.name}: hand-written weight is switched off. Weigh it on the scale`);
    const line = measured ? round(linePaisa(u, l.quantity), r) : linePaisa(u, l.quantity);
    if (hand && r) guards.push({ action: 'hand_weight', value: line / 100, detail: `${u.name}: ${l.quantity / u.per} ${u.unit.toLowerCase()} written by hand` });
    out.push({ quantity: l.quantity, line, hand, label: null, label_id: null });
  }
  return { lines: out, guards };
}

/** Our stickers on a saved bill: sold now. Locked so two tills cannot sell the same one. */
export async function sellLabels(c: Db, saleId: number, ids: number[]) {
  for (const lid of ids) {
    const r = await c.query('UPDATE scale_labels SET sale_id = $2 WHERE id = $1 AND sale_id IS NULL', [lid, saleId]);
    if (!r.rowCount) fail(409, `Sticker W${lid} was sold a moment ago on another till`);
  }
}

export function registerScale(app: Express) {
  // Check sticker (till F7, Setup): what a code means, without adding anything.
  app.get('/api/scale/read', async (req, res) => {
    const code = z.string().trim().min(1).max(30).parse(req.query.code);
    const r = await rulesFor(pool);
    if (!r) fail(409, 'The weighing scale is switched off (Setup → Features)');
    const s = await readSticker(pool, code, r);
    if (!s) fail(400, `${code} is not a scale sticker. Stickers are 13 digits starting with ${r!.prefix}, or W and a number`);
    res.json(s);
  });

  // Weigh & label counter: print a sticker for a weighed item.
  app.post('/api/scale/labels', async (req, res) => {
    const b = z.object({ variant_id: z.coerce.number().int().positive(), quantity: z.coerce.number().int().positive().max(100_000_000), hand_written: z.boolean().default(false) }).parse(req.body);
    const r = await rulesFor(pool);
    if (!r || !r.ways.station) fail(409, 'The Weigh & label counter is switched off (Setup → Features → Weighing scale)');
    if (b.hand_written && r!.hand_written === 'off') fail(409, 'Hand-written weight is switched off. Use the scale');
    const t = await mustTill(pool);
    const v = (await pool.query(`${variantSelect} WHERE v.id = $1 AND p.measure_unit_id IS NOT NULL`, [b.variant_id])).rows[0] ?? fail(404, 'That item is not sold by measure');
    if (b.quantity < Math.max(1, v.min_qty)) fail(400, `The smallest amount is ${measureText(v.min_qty, v.measure)}`);
    const unit = v.units.find((u: { quantity: number }) => u.quantity === 1);
    const amount = round(linePaisa({ selling_price: unit.selling_price, per: Number(v.measure.size) }, b.quantity), r);
    const hours = v.shelf_hours && r!.sticker_hours ? Math.min(v.shelf_hours, r!.sticker_hours) : v.shelf_hours || r!.sticker_hours || null;
    const l = (await pool.query(`INSERT INTO scale_labels (variant_id, variant_unit_id, quantity, unit_price, amount, hand_written, branch_id, printed_by, expires_at)
      VALUES ($1, $2, $3, $4, $5 / 100.0, $6, $7, $8, CASE WHEN $9::int IS NULL THEN NULL ELSE now() + make_interval(hours => $9::int) END) RETURNING *`,
      [v.id, unit.id, b.quantity, unit.selling_price, amount, b.hand_written, t.branch_id, preparedBy(req), hours])).rows[0];
    const barcode = r!.own_barcode === 'ean13' && v.scale_code ? eanSticker(r!, v.scale_code, b.quantity, amount) : `W${l.id}`;
    res.status(201).json({ ...l, barcode, name: v.product_name, options: v.options, measure: v.measure, weight: measureText(b.quantity, v.measure),
      price_text: `${fmtMoney(Number(unit.selling_price))}/${v.measure.code.toLowerCase()}`, shelf_hours: v.shelf_hours });
  });

  // Reports → Weighing: hand-written weights by cashier, and stickers printed against sold.
  app.get('/api/reports/weighing', async (req, res) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    const range = [q.from, q.to];
    const hand = (await pool.query(`SELECT s.prepared_by AS cashier, count(*)::int AS lines, sum(l.line_total) AS amount,
        count(DISTINCT s.id)::int AS bills
      FROM sale_lines l JOIN sales s ON s.id = l.sale_id
      WHERE l.hand_written AND s.voided_at IS NULL AND s.created_at::date BETWEEN $1 AND $2 GROUP BY s.prepared_by ORDER BY lines DESC`, range)).rows;
    const measured = (await pool.query(`SELECT count(*)::int AS lines, count(*) FILTER (WHERE l.hand_written)::int AS hand, count(*) FILTER (WHERE l.label_code IS NOT NULL)::int AS stickers
      FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
      WHERE p.measure_unit_id IS NOT NULL AND s.voided_at IS NULL AND s.created_at::date BETWEEN $1 AND $2`, range)).rows[0];
    const labels = (await pool.query(`SELECT l.id, 'W' || l.id AS code, p.name, l.quantity, l.amount, l.hand_written, l.printed_by, l.printed_at, l.expires_at,
        s.invoice_no, (SELECT json_build_object('code', mu.code, 'size', mu.size::float) FROM units mu WHERE mu.id = p.measure_unit_id) AS measure
      FROM scale_labels l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id LEFT JOIN sales s ON s.id = l.sale_id
      WHERE l.printed_at::date BETWEEN $1 AND $2 ORDER BY l.id DESC LIMIT 500`, range)).rows;
    res.json({ hand, measured, labels });
  });
}
