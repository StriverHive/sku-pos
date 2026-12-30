// Offline till: a counter that can't reach the server keeps selling from its own copy and sends the bills later.
// A bill is saved as it was charged (price, VAT, time of sale): the customer already paid and left. What doesn't fit
// any more (stock gone, drawer already closed, price changed) is noted for the manager, never refused for it.
// Bills that can't be saved at all (an unknown item) are kept as problems, never lost.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { currentTill, mustTill } from '../core/till.js';
import { type Db, loadUnits, moveStock } from '../inventory/stock.js';
import { postDoc } from '../accounting/postings.js';
import { pointRules, pointsEarned } from '../customers/points.js';
import { methods, paymentsBody, splitPay } from './payments.js';
import { cents, fail, fmtMoney, id, money } from '../core/util.js';

const BLOCK = 500;            // numbers handed out at a time
const SILENT_AFTER = 30_000;  // ms without a ping before a counter counts as silent

export const billBody = z.object({
  v: z.literal(1),
  id: z.string().uuid(),
  no: z.string().regex(/^[A-Z0-9]+-F-\d{5}$/, 'Unknown bill number format'),
  sold_at: z.string().datetime({ offset: true }),
  till_id: id,
  prepared_by: z.string().trim().max(60).default(''),
  lines: z.array(z.object({
    variant_unit_id: id, quantity: z.coerce.number().int().positive(),
    unit_price: money, line_total: money, hand_written: z.boolean().optional(), label: z.string().trim().max(30).optional(),
  })).min(1).max(300),
  subtotal: money, discount: money.default(0), vat: money, total: money,
  payment_method: z.string().trim().max(40).default('Cash'),
  payments: paymentsBody,
  cash_received: money.optional(),
  customer_id: id.nullish(),
  checks: z.array(z.record(z.unknown())).max(20).default([]),
});
type Bill = z.infer<typeof billBody>;

