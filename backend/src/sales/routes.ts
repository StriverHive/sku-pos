// Sales engine routes: the till (creating a sale), sales history, returns and exchanges, and the dashboard.
import { variantSelect } from '../catalog/routes.js';
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx, shopToday } from '../core/db.js';
import { currentTill, mustTill, series } from '../core/till.js';
import { type Db, defaultWarehouse, loadUnits, moveStock, nextNo, preparedBy, reverseDoc } from '../inventory/stock.js';
import { EXPIRY_SELECT } from '../inventory/batches.js';
import { checkKisti, kistiBody, saveKisti } from '../customers/kisti.js';
import { priceCart } from '../offers/engine.js';
import { checkVoidPoints, pointBalance, pointRules, pointsEarned, pointsOnReturn, usePoints } from '../customers/points.js';
import { customerBalance } from '../accounting/engine.js';
import { postDoc, voidDoc } from '../accounting/postings.js';
import { methodOf, methods, paymentsBody, refsUnused, splitPay } from './payments.js';
import { paymentRules } from '../settings/features.js';
import { checkRestricted, checksBody } from './restricted.js';
import { approval, bigDiscount, guardRules, tillGuard, type Action } from './guard.js';
import { checkScaleLines, sellLabels } from './scale.js';
import { basketForSale, payBasket } from '../shop/baskets.js';
import { cents, fail, fmtMoney, id, money, pageOf, sendPage } from '../core/util.js';
// hand_written / label: items sold by measure (weighing scale); label = the scanned scale sticker.
const lines = z.array(z.object({ variant_unit_id: id, quantity: z.coerce.number().int().positive(),
  hand_written: z.boolean().optional(), label: z.string().trim().max(30).optional(), sticker_price: z.boolean().optional() })).min(1);
const saleBody = z.object({
  lines,
  discount: money.default(0),
  payment_method: z.string().trim().max(40).default('Cash'), // one method by name; or payments for a split bill
  payments: paymentsBody,                        // split payment: up to 4 parts, cash parts may be more (change)
  cash_received: money.optional(),
  confirm_expired: z.boolean().default(false), // the cashier said yes to selling expired goods (Warn rule only)
  customer_id: id.nullish(),
  on_credit: money.default(0),                  // part of the bill the customer owes (baki)
  confirm_credit: z.boolean().default(false),   // the cashier said yes to going over the credit limit (Warn rule only)
  points_used: z.coerce.number().int().min(0).default(0), // loyalty points spent as money off
  kisti: kistiBody.optional(),                  // installments: on_credit is the part paid monthly
  promo_code: z.string().trim().max(30).optional(), // offers engine: shared or personal promo code
  approval,                                     // manager PIN for a big discount, credit over the limit or expired goods
  checks: checksBody,                           // restricted items: age, prescription, buyer, as the till confirmed them
  basket_id: id.optional(),                     // Scan as you shop: the basket this bill pays (its check must be finished)
  bill_id: z.string().uuid().optional(),        // the counter's own id for this bill: a resend (or the same bill sent offline later) never makes two
});

