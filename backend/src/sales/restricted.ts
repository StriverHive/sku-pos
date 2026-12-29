// Restricted items (Setup → Features → Restricted items): checks before some items are sold. A category's
// restrictions cover every product below it; a product may set its own. Check types: age, prescription (rx),
// record the buyer, quantity per bill (or per customer per day), sale hours, and a note for the cashier.
// The till asks; the server checks again when the bill is saved, so a changed screen can't skip it.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { type Db, preparedBy } from '../inventory/stock.js';
import { fail, id } from '../core/util.js';
import { currentTill, mustTill } from '../core/till.js';
import { featureOn, featureRules } from '../settings/features.js';
import { tillGuard } from './guard.js';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00');
export const restriction = z.object({
  age: z.coerce.number().int().min(0).max(99).optional(),         // 0 = the shop's minimum age
  rx: z.literal(true).optional(),                                  // prescription needed
  buyer: z.literal(true).optional(),                               // record who buys it
  qty: z.coerce.number().int().min(1).max(9999).optional(),        // most per bill, in the smallest unit
  hours: z.object({ from: hhmm, to: hhmm }).optional(),            // only sold in this window (shop clock)
  note: z.string().trim().min(1).max(120).optional(),              // shown to the cashier
}).strict();
export type Restriction = z.infer<typeof restriction>;

export const checksBody = z.array(z.discriminatedUnion('type', [
  z.object({ type: z.literal('age'), age: z.coerce.number().int().min(1).max(99), variant_id: id.optional() }),
  z.object({ type: z.literal('rx'), variant_id: id, rx_no: z.string().trim().max(40).default(''), seen: z.boolean().default(false),
    doctor: z.string().trim().max(80).default(''), patient: z.string().trim().max(80).default('') }),
  z.object({ type: z.literal('buyer'), name: z.string().trim().min(1, "Enter the buyer's name").max(80),
    phone: z.string().trim().min(6, "Enter the buyer's phone").max(30), nid: z.string().trim().max(30).default('') }),
])).max(60).default([]);
export type Check = z.infer<typeof checksBody>[number];

/** The rules as one branch uses them, or null when the feature is off there. */
export async function restrictedRules(c: Db, branchId: number | null) {
  if (!(await featureOn(c, 'restricted_items', branchId))) return null;
  const r = await featureRules(c, 'restricted_items');
  return { ...r, min_age: (branchId && r.branch_age[String(branchId)]) || r.default_age };
}

const inWindow = (t: string, h: { from: string; to: string }) => h.from <= h.to ? t >= h.from && t < h.to : t >= h.from || t < h.to;

/**
 * Checks a bill. need: variant id → quantity in the smallest unit. Returns what to keep on the sale (checks) and the
 * till actions to record or approve. Missing answers come back as 409 { restricted: [...] } for the till to ask.
 */