/** Saves one offline bill as a sale, as it was charged. Returns the sale id and notes for the manager. */
async function saveBill(c: Db, b: Bill) {
  const notes: string[] = [];
  const till = (await c.query('SELECT * FROM tills WHERE id = $1', [b.till_id])).rows[0] ?? fail(400, `Counter ${b.till_id} is not in the system`);
  if (!till.is_active) notes.push('The counter was switched off before this bill arrived');
  if ((await c.query('SELECT 1 FROM sales WHERE invoice_no = $1', [b.no])).rowCount) fail(409, `Bill number ${b.no} is already used`);

  // The amounts must add up as charged; the counter works them out the same way the server does.
  const sum = b.lines.reduce((t, l) => t + cents(l.line_total), 0);
  if (sum !== cents(b.subtotal)) fail(400, `The lines add up to ${fmtMoney(sum / 100)}, not the subtotal ${fmtMoney(b.subtotal)}`);
  if (cents(b.subtotal) - cents(b.discount) + cents(b.vat) !== cents(b.total)) fail(400, 'Subtotal, discount and VAT do not add up to the total');
  const vatPct = (await c.query('SELECT COALESCE(b.vat_percent, s.vat_percent)::float AS p FROM shop_settings s, branches b WHERE b.id = $1', [till.branch_id])).rows[0].p;
  const vatNow = Math.round((cents(b.subtotal) - cents(b.discount)) * vatPct / 100);
  if (Math.abs(vatNow - cents(b.vat)) > 100) notes.push(`VAT charged ${fmtMoney(b.vat)}; today's rate makes it ${fmtMoney(vatNow / 100)}`);

  const units = await loadUnits(c, b.lines.map((l) => l.variant_unit_id));
  for (const l of b.lines) {
    const u = units.get(l.variant_unit_id) ?? fail(400, `An item on this bill (unit ${l.variant_unit_id}) is not in the system any more`);
    if (Math.abs(Number(u.selling_price) - l.unit_price) > 0.004) notes.push(`${u.name}: sold at ${fmtMoney(l.unit_price)}, the price is now ${fmtMoney(Number(u.selling_price))}`);
  }

  const pay = splitPay(await methods(c), cents(b.total), b);
  const customer = b.customer_id ? (await c.query('SELECT id FROM customers WHERE id = $1', [b.customer_id])).rows[0] : null;
  if (b.customer_id && !customer) notes.push('The customer on this bill is not in the system; saved without a customer');

  // The drawer that was open when the bill was made; a bill arriving after it closed is "late" (the count missed it).
  const drawer = (await c.query(`SELECT id, closed_at FROM drawer_sessions WHERE till_id = $1 AND opened_at <= $2 AND (closed_at IS NULL OR closed_at >= $2)
    ORDER BY id DESC LIMIT 1`, [till.id, b.sold_at])).rows[0];
  const late = (await c.query(`SELECT closed_at FROM drawer_sessions WHERE till_id = $1 AND opened_at <= $2 AND closed_at IS NOT NULL ORDER BY id DESC LIMIT 1`, [till.id, b.sold_at])).rows[0];
  const cashIn = pay.parts.filter((p) => p.m.kind === 'cash').reduce((t, p) => t + p.amount, 0);
  if (!drawer && !late) notes.push('No drawer was open on this counter at the time of the sale');
  else if (late && (!drawer || drawer.closed_at)) notes.push(`Late bill: the drawer was closed at ${new Date(late.closed_at).toLocaleString('en-GB')}; its count did not include ${fmtMoney(cashIn / 100)} cash`);

  const by = b.prepared_by;
  const s = (await c.query(
    `INSERT INTO sales (invoice_no, prepared_by, subtotal, discount, vat, total, credit, payment_method, cash_received, change_due, customer_id, on_credit, till_id, branch_id, created_at, bill_id, offline)
     VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8 / 100.0, $9 / 100.0, $10, 0, $11, $12, $13, $14, true) RETURNING *`,
    [b.no, by, b.subtotal, b.discount, b.vat, b.total, pay.name, pay.cashIn, pay.change, customer?.id ?? null, till.id, till.branch_id, b.sold_at, b.id])).rows[0];
  for (const p of pay.parts) await c.query('INSERT INTO sale_payments (sale_id, method_id, amount, reference) VALUES ($1, $2, $3 / 100.0, $4)', [s.id, p.m.id, p.amount, p.reference]);
  if (b.checks.length) await c.query('UPDATE sales SET checks = $2 WHERE id = $1', [s.id, JSON.stringify(b.checks)]);

  // Stock from the counter's own store. Less there than was sold: take what is there, list the rest.
  const doc = { type: 'sale', id: s.id, no: b.no };
  for (const l of b.lines) {
    const u = units.get(l.variant_unit_id)!;
    const base = l.quantity * u.quantity;
    const have = Number((await c.query('SELECT quantity FROM stock_levels WHERE variant_id = $1 AND warehouse_id = $2 FOR UPDATE', [u.variant_id, till.warehouse_id])).rows[0]?.quantity ?? 0);
    const take = Math.min(have, base);
    const after = take > 0 ? await moveStock(c, { variantId: u.variant_id, change: -take, reason: 'sale', doc, by, warehouseId: till.warehouse_id, expired: 'last' }) : null;
    if (take < base) {
      await c.query('INSERT INTO stock_shortfalls (variant_id, warehouse_id, quantity, sale_id) VALUES ($1, $2, $3, $4)', [u.variant_id, till.warehouse_id, base - take, s.id]);
      notes.push(`${u.name}: sold ${base}, only ${take} in stock`);
    }
    const cost = after?.cost_price ?? (await c.query('SELECT cost_price FROM variants WHERE id = $1', [u.variant_id])).rows[0].cost_price;
    const line = (await c.query(`INSERT INTO sale_lines (sale_id, variant_unit_id, variant_id, quantity, base_quantity, unit_price, line_total, cost_price, discount, hand_written, label_code)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10) RETURNING id`,
      [s.id, l.variant_unit_id, u.variant_id, l.quantity, base, l.unit_price, l.line_total, cost, l.hand_written ?? false, l.label ?? null])).rows[0];
    for (const p of after?.parts ?? []) if (p.batch_id)
      await c.query('INSERT INTO sale_line_batches (sale_line_id, batch_id, quantity) VALUES ($1, $2, $3)', [line.id, p.batch_id, -p.change]);
  }

  if (customer) {
    const rules = await pointRules(c);
    const earned = await pointsEarned(c, rules, { lines: b.lines.map((l) => ({ variant_id: units.get(l.variant_unit_id)!.variant_id, paisa: cents(l.line_total) })),
      subtotal: cents(b.subtotal), discount: cents(b.discount), total: cents(b.total), notEarning: 0 });
    if (earned) await c.query('UPDATE sales SET points_earned = $2, point_value = $3 WHERE id = $1', [s.id, earned, rules.value]);
  }
  // guard off: the drawer rule was met when the bill was made (or the note above says why not).
  await postDoc(c, 'sale', s.id, { by, guard: false });
  return { sale_id: Number(s.id), notes };
}

export type BillResult = { id: string; status: 'accepted' | 'problem' | 'handled' | 'invalid'; sale_id?: number | null; problem?: string; notes?: string[] };