// creditCents: value of goods returned in an exchange, taken off what the customer must pay now.
async function createSale(c: Db, b: z.infer<typeof saleBody>, by: string, creditCents = 0) {
  const units = await loadUnits(c, b.lines.map((l) => l.variant_unit_id));
  let subtotal = 0;
  const scale = await checkScaleLines(c, b.lines, units); // weighed items: stickers read again, hand-written weights checked
  const priced = b.lines.map((l0, i) => {
    const u = units.get(l0.variant_unit_id) ?? fail(400, `Unknown unit ${l0.variant_unit_id}`);
    const sc = scale.lines[i], l = { ...l0, quantity: sc.quantity };
    subtotal += sc.line;
    return { ...l, u, base: l.quantity * u.quantity, line: sc.line, hand: sc.hand, label: sc.label };
  });
  // Offers (item offers, bill offers, personal discount, promo code), then the cashier's own discount.
  // Offer limits (pieces in total, code uses, per customer) count earlier bills, so bills that may use offers take turns:
  // a second till waits here until the first bill is saved, then sees its pieces. Plain bills never wait (no offers running).
  // ponytail: one shop-wide lock, per-offer locks if many tills queue up at once.
  if ((await c.query('SELECT 1 FROM offers WHERE stopped_at IS NULL AND current_date BETWEEN starts_on AND ends_on LIMIT 1')).rowCount)
    await c.query("SELECT pg_advisory_xact_lock(hashtext('sku-pos:offers'))");
  const offer = await priceCart(c, priced.map((l) => ({ variant_id: l.u.variant_id, line: l.line, base: l.base, per: l.u.per })), { customerId: b.customer_id ?? null, code: b.promo_code });
  const manual = cents(b.discount);
  if (manual > 0 && offer.total > 0 && !(await c.query('SELECT manual_with_offers FROM shop_settings')).rows[0].manual_with_offers)
    fail(400, 'This bill already has an offer; a discount on top is not allowed (Setup → Rules → Offers)');
  const discount = offer.total + manual;
  // Manager approval at the till (Setup → Rules): checked once the bill has its number, below.
  const guards: { action: Action; value: number; detail: string }[] = [];
  if (bigDiscount(await guardRules(c), manual, subtotal)) guards.push({ action: 'discount', value: manual / 100, detail: `${fmtMoney(manual / 100)} off ${fmtMoney(subtotal / 100)}` });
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
  const till = await mustTill(c);
  if (b.basket_id) await basketForSale(c, b.basket_id, till.id);
  // The counter's branch may charge its own VAT rate (Setup → Branches & counters); else the shop's.
  const { vat_percent: vatPct, expired_sale_rule: rule } = (await c.query(`SELECT COALESCE(b.vat_percent, s.vat_percent)::float AS vat_percent, s.expired_sale_rule
    FROM shop_settings s, branches b WHERE b.id = $1`, [till.branch_id])).rows[0];
  // Batch-tracked items: is there enough stock that has not expired?
  const need = new Map<number, number>();
  for (const l of priced) need.set(l.u.variant_id, (need.get(l.u.variant_id) ?? 0) + l.base);
  const short = (await c.query(`SELECT v.id, v.sku, p.name, COALESCE(sum(b.quantity) FILTER (WHERE b.expiry_date IS NULL OR b.expiry_date >= current_date), 0)::int AS good,
      COALESCE(sum(b.quantity) FILTER (WHERE b.expiry_date < current_date), 0)::int AS expired
    FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN batches b ON b.variant_id = v.id AND b.quantity > 0 AND b.warehouse_id = $2
    WHERE v.id = ANY($1) AND p.track_batch GROUP BY v.id, p.name`, [[...need.keys()], await defaultWarehouse(c)])).rows
    .filter((r) => r.good < need.get(r.id)! && r.expired > 0).map((r) => ({ ...r, need: need.get(r.id) }));
  if (short.length && rule === 'block')
    fail(409, `Expired: ${short.map((s) => `${s.name} (${s.good} good, ${s.expired} expired)`).join(', ')}. Take the expired items off the shelf`, { expired: short });
  if (short.length && !b.confirm_expired)
    fail(409, `Some of these are past their expiry date: ${short.map((s) => s.name).join(', ')}. Sell anyway?`, { expired: short, confirm: true });
  const expiredMode = short.length ? 'last' as const : 'block' as const;
  if (short.length) guards.push({ action: 'expired', value: 0, detail: short.map((s) => s.name).join(', ') });
  guards.push(...scale.guards);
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
      guards.push({ action: 'credit_over', value: (owes + onCredit - limit) / 100, detail: `${customer.name}: ${msg.split('; ')[1]}` });
    }
  }
  const restricted = await checkRestricted(c, { need, checks: b.checks, customerId: customer?.id ?? null, branchId: till.branch_id });
  guards.push(...restricted.guards);
  const rules = await pointRules(c);
  const pointsPaid = await usePoints(c, rules, customer?.id ?? null, b.points_used, total - credit - onCredit);
  const due = total - credit - onCredit - pointsPaid;
  const kisti = b.kisti ? await checkKisti(c, b.kisti, { customer, variantIds: priced.map((l) => l.u.variant_id), total: total - credit, rest: onCredit,
    today: (await c.query('SELECT current_date::text AS d')).rows[0].d }) : null;
  const pay = splitPay(await methods(c), due, b);
  const change = pay.change;
  const no = await nextNo(c, await series(c, 'INV', till));
  const s = (await c.query(
    `INSERT INTO sales (invoice_no, prepared_by, subtotal, discount, vat, total, credit, payment_method, cash_received, change_due, customer_id, on_credit, till_id, branch_id)
     VALUES ($9, $10, $1/100.0, $2/100.0, $7/100.0, $3/100.0, $8/100.0, $4, $5/100.0, $6/100.0, $11, $12/100.0, $13, $14) RETURNING *`,
    [subtotal, discount, total, pay.name, pay.cashIn, change, vat, credit, no, by, customer?.id ?? null, onCredit, till.id, till.branch_id])).rows[0];
  if (b.bill_id) await c.query('UPDATE sales SET bill_id = $2 WHERE id = $1', [s.id, b.bill_id]);
  const pr = await paymentRules(c); // Setup → Features → Customer payments: one reference used once; mobile payments to check
  if (pr?.unique_ref) await refsUnused(c, pay.parts.map((p) => ({ kind: p.m.kind, reference: p.reference })));
  for (const p of pay.parts) await c.query('INSERT INTO sale_payments (sale_id, method_id, amount, reference, check_status) VALUES ($1, $2, $3 / 100.0, $4, $5)',
    [s.id, p.m.id, p.amount, p.reference, pr?.check_mobile && p.m.kind === 'mobile' ? 'pending' : null]);
  if (restricted.checks.length) await c.query('UPDATE sales SET checks = $2 WHERE id = $1', [s.id, JSON.stringify(restricted.checks)]);
  for (const g of guards) await tillGuard(c, { ...g, by, doc: { type: 'sale', id: s.id, no }, approval: b.approval });
  // Same variant on two lines (bottle + carton) is summed by sequential updates in one transaction.
  for (const [i, l] of priced.entries()) {
    const after = await moveStock(c, { variantId: l.u.variant_id, change: -l.base, reason: 'sale', doc: { type: 'sale', id: s.id, no }, by, expired: expiredMode });
    const line = (await c.query(
      `INSERT INTO sale_lines (sale_id, variant_unit_id, variant_id, quantity, base_quantity, unit_price, line_total, cost_price, discount, offer_label, hand_written, label_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7/100.0, $8, $9/100.0, $10, $11, $12) RETURNING id`,
      [s.id, l.variant_unit_id, l.u.variant_id, l.quantity, l.base, l.u.selling_price, l.line, after.cost_price, offer.lines[i].discount + manualParts[i], offer.lines[i].label,
        l.hand, l.label])).rows[0];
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
  await sellLabels(c, s.id, scale.lines.flatMap((x) => x.label_id ? [x.label_id] : []));
  if (b.basket_id) await payBasket(c, b.basket_id, s.id, by);
  await postDoc(c, 'sale', s.id, { by });
  return { sale: s, leftover: creditCents - credit };
}

