// Offline till: a counter that can't reach the server keeps selling from its own copy and sends the bills later.
// A bill is saved as it was charged (price, VAT, time of sale): the customer already paid and left. What doesn't fit
// any more (stock gone, drawer already closed, price changed) is noted for the manager, never refused for it.
// Bills that can't be saved at all (an unknown item) are kept as problems, never lost.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { currentTill, mustTill } from '../core/till.js';
import { type Db, loadUnits, moveStock, preparedBy } from '../inventory/stock.js';
import { postDoc } from '../accounting/postings.js';
import { pointRules, pointsEarned } from '../customers/points.js';
import { methods, paymentsBody, splitPay } from './payments.js';
import { cents, fail, fmtMoney, id, money } from '../core/util.js';

const BLOCK = 500;            // numbers handed out at a time
const SILENT_AFTER = 30_000;  // ms without a ping before a counter counts as silent

export const billBody = z.object({
  v: z.literal(1),
  id: z.string().uuid(),
  no: z.string().regex(/^[A-Z0-9]+-[FP]-\d{5}$/, 'Unknown bill number format'),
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
  customer_phone: z.string().trim().max(20).optional(), // typed offline for points; matched when the bill arrives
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
  const customer = b.customer_id ? (await c.query('SELECT id FROM customers WHERE id = $1', [b.customer_id])).rows[0]
    : b.customer_phone ? (await c.query(`SELECT id FROM customers WHERE regexp_replace(phone, '\\D', '', 'g') = regexp_replace($1, '\\D', '', 'g') LIMIT 1`, [b.customer_phone])).rows[0] : null;
  if (b.customer_id && !customer) notes.push('The customer on this bill is not in the system; saved without a customer');
  if (!b.customer_id && b.customer_phone && !customer) notes.push(`No customer has the phone ${b.customer_phone}; no points given`);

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
  const p = raw as Partial<Bill>;
  if (online) {
    // Its offline number is spent (so it isn't shown as missing), on the sale already saved.
    if (parsed.success) await pool.query(`INSERT INTO offline_bills (id, till_id, bill_no, sold_at, total, payload, status, sale_id, handled_at) VALUES ($1, $2, $3, $4, $5, $6, 'accepted', $7, now()) ON CONFLICT (id) DO NOTHING`,
      [rid, parsed.data.till_id, parsed.data.no, parsed.data.sold_at, parsed.data.total, JSON.stringify(raw), online.id]);
    return { id: rid, status: 'accepted', sale_id: Number(online.id), notes: [] };
  }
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

  // The manager's review: what needs a look, numbers that never arrived, stock sold that wasn't there, quiet counters.
  app.get('/api/offline/overview', async (_req, res) => {
    const q = async (sql: string) => (await pool.query(sql)).rows;
    const [bills, shortfalls, gaps, silences, waiting] = await Promise.all([
      q(`SELECT o.id, o.bill_no, o.sold_at, o.total, o.status, o.problem, o.notes, o.received_at, o.sale_id, s.invoice_no, t.name AS till
         FROM offline_bills o LEFT JOIN tills t ON t.id = o.till_id LEFT JOIN sales s ON s.id = o.sale_id
         WHERE o.status = 'problem' OR (o.status = 'accepted' AND jsonb_array_length(o.notes) > 0 AND o.handled_at IS NULL)
         ORDER BY o.status DESC, o.sold_at NULLS FIRST LIMIT 300`),
      q(`SELECT f.id, f.quantity, f.created_at, p.name AS product, v.sku, w.name AS store, s.invoice_no
         FROM stock_shortfalls f JOIN variants v ON v.id = f.variant_id JOIN products p ON p.id = v.product_id
         JOIN warehouses w ON w.id = f.warehouse_id LEFT JOIN sales s ON s.id = f.sale_id WHERE f.resolved_at IS NULL ORDER BY f.id LIMIT 300`),
      // ponytail: gaps only below the highest number received per prefix; numbers after it may still be on the counter.
      q(`WITH got AS (SELECT split_part(bill_no, '-F-', 1) || '-F' AS prefix, split_part(bill_no, '-F-', 2)::int AS n FROM offline_bills WHERE bill_no ~ '-F-[0-9]{5}$'),
         top AS (SELECT prefix, max(n) AS m FROM got GROUP BY prefix)
         SELECT b.prefix, s.n, t.name AS till FROM offline_blocks b JOIN top USING (prefix) JOIN tills t ON t.id = b.till_id,
           generate_series(b.first_no, least(b.last_no, top.m)) s(n)
         WHERE NOT EXISTS (SELECT 1 FROM got g WHERE g.prefix = b.prefix AND g.n = s.n)
           AND NOT EXISTS (SELECT 1 FROM offline_lost_numbers l WHERE l.prefix = b.prefix AND l.n = s.n)
         ORDER BY 1, 2 LIMIT 500`),
      q(`SELECT s.from_at, s.to_at, s.others_seen, t.name AS till,
           (SELECT count(*)::int FROM offline_bills o WHERE o.till_id = s.till_id AND o.sold_at BETWEEN s.from_at AND s.to_at) AS bills
         FROM till_silences s JOIN tills t ON t.id = s.till_id WHERE s.to_at > now() - interval '30 days' ORDER BY s.from_at DESC LIMIT 200`),
      q(`SELECT name AS till, offline_waiting AS waiting, last_seen_at FROM tills WHERE offline_waiting > 0 ORDER BY name`),
    ]);
    res.json({ bills, shortfalls, gaps: gaps.map((g) => ({ ...g, no: `${g.prefix}-${String(g.n).padStart(5, '0')}` })), silences, waiting });
  });

  // A bill with a problem: try again (after fixing what was wrong, e.g. the item was made inactive), or close it by hand.
  app.post('/api/offline/bills/:id/:act', async (req, res) => {
    if (!['retry', 'handled'].includes(req.params.act)) fail(404, 'Unknown action');
    if (!z.string().uuid().safeParse(req.params.id).success) fail(404, 'No such offline bill');
    const b = z.object({ note: z.string().trim().max(300).default('') }).parse(req.body ?? {});
    const row = (await pool.query('SELECT status, payload FROM offline_bills WHERE id = $1', [req.params.id])).rows[0] ?? fail(404, 'No such offline bill');
    if (req.params.act === 'retry') {
      if (row.status !== 'problem') fail(409, 'Only a bill with a problem can be tried again');
      await pool.query(`DELETE FROM offline_bills WHERE id = $1 AND status = 'problem'`, [req.params.id]);
      return res.json(await receiveBill(row.payload));
    }
    if (row.status === 'problem' && b.note.length < 3) fail(400, 'Write what was done with this bill (e.g. refunded, entered by hand)');
    await pool.query(`UPDATE offline_bills SET status = CASE WHEN status = 'problem' THEN 'handled' ELSE status END, handled_by = $2, handled_at = now(),
      notes = CASE WHEN $3 = '' THEN notes ELSE notes || to_jsonb($3::text) END WHERE id = $1`, [req.params.id, preparedBy(req), b.note]);
    res.json({ ok: true });
  });

  // Short stock found by a count or a delivery: the line is closed.
  app.post('/api/offline/shortfalls/:id/resolve', async (req, res) => {
    const r = await pool.query('UPDATE stock_shortfalls SET resolved_at = now(), resolved_by = $2 WHERE id = $1 AND resolved_at IS NULL', [Number(req.params.id), preparedBy(req)]);
    if (!r.rowCount) fail(404, 'Already closed');
    res.json({ ok: true });
  });

  // Missing numbers that will never come (counter broken, bills lost): written off with a reason.
  app.post('/api/offline/lost', async (req, res) => {
    const b = z.object({ numbers: z.array(z.string().regex(/^[A-Z0-9]+-F-\d{5}$/)).min(1).max(500), reason: z.string().trim().min(3).max(300) }).parse(req.body);
    const by = preparedBy(req);
    for (const no of b.numbers) {
      const [prefix, n] = [no.slice(0, -6), Number(no.slice(-5))];
      if ((await pool.query('SELECT 1 FROM offline_bills WHERE bill_no = $1', [no])).rowCount) fail(409, `${no} already reached the server`);
      await pool.query('INSERT INTO offline_lost_numbers (prefix, n, reason, by_name) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [prefix, n, b.reason, by]);
    }
    res.json({ ok: true });
  });

  // A paper bill written while the till was down, typed in later. Saved like an offline bill (same checks, same notes),
  // with its own number series per counter (…PB-P-00001) and the paper's number in the notes.
  app.post('/api/offline/paper', async (req, res) => {
    const b = z.object({ bill: z.record(z.unknown()), paper_no: z.string().trim().min(1).max(30) }).parse(req.body);
    const tid = Number(b.bill.till_id);
    const t = (await pool.query(`SELECT t.code, br.code AS branch_code, COALESCE(br.vat_percent, s.vat_percent)::float AS vat FROM tills t JOIN branches br ON br.id = t.branch_id, shop_settings s
      WHERE t.id = $1`, [tid])).rows[0] ?? fail(400, 'Choose the counter the paper bill was written at');
    // Totals from the lines and the counter's VAT rate, the same way the till adds them up.
    const lines = Array.isArray(b.bill.lines) ? b.bill.lines as { line_total?: unknown }[] : [];
    const subC = lines.reduce((x, l) => x + Math.round(Number(l.line_total) * 100), 0), vatC = Math.round(subC * t.vat / 100);
    const prefix = `${t.branch_code}${t.code}PB-P`;
    const id = typeof b.bill.id === 'string' ? b.bill.id : '';
    const out = await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [prefix]);
      const was = (await c.query('SELECT bill_no FROM offline_bills WHERE id = $1', [id])).rows[0];
      const n = Number((await c.query(`SELECT COALESCE(max(split_part(bill_no, '-P-', 2)::int), 0) + 1 AS n FROM offline_bills WHERE bill_no LIKE $1 || '-%'`, [prefix])).rows[0].n);
      return was?.bill_no ?? `${prefix}-${String(n).padStart(5, '0')}`;
    });
    const r = await receiveBill({ ...b.bill, v: 1, no: out, subtotal: subC / 100, discount: 0, vat: vatC / 100, total: (subC + vatC) / 100,
      cash_received: Array.isArray(b.bill.payments) ? undefined : (subC + vatC) / 100, // paper bills record what was paid, not what was handed over
      payments: Array.isArray(b.bill.payments) ? b.bill.payments.map((p) => ({ ...(p as object), amount: (subC + vatC) / 100 })) : undefined, prepared_by: b.bill.prepared_by || preparedBy(req) });
    // ponytail: number taken before saving, so two people typing paper bills at the same moment could share one; one manager does this.
    // The paper note alone doesn't need a second look: such a bill is marked checked.
    await pool.query(`UPDATE offline_bills SET notes = notes || to_jsonb($2::text),
      handled_at = CASE WHEN status = 'accepted' AND jsonb_array_length(notes) = 0 THEN now() ELSE handled_at END
      WHERE id = $1 AND NOT notes @> to_jsonb(ARRAY[$2::text])`,
      [id, `Paper bill ${b.paper_no}, typed in by ${preparedBy(req) || 'someone'}`]);
    res.json({ ...r, no: out });
  });
}