/** One bill, safe to send any number of times. */
export async function receiveBill(raw: unknown): Promise<BillResult> {
  const rid = typeof (raw as { id?: unknown })?.id === 'string' ? (raw as { id: string }).id : '';
  const parsed = billBody.safeParse(raw);
  if (!z.string().uuid().safeParse(rid).success) return { id: rid, status: 'invalid', problem: 'The bill has no id' };
  const seen = async () => (await pool.query('SELECT status, sale_id, problem, notes FROM offline_bills WHERE id = $1', [rid])).rows[0];
  const was = await seen();
  if (was) return { id: rid, status: was.status, sale_id: was.sale_id, problem: was.problem, notes: was.notes };
  // Already saved online (the answer was lost on the way back): the same id is on the sale.
  const online = (await pool.query('SELECT id FROM sales WHERE bill_id = $1', [rid])).rows[0];
  if (online) return { id: rid, status: 'accepted', sale_id: Number(online.id), notes: [] };
  const p = raw as Partial<Bill>;
  const keepProblem = async (problem: string) => {
    await pool.query(`INSERT INTO offline_bills (id, till_id, bill_no, sold_at, total, payload, status, problem) VALUES ($1, $2, $3, $4, $5, $6, 'problem', $7) ON CONFLICT (id) DO NOTHING`,
      [rid, Number.isInteger(p.till_id) ? p.till_id : null, String(p.no ?? '?').slice(0, 30), z.string().datetime({ offset: true }).safeParse(p.sold_at).success ? p.sold_at : null,
        typeof p.total === 'number' ? p.total : null, JSON.stringify(raw), problem.slice(0, 500)]).catch(() => {});
    const r = await seen();
    return { id: rid, status: (r?.status ?? 'problem') as BillResult['status'], sale_id: r?.sale_id ?? null, problem: r?.problem ?? problem, notes: r?.notes ?? [] };
  };
  if (!parsed.success) return keepProblem(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  try {
    return await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [rid]);
      if ((await c.query('SELECT 1 FROM offline_bills WHERE id = $1', [rid])).rowCount) return null;
      const r = await saveBill(c, parsed.data);
      await c.query(`INSERT INTO offline_bills (id, till_id, bill_no, sold_at, total, payload, status, sale_id, notes) VALUES ($1, $2, $3, $4, $5, $6, 'accepted', $7, $8)`,
        [rid, parsed.data.till_id, parsed.data.no, parsed.data.sold_at, parsed.data.total, JSON.stringify(raw), r.sale_id, JSON.stringify(r.notes)]);
      return { id: rid, status: 'accepted' as const, sale_id: r.sale_id, notes: r.notes };
    }) ?? { id: rid, ...(await seen()) };
  } catch (e) {
    return keepProblem((e as Error).message);
  }
}

export function registerOffline(app: Express) {
  // The till's heartbeat: the server's clock, and the counter's waiting bills. A long gap is logged as silence.
  app.get('/api/ping', async (req, res) => {
    const t = await currentTill(pool).catch(() => null);
    if (t) {
      const waiting = Math.max(0, Math.min(100000, Number(req.query.waiting) || 0));
      const prev = (await pool.query('UPDATE tills SET last_seen_at = now(), offline_waiting = $2 WHERE id = $1 RETURNING (SELECT last_seen_at FROM tills WHERE id = $1) AS was', [t.id, waiting])).rows[0];
      const was = prev?.was ? new Date(prev.was) : null;
      if (was && Date.now() - was.getTime() > SILENT_AFTER)
        await pool.query(`INSERT INTO till_silences (till_id, from_at, to_at, others_seen)
          VALUES ($1, $2, now(), EXISTS (SELECT 1 FROM tills o WHERE o.id <> $1 AND o.last_seen_at > $2 + interval '30 seconds'))`, [t.id, was]);
    }
    res.json({ now: new Date().toISOString() });
  });

  // A block of numbers for this counter and device to use offline.
  app.post('/api/offline/block', async (req, res) => {
    const b = z.object({ device: z.string().regex(/^[A-Z]{2}$/) }).parse(req.body);
    const out = await tx(async (c) => {
      const t = await mustTill(c);
      const prefix = `${t.branch_code}${t.code}${b.device}-F`;
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [prefix]);
      const last = Number((await c.query('SELECT COALESCE(max(last_no), 0) AS n FROM offline_blocks WHERE prefix = $1', [prefix])).rows[0].n);
      if (last + BLOCK > 99999) fail(409, 'This device used all its offline numbers; reset the device tag');
      return (await c.query('INSERT INTO offline_blocks (till_id, device, prefix, first_no, last_no) VALUES ($1, $2, $3, $4, $5) RETURNING prefix, first_no, last_no',
        [t.id, b.device, prefix, last + 1, last + BLOCK])).rows[0];
    });
    res.status(201).json(out);
  });

  // Bills sent by a counter (or loaded from a saved file), oldest first. Each is answered on its own.
  app.post('/api/offline/sales', async (req, res) => {
    const b = z.object({ bills: z.array(z.unknown()).min(1).max(50) }).parse(req.body);
    const out: BillResult[] = [];
    for (const raw of b.bills) out.push(await receiveBill(raw));
    res.json(out);
  });

  app.get('/api/offline/bills', async (req, res) => {
    const status = z.enum(['problem', 'accepted', 'all']).default('problem').parse(req.query.status);
    res.json((await pool.query(`SELECT o.id, o.bill_no, o.sold_at, o.total, o.status, o.problem, o.notes, o.received_at, o.sale_id, t.name AS till
      FROM offline_bills o LEFT JOIN tills t ON t.id = o.till_id WHERE $1 = 'all' OR o.status = $1 OR ($1 = 'accepted' AND jsonb_array_length(o.notes) > 0)
      ORDER BY o.received_at DESC LIMIT 200`, [status])).rows);
  });
}