const salesSelect = `
  SELECT s.*, (SELECT json_build_object('name', b.name, 'receipt_name', b.receipt_name, 'address', b.address, 'phone', b.phone,
      'receipt_footer', b.receipt_footer, 'vat_reg', b.vat_reg, 'tz', b.tz) FROM branches b WHERE b.id = s.branch_id) AS branch,
    (SELECT name FROM tills t WHERE t.id = s.till_id) AS till,
    (SELECT json_agg(json_build_object('method', m.name, 'kind', m.kind, 'amount', p.amount, 'reference', p.reference) ORDER BY p.id)
       FROM sale_payments p JOIN payment_methods m ON m.id = p.method_id WHERE p.sale_id = s.id) AS payments,
    json_agg(json_build_object('sku', v.sku, 'name', p.name, 'options',
           COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv
             JOIN attribute_values av ON av.id = vv.attribute_value_id JOIN attributes a ON a.id = vv.attribute_id
             WHERE vv.variant_id = v.id), ''),
           'id', l.id, 'unit', u.name, 'quantity', l.quantity, 'unit_price', l.unit_price, 'line_total', l.line_total, 'hand_written', l.hand_written,
           'measure', (SELECT json_build_object('code', mu.code, 'size', mu.size::float) FROM units mu WHERE mu.id = p.measure_unit_id AND l.base_quantity = l.quantity),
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

export function registerSales(app: Express) {
  app.post('/api/sales', async (req, res) => {
    const b = saleBody.parse(req.body);
    const again = b.bill_id ? (await pool.query('SELECT id FROM sales WHERE bill_id = $1', [b.bill_id])).rows[0] : null;
    if (again) { res.status(201).json(await saleById(again.id)); return; }
    const { sale } = await tx((c) => createSale(c, b, preparedBy(req)));
    res.status(201).json({ ...(await saleById(sale.id)), points_balance: sale.customer_id ? await pointBalance(pool, sale.customer_id) : null });
  });
  // Accepts the full number (INV-2026-00123) or just the digits (123 = this year's 123rd bill).
  app.get('/api/sales/find/:no', async (req, res) => {
    const raw = req.params.no.trim().toUpperCase();
    // Just the number: this counter's series (INV-M1-2026-00042).
    const t = await currentTill(pool);
    const digits = /^\d+$/.test(raw) && t ? `${await series(pool, 'INV', t)}-${shopToday().slice(0, 4)}-${raw.padStart(5, '0')}` : raw;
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
      refund_method: z.union([z.string().trim().max(40), id]).default('Cash'), // a method's name or id
      exchange: saleBody.optional(),
      approval,                                   // manager PIN for a big refund (Setup → Rules)
    }).parse(req.body);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      // Lock the sale so two returns of the same bill can't both pass the quantity check.
      const sale = (await c.query('SELECT * FROM sales WHERE id = $1 FOR UPDATE', [b.sale_id])).rows[0] ?? fail(404, 'Sale not found');
      if (sale.voided_at) fail(409, 'That sale was cancelled');
      // Returns at another counter or branch follow the returns_at choice (Setup → Foundation).
      const till = await mustTill(c);
      const { returns_at: at } = (await c.query('SELECT returns_at FROM shop_settings')).rows[0];
      if (at === 'till' && sale.till_id && sale.till_id !== till.id) fail(409, 'This bill was sold at another counter. Take the return there');
      if (at === 'branch' && sale.branch_id && sale.branch_id !== till.branch_id) fail(409, 'This bill was sold at another branch. Take the return there');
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
      const back = methodOf(await methods(c), b.refund_method);
      const no = await nextNo(c, await series(c, 'RET', till));
      const r = (await c.query(
        `INSERT INTO returns (return_no, prepared_by, sale_id, exchange_sale_id, amount, refund_amount, refund_method, reason, customer_credit, till_id, branch_id, refund_method_id)
         VALUES ($7, $8, $1, $2, $3/100.0, $4/100.0, $5, $6, $9/100.0, $10, $11, $12) RETURNING *`,
        [b.sale_id, ex?.sale.id ?? null, amount, refund, back.name, b.reason, no, by, owed, till.id, till.branch_id, back.id])).rows[0];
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
          if (l.restock) await moveStock(c, { variantId: l.s.variant_id, change: n, reason: 'return', doc: { type: 'return', id: r.id, no }, unitCost: l.s.cost_price, batchId: p.batch_id, warehouseId: till.warehouse_id, by });
        }
        if (left && l.restock) await moveStock(c, { variantId: l.s.variant_id, change: left, reason: 'return', doc: { type: 'return', id: r.id, no }, unitCost: l.s.cost_price, warehouseId: till.warehouse_id, by });
      }
      // Manager approval at the till: money going out of the drawer follows the refund rule; a small refund, or one that
      // only lowers what the customer owes, is just recorded. An even exchange is free.
      if (refund > 0 || owed > 0) {
        const { refund_tk: upTo } = await guardRules(c);
        await tillGuard(c, { action: 'refund', value: (refund + owed) / 100, by, doc: { type: 'return', id: r.id, no },
          detail: `${rows.length} item${rows.length > 1 ? 's' : ''} of ${sale.invoice_no}${refund ? `, ${fmtMoney(refund / 100)} ${back.name}` : ''}${owed ? `, ${fmtMoney(owed / 100)} off what is owed` : ''}${b.reason ? ` · ${b.reason}` : ''}`,
          approval: b.approval ?? b.exchange?.approval, atMost: !refund || (upTo !== null && refund <= cents(upTo)) ? 'record' : undefined });
      }
      await postDoc(c, 'return', r.id, { by });
      return { r, exId: ex?.sale.id };
    });
    res.status(201).json({ return: { ...out.r, sale_no: (await saleById(b.sale_id)).invoice_no }, exchange_sale: out.exId ? await saleById(out.exId) : null });
  });

  app.get('/api/sales', async (req, res) => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().parse(req.query.date);
    const cust = id.optional().parse(req.query.customer_id);
    const pg = pageOf(req.query, 300);
    sendPage(res, (await pool.query(`SELECT x.*, count(*) OVER () AS total_rows FROM (${salesSelect}
      WHERE ($1::date IS NULL OR branch_day(s.created_at, s.branch_id) = $1::date) AND ($2::bigint IS NULL OR s.customer_id = $2) GROUP BY s.id) x
      ORDER BY x.id DESC LIMIT $3 OFFSET $4`, [day ?? null, cust ?? null, pg.limit, pg.offset])).rows);
  });

  app.post('/api/sales/:id/void', async (req, res) => {
    const sid = id.parse(req.params.id);
    const by = preparedBy(req);
    const ok = z.object({ approval }).parse(req.body ?? {});
    await tx(async (c) => {
      if ((await c.query('SELECT 1 FROM returns WHERE sale_id = $1 OR exchange_sale_id = $1', [sid])).rowCount)
        fail(409, 'This bill has a return or exchange; use Returns instead of cancelling');
      await checkVoidPoints(c, sid);
      const s = (await c.query('UPDATE sales SET voided_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id, invoice_no', [sid])).rows[0];
      if (!s) fail(409, 'Sale not found or already cancelled');
      await tillGuard(c, { action: 'void_sale', value: Number((await c.query('SELECT total FROM sales WHERE id = $1', [sid])).rows[0].total), by,
        doc: { type: 'sale', id: sid, no: s.invoice_no }, approval: ok.approval });
      await reverseDoc(c, { docType: 'sale', docId: sid, from: 'sale', reason: 'sale_void', no: s.invoice_no, by });
      await voidDoc(c, 'sale', sid, { by });
    });
    res.status(204).end();
  });
  // Profit = what was charged (before VAT, after discount) − cost of the goods at the time of sale.
  app.get('/api/dashboard', async (_req, res) => {
    const days = (await pool.query(`
      WITH s AS (
        SELECT branch_day(s.created_at, s.branch_id) AS day, count(*)::int AS sales, sum(s.total) AS revenue,
               sum(s.subtotal - s.discount - (SELECT sum(l.cost_price * l.base_quantity) FROM sale_lines l WHERE l.sale_id = s.id)) AS profit
        FROM sales s WHERE s.voided_at IS NULL GROUP BY 1),
      r AS ( -- returned goods take their money back off the day they came back; restocked ones give their cost back
        SELECT branch_day(r.created_at, r.branch_id) AS day, sum(rl.amount) AS amount,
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
}