export async function checkRestricted(c: Db, o: { need: Map<number, number>; checks: Check[]; customerId: number | null; branchId: number }) {
  const rules = await restrictedRules(c, o.branchId);
  if (!rules || !o.need.size) return { checks: [] as Check[], guards: [] as { action: 'age_check' | 'restricted_sale'; value: number; detail: string }[] };
  const items = (await c.query(`SELECT v.id, v.product_id, p.name || COALESCE(' ' || NULLIF((SELECT string_agg(av.value, ' / ') FROM variant_values vv
      JOIN attribute_values av ON av.id = vv.attribute_value_id WHERE vv.variant_id = v.id), ''), '') AS name, restriction_of(p.id) AS r
    FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1)`, [[...o.need.keys()]])).rows
    .map((x) => ({ id: Number(x.id), product: Number(x.product_id), name: x.name as string, r: x.r as Restriction }))
    .filter((x) => Object.keys(x.r).length);
  const t = rules.types;
  const missing: { variant_id: number; name: string; need: string[]; age?: number }[] = [];
  const guards: { action: 'age_check' | 'restricted_sale'; value: number; detail: string }[] = [];
  const now = (await c.query(`SELECT to_char(now(), 'HH24:MI') AS t`)).rows[0].t as string; // the request runs on the branch's clock
  const byProduct = new Map<number, number>();
  for (const x of items) byProduct.set(x.product, (byProduct.get(x.product) ?? 0) + o.need.get(x.id)!);
  const kept: Check[] = [];
  for (const x of items) {
    const need: string[] = [];
    if (t.hours && x.r.hours && !inWindow(now, x.r.hours)) fail(409, `${x.name} can only be sold ${x.r.hours.from}–${x.r.hours.to}`);
    if (t.qty && x.r.qty) {
      const inBill = byProduct.get(x.product)!;
      if (inBill > x.r.qty) fail(409, `At most ${x.r.qty} of ${x.name} on one bill`);
      if (rules.qty_per_day && o.customerId) {
        const today = Number((await c.query(`SELECT COALESCE(sum(l.base_quantity), 0) AS n FROM sale_lines l JOIN sales s ON s.id = l.sale_id
          JOIN variants v ON v.id = l.variant_id WHERE s.customer_id = $1 AND v.product_id = $2 AND s.voided_at IS NULL
          AND branch_day(s.created_at, s.branch_id) = current_date`, [o.customerId, x.product])).rows[0].n);
        if (today + inBill > x.r.qty) fail(409, `At most ${x.r.qty} of ${x.name} a day for this customer; ${today} already bought today`);
      }
    }
    const age = x.r.age !== undefined ? x.r.age || rules.min_age : 0;
    if (t.age && age) {
      const ok = o.checks.find((k) => k.type === 'age' && k.age >= age && (rules.once_per_bill ? true : k.variant_id === x.id));
      if (!ok) { need.push('age'); } else { kept.push(ok); guards.push({ action: 'age_check', value: 0, detail: `${x.name} · ${age}+`.slice(0, 200) }); }
    }
    if (t.rx && x.r.rx) {
      const ok = o.checks.find((k) => k.type === 'rx' && k.variant_id === x.id && (k.rx_no || k.seen));
      if (!ok || ok.type !== 'rx') need.push('rx');
      else { kept.push(ok); guards.push({ action: 'restricted_sale', value: 0, detail: `${x.name} · Rx ${ok.rx_no || 'seen'}${ok.doctor ? ` · ${ok.doctor}` : ''}${ok.patient ? ` · ${ok.patient}` : ''}`.slice(0, 200) }); }
    }
    if (t.buyer && x.r.buyer) {
      const ok = o.checks.find((k) => k.type === 'buyer');
      if (!ok || ok.type !== 'buyer') need.push('buyer');
      else { kept.push(ok); guards.push({ action: 'restricted_sale', value: 0, detail: `${x.name} · buyer ${ok.name} ${ok.phone}`.slice(0, 200) }); }
    }
    if (need.length) missing.push({ variant_id: x.id, name: x.name, need, ...(need.includes('age') ? { age } : {}) });
  }
  if (missing.length) fail(409, `Confirm before selling: ${missing.map((m) => m.name).join(', ')}`, { restricted: missing });
  // One age answer covers the bill: record it once, at the highest age asked.
  const ages = guards.filter((g) => g.action === 'age_check');
  const out = [...guards.filter((g) => g.action !== 'age_check'), ...(ages.length ? [{ action: 'age_check' as const, value: 0, detail: ages.map((g) => g.detail).join(', ').slice(0, 200) }] : [])];
  return { checks: [...new Set(kept)], guards: out };
}

export function registerRestricted(app: Express) {
  // A category's checks (cover every product below it).
  app.post('/api/categories/:id/restrictions', async (req, res) => {
    const cid = id.parse(req.params.id);
    const r = restriction.parse(req.body?.restrictions ?? {});
    const row = (await pool.query('UPDATE categories SET restrictions = $2 WHERE id = $1 RETURNING *', [cid, JSON.stringify(r)])).rows[0] ?? fail(404, 'Category not found');
    res.json(row);
  });

  // A product's own checks; null = same as its category, {} = none (an exception inside a restricted category).
  app.post('/api/products/:id/restrictions', async (req, res) => {
    const pid = id.parse(req.params.id);
    const raw = req.body?.restrictions;
    const r = raw === null ? null : restriction.parse(raw ?? {});
    const row = (await pool.query('UPDATE products SET restrictions = $2 WHERE id = $1 RETURNING id, restrictions, restriction_of(id) AS effective',
      [pid, r === null ? null : JSON.stringify(r)])).rows[0] ?? fail(404, 'Product not found');
    res.json(row);
  });

  // The cashier said No (customer too young, no prescription): the item stays off the bill; kept as proof.
  app.post('/api/restricted/refuse', async (req, res) => {
    const b = z.object({ variant_id: id, need: z.array(z.enum(['age', 'rx', 'buyer'])).min(1), reason: z.string().trim().max(200).default('') }).parse(req.body);
    await mustTill(pool);
    await tx(async (c) => {
      const t = await currentTill(c);
      if (!(await restrictedRules(c, t?.branch_id ?? null))) return;
      const v = (await c.query(`SELECT p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1`, [b.variant_id])).rows[0] ?? fail(404, 'Item not found');
      await tillGuard(c, { action: b.need.includes('age') ? 'age_refused' : 'restricted_refused', value: 0, by: preparedBy(req),
        detail: `${v.name}${b.reason ? ` · ${b.reason}` : ''}`.slice(0, 200) });
    });
    res.status(204).end();
  });
}
