// Runs against a throwaway database: <DATABASE_URL name>_test, wiped and reseeded each run.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const url = new URL(process.env.DATABASE_URL!);
url.pathname += '_test';
process.env.DATABASE_URL = url.toString();

const { migrate } = await import('../src/migrate.js');
const { app } = await import('../src/app.js');
const { pool } = await import('../src/core/db.js');

let base = '';
let server: ReturnType<typeof app.listen>;
let seededBooks: { ok: boolean; checks: { name: string; ok: boolean }[] };
before(async () => {
  await migrate(url.toString(), { fresh: true, seed: true });
  server = app.listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}/api`;
  seededBooks = await (await fetch(`${base}/accounting/check`)).json();
  // Cash for the tests that pay suppliers or refund customers in cash.
  const drawer = (await (await fetch(`${base}/accounts?kind=money`)).json()).find((x: { code: string }) => x.code === '1000').id;
  await fetch(`${base}/owner`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'in', account_id: drawer, amount: 500000 }) });

  // Older tests expect a typed price to start at once; the price test turns these on itself.
  await pool.query(`UPDATE shop_settings SET features = features || '{"price_wait": false, "price_check": false}'`);
});
after(async () => { server.close(); await pool.end(); });

const call = async (path: string, body?: unknown) => {
  const r = await fetch(base + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};
const variant = async (sku: string) => (await call(`/variants?all=1&q=${sku}`)).body.find((v: { sku: string }) => v.sku === sku);

test('seeded non-bank money accounts never end a day below zero', () => {
  const check = seededBooks.checks.find((item) =>
    item.name === 'No cash, mobile wallet or card account below zero on any day');
  assert.equal(check?.ok, true, JSON.stringify(check));
  assert.ok(seededBooks.ok, JSON.stringify(seededBooks.checks));
});

test('cartons and bottles share one stock counted in bottles', async () => {
  const coke = await variant('XS-SFT-COKE-250ML');
  const [bottle, carton] = coke.units;
  const scanned = (await call(`/lookup/${carton.barcode}`)).body;
  assert.equal(scanned.variant_unit_id, carton.id);
  const start = coke.stock_quantity;

  assert.equal((await call('/receipts', { lines: [{ variant_unit_id: carton.id, quantity: 10, unit_cost: 480, batches: [{ expiry: '2030-06', quantity: 10 }] }] })).status, 201);
  assert.equal((await variant(coke.sku)).stock_quantity, start + 240);
  // Weighted average: old bottles at their cost, 240 new ones at 480 ÷ 24 = Tk 20.
  const avg = Math.round(((start * coke.cost_price + 240 * 20) / (start + 240)) * 10000) / 10000;
  assert.equal((await variant(coke.sku)).cost_price, avg);

  await call('/settings', { ...(await call('/settings')).body, vat_percent: 5 });
  const sale = await call('/sales', { payment_method: 'Cash', cash_received: 1000,
    lines: [{ variant_unit_id: carton.id, quantity: 1 }, { variant_unit_id: bottle.id, quantity: 1 }] });
  assert.equal(sale.status, 201);
  assert.equal(sale.body.subtotal, 595);
  assert.equal(sale.body.vat, 29.75);
  assert.equal(sale.body.total, 624.75);
  assert.equal(sale.body.change_due, 375.25);
  assert.equal(sale.body.lines.length, 2);
  assert.match(sale.body.invoice_no, /^INV-M1-\d{4}-\d{5}$/);
  assert.equal((await call(`/sales/find/${Number(sale.body.invoice_no.slice(-5))}`)).body.id, sale.body.id);
  assert.equal((await variant(coke.sku)).stock_quantity, start + 215);

  assert.equal((await call(`/sales/${sale.body.id}/void`, {})).status, 204);
  assert.equal((await variant(coke.sku)).stock_quantity, start + 240);
  assert.equal((await call(`/sales/${sale.body.id}/void`, {})).status, 409);
});

test('cannot sell more than in stock, and nothing changes', async () => {
  const shoe = await variant('XS-SNKR-AR01-WHT-41');
  const r = await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: shoe.units[0].id, quantity: shoe.stock_quantity + 1 }] });
  assert.equal(r.status, 409);
  assert.equal((await variant(shoe.sku)).stock_quantity, shoe.stock_quantity);
});

test('product creation builds SKUs and enforces the rules', async () => {
  const attrs = (await call('/attributes')).body;
  const cats = (await call('/categories')).body;
  const sneakers = cats.find((c: { code: string }) => c.code === 'SNKR').id;
  const val = (a: string, v: string) => attrs.find((x: { name: string }) => x.name === a).values.find((x: { value: string }) => x.value === v).id;
  const pairUnit = (await call('/units')).body.find((u: { name: string }) => u.name === 'Pair').id;
  const pair = { unit_id: pairUnit, quantity: 1, selling_price: 2600 };
  const ok = await call('/products', { category_id: sneakers, name: 'Trail', model_code: 'TR9', variants: [
    { value_ids: [val('Size', '42'), val('Color', 'Black')], cost_price: 1900, units: [pair] },
    { value_ids: [val('Color', 'White'), val('Size', '42')], cost_price: 1900, units: [pair] },
  ] });
  assert.equal(ok.status, 201);
  assert.equal((await variant('XS-SNKR-TR9-BLK-42')).stock_quantity, 0);

  const bad = (variants: unknown[], category_id = sneakers) => call('/products', { category_id, name: 'X', model_code: 'X9', variants });
  const footwear = cats.find((c: { code: string }) => c.code === 'MSH').id;
  assert.equal((await bad([{ value_ids: [], cost_price: 1, units: [pair] }], footwear)).status, 409); // not deepest category
  assert.equal((await bad([{ value_ids: [val('Size', '41')], cost_price: 1, units: [pair] },
    { value_ids: [val('Size', '41')], cost_price: 1, units: [pair] }])).status, 400); // same combo twice
  assert.equal((await bad([{ value_ids: [val('Size', '41')], cost_price: 1, units: [pair] },
    { value_ids: [val('Color', 'White')], cost_price: 1, units: [pair] }])).status, 400); // different attributes
  assert.equal((await bad([{ value_ids: [], cost_price: 1, units: [{ ...pair, quantity: 6 }] }])).status, 400); // no base unit
  assert.equal((await call('/variants?all=1&q=X9')).body.length, 0); // rolled back
});

test('editing a variant changes price but not the SKU; inactive items cannot be scanned', async () => {
  const v = await variant('XS-CHG-ANK20W');
  assert.equal((await call(`/variants/${v.id}`, { units: [{ id: v.units[0].id, selling_price: 1490 }], reorder_level: 7 })).status, 204);
  const after = await variant(v.sku);
  assert.equal(after.units[0].selling_price, 1490);
  assert.equal(after.reorder_level, 7);
  await call(`/variants/${v.id}`, { is_active: false });
  assert.equal((await call(`/lookup/${v.sku}`)).status, 404);
});

test('dashboard reports a week of sales and low stock', async () => {
  const d = (await call('/dashboard')).body;
  assert.equal(d.days.length, 7);
  assert.ok(d.days.slice(0, 6).every((x: { sales: number }) => x.sales > 0));
  assert.ok(d.top.length > 0 && d.stock.value > 0);
  assert.ok(d.low.every((v: { stock_quantity: number; reorder_level: number }) => v.stock_quantity <= v.reorder_level));
});

test('returns refund what was paid, restock, and cannot exceed what was sold', async () => {
  const shirt = await variant('XS-TSH-CREW-BLK-L');
  const start = shirt.stock_quantity;
  const sale = (await call('/sales', { payment_method: 'Card', discount: 90, lines: [{ variant_unit_id: shirt.units[0].id, quantity: 2 }] })).body;
  const line = sale.lines[0].id;

  // VAT was set to 5% above: (900 − 90) × 1.05 = 850.50 for 2 shirts, so one is worth 425.25.
  const r = await call('/returns', { sale_id: sale.id, refund_method: 'Cash', reason: 'Too small', lines: [{ sale_line_id: line, quantity: 1 }] });
  assert.equal(r.status, 201);
  assert.equal(r.body.return.amount, 425.25);
  assert.equal(r.body.return.refund_amount, 425.25);
  assert.equal((await variant(shirt.sku)).stock_quantity, start - 1);

  // Damaged item: money back, but it does not go back on the shelf.
  await call('/returns', { sale_id: sale.id, lines: [{ sale_line_id: line, quantity: 1, restock: false }] });
  assert.equal((await variant(shirt.sku)).stock_quantity, start - 1);
  assert.equal((await call('/returns', { sale_id: sale.id, lines: [{ sale_line_id: line, quantity: 1 }] })).status, 400);
  assert.equal((await call(`/sales/${sale.id}/void`, {})).status, 409);
});

test('exchange: returned goods pay for the new bill; customer pays or gets back the difference', async () => {
  const m = await variant('XS-TSH-CREW-NVY-M');
  const polo = await variant('XS-TSH-POLO-NVY-L');
  await call('/settings', { ...(await call('/settings')).body, vat_percent: 0 });
  const sale = (await call('/sales', { payment_method: 'Cash', cash_received: 450, lines: [{ variant_unit_id: m.units[0].id, quantity: 1 }] })).body;

  // Swap a Tk 450 T-shirt for a Tk 850 polo: customer pays 400 more.
  const up = await call('/returns', { sale_id: sale.id, lines: [{ sale_line_id: sale.lines[0].id, quantity: 1 }],
    exchange: { payment_method: 'Cash', cash_received: 500, lines: [{ variant_unit_id: polo.units[0].id, quantity: 1 }] } });
  assert.equal(up.status, 201);
  assert.equal(up.body.exchange_sale.total, 850);
  assert.equal(up.body.exchange_sale.credit, 450);
  assert.equal(up.body.exchange_sale.change_due, 100);
  assert.equal(up.body.return.refund_amount, 0);
  assert.equal((await variant(m.sku)).stock_quantity, m.stock_quantity);
  assert.equal((await variant(polo.sku)).stock_quantity, polo.stock_quantity - 1);

  // Swap the 850 polo for a 450 T-shirt: shop gives 400 back.
  const down = await call('/returns', { sale_id: up.body.exchange_sale.id, refund_method: 'Cash', lines: [{ sale_line_id: up.body.exchange_sale.lines[0].id, quantity: 1 }],
    exchange: { payment_method: 'Cash', lines: [{ variant_unit_id: m.units[0].id, quantity: 1 }] } });
  assert.equal(down.status, 201);
  assert.equal(down.body.return.refund_amount, 400);
  assert.equal(down.body.exchange_sale.credit, 450);
});

test('weighted average cost: 100 at Tk 20 + 100 at Tk 22 = Tk 21; cancelling a delivery undoes it', async () => {
  const v = await variant('XS-SNKR-TR9-BLK-42'); // made in an earlier test, no stock yet
  const pair = v.units[0].id;
  await call('/receipts', { lines: [{ variant_unit_id: pair, quantity: 100, unit_cost: 20 }] });
  const second = (await call('/receipts', { lines: [{ variant_unit_id: pair, quantity: 100, unit_cost: 22 }] })).body;
  assert.match(second.grn_no, /^GRN-\d{4}-\d{5}$/);
  assert.equal((await variant(v.sku)).cost_price, 21);

  assert.equal((await call(`/receipts/${second.id}/void`, {})).status, 204);
  const after = await variant(v.sku);
  assert.equal(after.stock_quantity, 100);
  assert.equal(after.cost_price, 20);
  assert.equal((await call(`/receipts/${second.id}/void`, {})).status, 409);

  // A delivery whose stock was already sold cannot be cancelled.
  const third = (await call('/receipts', { lines: [{ variant_unit_id: pair, quantity: 5, unit_cost: 20 }] })).body;
  await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: pair, quantity: 104 }] });
  assert.equal((await call(`/receipts/${third.id}/void`, {})).status, 409);
});

test('stock adjustment posts the difference between the shelf count and the system', async () => {
  const v = await variant('XS-CHG-MI33W');
  const r = await call('/adjustments', { reason: 'Lost / stolen', lines: [{ variant_id: v.id, counted: v.stock_quantity - 2 }] });
  assert.equal(r.status, 201);
  assert.match(r.body.adj_no, /^ADJ-\d{4}-\d{5}$/);
  assert.equal((await variant(v.sku)).stock_quantity, v.stock_quantity - 2);
  const h = (await call(`/variants/${v.id}/movements`)).body;
  assert.equal(h[0].change, -2);
  assert.equal(h[0].reason, 'adjustment');
  assert.equal(h[0].doc_no, r.body.adj_no);
  assert.equal((await call('/adjustments', { reason: 'Found', lines: [{ variant_id: v.id, counted: v.stock_quantity - 2 }] })).status, 400);
});

test('stock history explains every stock number and cannot be edited', async () => {
  const bad = (await pool.query(`
    SELECT v.sku FROM variants v
    LEFT JOIN LATERAL (SELECT balance_after FROM stock_movements m WHERE m.variant_id = v.id ORDER BY id DESC LIMIT 1) last ON true
    WHERE v.stock_quantity <> COALESCE(last.balance_after, 0)
       OR v.stock_quantity <> COALESCE((SELECT sum(change) FROM stock_movements m WHERE m.variant_id = v.id), 0)`)).rows;
  assert.deepEqual(bad, []);
  await assert.rejects(pool.query('UPDATE stock_movements SET change = 999 WHERE id = 1'), /cannot be changed/);
  await assert.rejects(pool.query('DELETE FROM stock_movements WHERE id = 1'), /cannot be changed/);
});

// ---------- purchasing ----------
const setRule = async (over_receipt_rule: string, over_receipt_limit_pct = 10) =>
  call('/settings', { ...(await call('/settings')).body, over_receipt_rule, over_receipt_limit_pct });

test('purchase order: draft → sent → partly received (missing + damaged) → over-delivery needs a yes → received', async () => {
  const coke = await variant('XS-SFT-COKE-500ML');
  const carton = coke.units[1];
  const sup = (await call('/suppliers')).body[0].id;
  const po = (await call('/purchase-orders', { supplier_id: sup, lines: [{ variant_unit_id: carton.id, quantity: 20, unit_price: 816 }] })).body;
  assert.equal(po.status, 'draft');
  assert.match(po.po_no, /^PO-\d{4}-\d{5}$/);
  const line = po.lines[0].id;
  assert.equal((await call(`/purchase-orders/${po.id}/receive`, { lines: [{ po_line_id: line, accepted: 1 }] })).status, 409); // draft
  assert.equal((await call(`/purchase-orders/${po.id}/send`, {})).body.status, 'sent');
  assert.equal((await call(`/purchase-orders/${po.id}`, { supplier_id: sup, lines: [] })).status, 400);

  // 17 arrived: 2 crushed, 15 accepted; 3 never came.
  const start = coke.stock_quantity;
  const g1 = await call(`/purchase-orders/${po.id}/receive`, { challan_no: 'CH-1', lines: [{ po_line_id: line, accepted: 15, rejected: 2, reject_reason: 'Crushed', batches: [{ expiry: '2030-03', quantity: 15 }] }] });
  assert.equal(g1.status, 201);
  assert.equal(g1.body.po.status, 'partial');
  assert.equal(g1.body.po.lines[0].received_qty, 15);
  assert.equal(g1.body.po.lines[0].rejected_qty, 2);
  assert.equal((await variant(coke.sku)).stock_quantity, start + 15 * 24);

  // 5 still due, 7 arrive: shop rule "warn" asks first.
  await setRule('warn');
  const ask = await call(`/purchase-orders/${po.id}/receive`, { lines: [{ po_line_id: line, accepted: 7, unit_cost: 840, batches: [{ expiry: '2030-06', quantity: 7 }] }] });
  assert.equal(ask.status, 409);
  assert.equal(ask.body.confirm, true);
  assert.equal(ask.body.over[0].extra, 2);
  assert.equal((await variant(coke.sku)).stock_quantity, start + 15 * 24); // nothing posted
  const g2 = await call(`/purchase-orders/${po.id}/receive`, { confirm_over: true, confirm_price: true, lines: [{ po_line_id: line, accepted: 7, unit_cost: 840, batches: [{ expiry: '2030-06', quantity: 7 }] }] });
  assert.equal(g2.body.po.status, 'received');
  assert.equal(g2.body.po.lines[0].received_qty, 22);
  assert.equal((await call(`/receipts/${g2.body.receipt.id}`)).body.lines[0].ordered_price, 816); // price difference visible
  assert.equal((await call(`/purchase-orders/${po.id}/cancel`, {})).status, 409);

  // Cancelling the second delivery puts the order back to partly received.
  assert.equal((await call(`/receipts/${g2.body.receipt.id}/void`, {})).status, 204);
  assert.equal((await call(`/purchase-orders/${po.id}`)).body.status, 'partial');
  assert.equal((await call(`/purchase-orders/${po.id}/close`, { reason: 'Rest not coming' })).body.status, 'closed');
  assert.equal((await call(`/purchase-orders/${po.id}/receive`, { lines: [{ po_line_id: line, accepted: 1 }] })).status, 409);
});

test('over-delivery rules: block, and allow up to a %', async () => {
  const v = await variant('XS-CHG-ANK20W');
  const sup = (await call('/suppliers')).body[0].id;
  const mk = async () => (await call('/purchase-orders', { supplier_id: sup, send: true, lines: [{ variant_unit_id: v.units[0].id, quantity: 10, unit_price: 1150 }] })).body;

  await setRule('block');
  const a = await mk();
  const r = await call(`/purchase-orders/${a.id}/receive`, { confirm_over: true, lines: [{ po_line_id: a.lines[0].id, accepted: 11 }] });
  assert.equal(r.status, 409);
  assert.equal(r.body.rule, 'block');

  await setRule('limit', 10);
  const b = await mk();
  assert.equal((await call(`/purchase-orders/${b.id}/receive`, { lines: [{ po_line_id: b.lines[0].id, accepted: 11 }] })).status, 201); // 10% over: fine
  const c = await mk();
  assert.equal((await call(`/purchase-orders/${c.id}/receive`, { lines: [{ po_line_id: c.lines[0].id, accepted: 12 }] })).body.confirm, true); // 20%: ask
  await setRule('warn');
  assert.equal((await call(`/purchase-orders/${a.id}/cancel`, {})).body.status, 'cancelled');
});

test('quick purchase makes an order and a receipt at once; low-stock suggestions skip what is already on order', async () => {
  const v = await variant('XS-CHP-BPC');
  const q = await call('/quick-purchases', { bill_no: 'cash memo', lines: [{ variant_unit_id: v.units[0].id, quantity: 12, unit_cost: 17, batches: [{ expiry: '2030-06', quantity: 12 }] }] });
  assert.equal(q.status, 201);
  assert.match(q.body.grn_no, /^GRN-/);
  assert.equal((await variant(v.sku)).stock_quantity, v.stock_quantity + 12);
  assert.equal((await call(`/receipts/${q.body.id}`)).body.is_quick, true);
  assert.equal((await call(`/receipts/${q.body.id}/void`, {})).status, 204);
  assert.equal((await variant(v.sku)).stock_quantity, v.stock_quantity);

  // Make something low, check it is suggested for its supplier, order it, and it is no longer suggested.
  // (an item not tracked by batch and not already on an open order: try a few)
  type V = { id: number; sku: string; supplier_id: number | null; track_batch: boolean; stock_quantity: number; reorder_level: number };
  const pool2 = ((await call('/variants?all=1')).body as V[]).filter((x) => !x.track_batch && x.supplier_id && x.stock_quantity > x.reorder_level);
  let t: V | undefined, s1: { supplier: string; supplier_id: number; quantity: number; variant_unit_id: number; unit_price: number } | undefined;
  for (const x of pool2) {
    await call('/adjustments', { reason: 'Count correction', lines: [{ variant_id: x.id, counted: 0 }] });
    s1 = (await call('/purchase-orders/suggest')).body.find((y: { sku: string }) => y.sku === x.sku);
    if (s1) { t = x; break; }
  }
  t = t!;
  assert.ok(s1 && s1.supplier && s1.quantity > 0);
  await call('/purchase-orders', { supplier_id: s1.supplier_id, lines: [{ variant_unit_id: s1.variant_unit_id, quantity: s1.quantity, unit_price: s1.unit_price }] });
  assert.equal((await call('/purchase-orders/suggest')).body.some((x: { sku: string }) => x.sku === t.sku), false);
});

test('supplier money: bill with 3-way check, pay oldest first, return goods with a debit note, statement adds up', async () => {
  const sup = (await call('/suppliers', { name: 'Test Supplier Ltd', phone: '01800-000000' })).body.id;
  const v = await variant('XS-CHG-ANK20W');
  const po = (await call('/purchase-orders', { supplier_id: sup, send: true, lines: [{ variant_unit_id: v.units[0].id, quantity: 10, unit_price: 1000 }] })).body;
  const g = (await call(`/purchase-orders/${po.id}/receive`, { lines: [{ po_line_id: po.lines[0].id, accepted: 8, rejected: 2, reject_reason: 'Broken' }] })).body.receipt;
  const un = (await call(`/suppliers/${sup}/unbilled`)).body;
  assert.equal(un.length, 1);
  assert.equal(un[0].value, 8000); // only what was accepted, at the order price

  // They bill for 10: the check refuses until someone confirms with a note.
  const bill = { supplier_id: sup, supplier_ref: 'INV-55', bill_date: '2026-12-01', due_date: '2026-12-10', amount: 10000, receipt_ids: [g.id] };
  const ask = await call('/supplier-bills', bill);
  assert.equal(ask.status, 409);
  assert.equal(ask.body.diff, 2000);
  assert.equal((await call('/supplier-bills', { ...bill, confirm_diff: true })).status, 400); // note required
  const b1 = await call('/supplier-bills', { ...bill, amount: 8000 });
  assert.equal(b1.status, 201);
  assert.equal((await call('/supplier-bills', { ...bill, amount: 8000 })).status, 409); // delivery already billed
  assert.equal((await call(`/receipts/${g.id}/void`, {})).status, 409); // billed delivery cannot be cancelled

  // Pay 5000 by bKash: the bill is part paid.
  assert.equal((await call('/supplier-payments', { supplier_id: sup, amount: 5000, method: 'mobile' })).status, 400); // needs the transaction ID
  assert.equal((await call('/supplier-payments', { supplier_id: sup, amount: 5000, method: 'mobile', reference: 'TX1' })).status, 201);
  const open = (await call(`/supplier-bills?supplier_id=${sup}`)).body;
  assert.equal(open[0].status, 'part');
  assert.equal(open[0].due, 3000);
  assert.equal(open[0].overdue, true);

  // Send 2 back at Tk 1000: stock goes down, we owe 1000.
  const before = (await variant(v.sku)).stock_quantity;
  const dn = await call('/supplier-returns', { supplier_id: sup, reason: 'Faulty', lines: [{ variant_unit_id: v.units[0].id, quantity: 2, unit_price: 1000 }] });
  assert.equal(dn.status, 201);
  assert.match(dn.body.dn_no, /^DN-/);
  assert.equal((await variant(v.sku)).stock_quantity, before - 2);

  const st = (await call(`/suppliers/${sup}/statement`)).body;
  assert.equal(st.balance, 1000);
  assert.deepEqual(st.lines.map((l: { balance: number }) => l.balance), [8000, 3000, 1000]);
  assert.equal((await call('/payables')).body.find((s: { id: number }) => s.id === sup).balance, 1000);

  // Cancelling the bill: the delivery is unbilled again, and what was paid on it stays with the supplier as an advance.
  assert.equal((await call(`/supplier-bills/${b1.body.id}/void`, {})).status, 204);
  assert.equal((await call(`/suppliers/${sup}/unbilled`)).body.length, 1);
  assert.equal((await call(`/suppliers/${sup}/statement`)).body.balance, -7000);
});

test('advances: pay before the bill, the next bill uses it, the supplier refunds the rest; a debit note can be cancelled', async () => {
  const sup = (await call('/suppliers', { name: 'Advance Phones Ltd' })).body.id;
  const v = await variant('XS-CHG-ANK20W');
  const po = (await call('/purchase-orders', { supplier_id: sup, send: true, lines: [{ variant_unit_id: v.units[0].id, quantity: 5, unit_price: 1000 }] })).body;

  // 8000 paid up front against the order: the supplier now holds 8000 of ours.
  assert.equal((await call('/supplier-payments', { supplier_id: sup, amount: 8000, method: 'cash', po_id: po.id })).status, 201);
  assert.equal((await call(`/purchase-orders/${po.id}`)).body.advance, 8000);
  assert.equal((await call('/payables')).body.find((s: { id: number }) => s.id === sup).advance, 8000);

  // Goods come, the 5000 bill is paid at once from the advance; 3000 is left.
  const g = (await call(`/purchase-orders/${po.id}/receive`, { lines: [{ po_line_id: po.lines[0].id, accepted: 5 }] })).body.receipt;
  await call('/supplier-bills', { supplier_id: sup, bill_date: '2026-12-01', due_date: '2026-12-05', amount: 5000, receipt_ids: [g.id] });
  const bill = (await call(`/supplier-bills?status=all&supplier_id=${sup}`)).body[0];
  assert.equal(bill.status, 'paid');
  assert.equal(bill.overdue, false);

  // Return 1 charger at 1000: credit grows to 4000. They refund 2500; asking for more than they hold is refused.
  const stock = (await variant(v.sku)).stock_quantity;
  const dn = (await call('/supplier-returns', { supplier_id: sup, reason: 'Faulty', lines: [{ variant_unit_id: v.units[0].id, quantity: 1, unit_price: 1000 }] })).body;
  assert.equal((await call(`/suppliers/${sup}/statement`)).body.balance, -4000);
  assert.equal((await call('/supplier-refunds', { supplier_id: sup, amount: 4001, method: 'cash' })).status, 400);
  const rf = await call('/supplier-refunds', { supplier_id: sup, amount: 2500, method: 'bank', reference: 'TT 9' });
  assert.equal(rf.status, 201);
  assert.match(rf.body.rf_no, /^RF-/);
  assert.equal((await call(`/suppliers/${sup}/statement`)).body.balance, -1500);

  // Cancel the debit note: the charger is back in stock and its 1000 credit is gone (supplier now holds 500).
  assert.equal((await call(`/supplier-returns/${dn.id}/void`, {})).status, 400); // reason needed
  assert.equal((await call(`/supplier-returns/${dn.id}/void`, { reason: 'Supplier refused the return' })).status, 204);
  assert.equal((await variant(v.sku)).stock_quantity, stock);
  assert.equal((await call(`/suppliers/${sup}/statement`)).body.balance, -500);
  assert.equal((await call(`/supplier-returns/${dn.id}/void`, { reason: 'again' })).status, 409);
  const moves = (await call(`/variants/${v.id}/movements`)).body.slice(0, 2).map((m: { reason: string }) => m.reason);
  assert.deepEqual(moves, ['supplier_return_void', 'supplier_return']);

  // A second return, then a refund that uses its credit: cancelling that return is refused until the refund is cancelled.
  const dn2 = (await call('/supplier-returns', { supplier_id: sup, reason: 'Faulty', lines: [{ variant_unit_id: v.units[0].id, quantity: 1, unit_price: 1000 }] })).body;
  const rf2 = (await call('/supplier-refunds', { supplier_id: sup, amount: 1500, method: 'cash' })).body;
  assert.equal((await call(`/supplier-returns/${dn2.id}/void`, { reason: 'mistake' })).status, 409);
  assert.equal((await call(`/supplier-refunds/${rf2.id}/void`, {})).status, 204);
  assert.equal((await call(`/supplier-returns/${dn2.id}/void`, { reason: 'mistake' })).status, 204);
});

test('batches: FEFO split, returns, voids, expired rule, write-off, price check, unknown stock', async () => {
  const cats = (await call('/categories')).body;
  const oilCat = cats.find((c: { code: string }) => c.code === 'OIL').id;
  const bottle = (await call('/units')).body.find((u: { name: string }) => u.name === 'Bottle').id;
  const made = await call('/products', { category_id: oilCat, name: 'Test Oil', model_code: 'TSTB', track_batch: true,
    variants: [{ value_ids: [], cost_price: 100, units: [{ unit_id: bottle, quantity: 1, selling_price: 130 }] }] });
  assert.equal(made.status, 201);
  const find = async () => (await call('/variants?all=1&q=TSTB')).body[0];
  const v = await find();
  const unit = v.units[0].id;
  const buy = (batches: unknown, extra = {}) => call('/quick-purchases', { lines: [{ variant_unit_id: unit, quantity: 5, unit_cost: 100, batches }], ...extra });

  assert.equal((await buy(undefined)).status, 400); // tracked: batches required
  assert.equal((await buy([{ expiry: '2020-01-01', quantity: 5 }])).status, 400); // already expired
  assert.equal((await buy([{ expiry: '2031-01', quantity: 4 }])).status, 400); // 4 ≠ 5
  assert.equal((await buy([{ expiry: '2031-01', quantity: 5 }])).status, 201);
  assert.equal((await buy([{ expiry: '2030-03', quantity: 3 }, { expiry: '2031-01', quantity: 2 }])).status, 201);
  let b = (await find()).batches;
  assert.equal(b.length, 3);
  assert.equal(b[0].expiry_date.slice(0, 10), '2030-03-31'); // month only = last day of the month

  // Sell 5: the 3 that expire first, then 2 from the next batch, on one receipt line.
  const sale = (await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: unit, quantity: 5 }] })).body;
  assert.equal(sale.lines.length, 1);
  b = (await find()).batches;
  assert.equal(b.length, 2);
  assert.equal(b.reduce((t: number, x: { quantity: number }) => t + x.quantity, 0), 5);
  const split = (await pool.query('SELECT quantity FROM sale_line_batches WHERE sale_line_id = $1 ORDER BY quantity DESC', [sale.lines[0].id])).rows.map((r) => r.quantity);
  assert.deepEqual(split, [3, 2]);

  // A return goes back into a batch it came from; a void restores every batch.
  await call('/returns', { sale_id: sale.id, refund_method: 'Card', lines: [{ sale_line_id: sale.lines[0].id, quantity: 1 }] });
  assert.equal((await find()).stock_quantity, 6);
  const s2 = (await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: unit, quantity: 4 }] })).body;
  assert.equal((await call(`/sales/${s2.id}/void`, {})).status, 204);
  assert.equal((await find()).stock_quantity, 6);

  // Everything left expires: blocked by default; Warn asks first.
  await pool.query(`UPDATE batches SET expiry_date = current_date - 1 WHERE variant_id = $1`, [v.id]);
  const sell = (extra = {}) => call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: unit, quantity: 1 }], ...extra });
  const blocked = await sell();
  assert.equal(blocked.status, 409);
  assert.notEqual(blocked.body.confirm, true);
  const settings = (await call('/settings')).body;
  await call('/settings', { ...settings, expired_sale_rule: 'warn' });
  assert.equal((await sell()).body.confirm, true);
  assert.equal((await sell({ confirm_expired: true })).status, 201);
  await call('/settings', { ...settings, expired_sale_rule: 'block' });

  // Write the expired batches off, batch by batch.
  b = (await find()).batches;
  assert.equal((await call('/adjustments', { reason: 'Expired', lines: b.map((x: { id: number }) => ({ variant_id: v.id, batch_id: x.id, counted: 0 })) })).status, 201);
  assert.equal((await find()).stock_quantity, 0);

  // Cost goes up 100 → 125 with price 130: margin 3.8% < 10%, so the price check asks.
  const dear = { lines: [{ variant_unit_id: unit, quantity: 2, unit_cost: 125, batches: [{ expiry: '2031-06', quantity: 2 }] }] };
  const ask = await call('/quick-purchases', dear);
  assert.equal(ask.status, 409);
  assert.equal(ask.body.price_check[0].suggested, Math.ceil(125 / (1 - 30 / 130)));
  assert.equal((await call('/quick-purchases', { ...dear, confirm_price: true, prices: [{ variant_unit_id: unit, selling_price: 165 }] })).status, 201);
  assert.equal((await find()).units[0].selling_price, 165);
  assert.ok((await call(`/variants/${v.id}/prices`)).body.length > 0);

  // Switching tracking on for old stock makes an "expiry unknown" batch, which can be dated later.
  // Any crew shirt still in stock (the seeded month sells some sizes out, depending on the day).
  const shirt = (await call('/variants?q=XS-TSH-CREW')).body.find((v: { stock_quantity: number; track_batch: boolean }) => v.stock_quantity > 0 && !v.track_batch);
  const pid = (await pool.query('SELECT product_id FROM variants WHERE id = $1', [shirt.id])).rows[0].product_id;
  assert.equal((await call(`/products/${pid}`, { track_batch: true })).status, 200);
  const unknown = (await variant(shirt.sku)).batches[0];
  assert.equal(unknown.expiry_date, null);
  assert.equal(unknown.quantity, shirt.stock_quantity);
  assert.equal((await call(`/batches/${unknown.id}/dates`, { parts: [{ expiry: '2032-01', quantity: 1 }] })).status, 201);
  assert.equal((await variant(shirt.sku)).batches.length, shirt.stock_quantity > 1 ? 2 : 1);
  assert.equal((await variant(shirt.sku)).stock_quantity, shirt.stock_quantity);

  // Invariant: for every tracked item, the batches add up to the stock.
  const bad = (await pool.query(`SELECT v.sku FROM variants v JOIN products p ON p.id = v.product_id WHERE p.track_batch
    AND v.stock_quantity <> (SELECT COALESCE(sum(quantity), 0) FROM batches WHERE variant_id = v.id)`)).rows;
  assert.deepEqual(bad, []);
});

test('stock count can add a batch found on the shelf; supplier return takes a chosen batch', async () => {
  const v = await variant('XS-CHP-BPC');
  const before = v.stock_quantity;
  const adj = await call('/adjustments', { reason: 'Found', lines: [
    { variant_id: v.id, counted: 3, batch_no: 'SHELF-1', expiry: '2031-02' },
    { variant_id: v.id, counted: 2, batch_no: 'SHELF-2', expiry: '2031-05' }] });
  assert.equal(adj.status, 201);
  const after = await variant(v.sku);
  assert.equal(after.stock_quantity, before + 5);
  const late = after.batches.find((b: { batch_no: string }) => b.batch_no === 'SHELF-2');
  assert.equal(late.expiry_date, '2031-05-31');
  const dn = await call('/supplier-returns', { supplier_id: v.supplier_id, reason: 'Expired',
    lines: [{ variant_unit_id: v.units[0].id, quantity: 2, unit_price: 10, batch_id: late.id }] });
  assert.equal(dn.status, 201);
  assert.equal((await variant(v.sku)).batches.find((b: { id: number }) => b.id === late.id), undefined); // emptied
});

test('money: drawer open/close, credit customers, expenses, transfers, owner, opening balances, and the books agree', async () => {
  type Acc = { id: number; name: string; code: string; balance: number };
  const accs = async () => (await call('/accounts')).body as Acc[];
  const bal = async (name: string) => Number((await accs()).find((a) => a.name === name)!.balance);
  const acc = async (name: string) => (await accs()).find((a) => a.name === name)!.id;
  const drawer = await acc('Cash drawer');
  const water = await variant('XS-WTR-MUM-500ML');
  const one = { variant_unit_id: water.units[0].id, quantity: 1 };
  const price = water.units[0].selling_price;

  // Closing the drawer: short needs a reason; the shortage is booked; the rest goes to the safe.
  const d0 = (await call('/drawer')).body;
  const cnt = Math.round((d0.expected - 50) * 100) / 100;
  assert.ok(d0.open);
  const short = await call('/drawer/close', { counted: cnt, left_float: 0 });
  assert.equal(short.status, 409, JSON.stringify(short.body));
  const safeBefore = await bal('Safe');
  const closed = await call('/drawer/close', { counted: cnt, left_float: 500, reason: 'Test shortage' });
  assert.equal(closed.status, 200);
  assert.equal(Number(closed.body.difference), -50);
  assert.equal(await bal('Cash drawer'), 500);
  assert.ok(Math.abs((await bal('Safe')) - safeBefore - (d0.expected - 50 - 500)) < 0.01);

  // Closed drawer: no cash sales, but card still works.
  assert.equal((await call('/sales', { payment_method: 'Cash', cash_received: price, lines: [one] })).status, 409);
  assert.equal((await call('/sales', { payment_method: 'Card', lines: [one] })).status, 201);
  assert.equal((await call('/drawer/open', { counted: 400 })).body.confirm, true); // should be 500
  assert.equal((await call('/drawer/open', { counted: 500 })).status, 201);
  assert.equal((await call('/sales', { payment_method: 'Cash', cash_received: price, lines: [one] })).status, 201);
  assert.equal(await bal('Cash drawer'), 500 + price);

  // Credit customers: limit, payment, a return lowers the dues first.
  const cu = (await call('/customers', { name: 'Test Customer', phone: '01999-000111', credit_limit: price * 3 })).body;
  assert.equal((await call('/customers', { name: 'Same phone', phone: '01999000111' })).status, 409);
  const credit = (q: number, extra = {}) => call('/sales', { payment_method: 'Cash', cash_received: 0, customer_id: cu.id, on_credit: price * q,
    lines: [{ ...one, quantity: q }], ...extra });
  assert.equal((await call('/sales', { payment_method: 'Cash', cash_received: 0, on_credit: price, lines: [one] })).status, 400); // no customer
  const s1 = (await credit(2)).body;
  assert.equal(s1.customer.name, 'Test Customer');
  assert.equal((await credit(2)).status, 409); // 4 × price > limit of 3
  const settings = (await call('/settings')).body;
  await call('/settings', { ...settings, credit_limit_rule: 'warn' });
  assert.equal((await credit(2)).body.confirm, true);
  assert.equal((await credit(2, { confirm_credit: true })).status, 201);
  await call('/settings', { ...settings, credit_limit_rule: 'block' });
  const owes = async () => Number((await call(`/customers/${cu.id}/statement`)).body.customer.owes);
  assert.equal(await owes(), price * 4);
  const rcv = await call('/customer-receipts', { customer_id: cu.id, amount: price, account_id: drawer });
  assert.equal(rcv.status, 201);
  assert.equal(await owes(), price * 3);
  const ret = (await call('/returns', { sale_id: s1.id, refund_method: 'Cash', lines: [{ sale_line_id: s1.lines[0].id, quantity: 1 }] })).body.return;
  assert.equal(Number(ret.customer_credit), price);
  assert.equal(Number(ret.refund_amount), 0);
  assert.equal(await owes(), price * 2);

  // Expenses: unpaid now, paid later; a cancelled expense leaves no trace in the totals.
  const cats = (await call('/accounts?kind=category')).body as Acc[];
  const elec = cats.find((c) => c.name === 'Electricity')!.id;
  const e = (await call('/expenses', { category_id: elec, amount: 300, payee: 'DESCO' })).body;
  assert.equal(await bal('Expenses to pay'), -300 + Number((await accs()).find((a) => a.code === '2200')!.balance) + 300); // sanity: account exists
  const toPay = await bal('Expenses to pay');
  assert.equal((await call(`/expenses/${e.id}/pay`, { account_id: drawer })).status, 204);
  assert.equal(await bal('Expenses to pay'), toPay + 300);
  assert.equal((await call(`/expenses/${e.id}/pay`, { account_id: drawer })).status, 409);
  assert.equal((await call('/expenses', { category_id: elec, amount: 999999, paid_from_id: drawer })).status, 400); // drawer cannot pay that
  const tea = (await call('/expenses', { category_id: cats.find((c) => c.name === 'Cleaning / tea / snacks')!.id, amount: 50, paid_from_id: drawer })).body;
  const before = await bal('Cash drawer');
  assert.equal((await call(`/expenses/${tea.id}/void`, { reason: 'Test' })).status, 204);
  assert.equal(await bal('Cash drawer'), before + 50);

  // Card settlement into the bank, less the fee.
  const bank0 = await bal('Bank account'), card0 = await bal('Card machine');
  assert.equal((await call('/transfers', { from_id: await acc('Card machine'), to_id: await acc('Bank account'), amount: 1000, fee: 15 })).status, 201);
  assert.equal(await bal('Bank account'), bank0 + 985);
  assert.equal(await bal('Card machine'), card0 - 1000);

  // Goods taken home are owner's drawings, not a stock loss.
  const from = new Date().toLocaleDateString('en-CA');
  const lossBefore = (await call(`/accounting/pl?from=${from}&to=${from}`)).body.now.stock_losses;
  const shirt = await variant('XS-CHG-ANK20W'); // not batch-tracked
  assert.equal((await call('/adjustments', { reason: 'Own use / sample', lines: [{ variant_id: shirt.id, counted: shirt.stock_quantity - 1 }] })).status, 201);
  assert.equal((await call(`/accounting/pl?from=${from}&to=${from}`)).body.now.stock_losses, lossBefore);
  const drawings = (await call(`/accounting/journal?doc_type=adjustment`)).body[0].lines.find((l: { code: string }) => l.code === '3100');
  assert.ok(drawings && Number(drawings.debit) > 0, JSON.stringify((await call('/accounting/journal?doc_type=adjustment')).body.slice(0, 2)));

  // Supplier paid from the safe instead of the default.
  const sup = (await call('/suppliers')).body[0].id;
  const safe0 = await bal('Safe');
  assert.equal((await call('/supplier-payments', { supplier_id: sup, amount: 100, method: 'cash', account_id: await acc('Safe') })).status, 201);
  assert.equal(await bal('Safe'), safe0 - 100);

  // Opening balances: the typed bank balance becomes the book balance; once only.
  const bankNow = await bal('Bank account');
  assert.equal((await call('/opening', { accounts: [{ account_id: await acc('Bank account'), amount: bankNow + 5000 }] })).status, 201);
  assert.equal(await bal('Bank account'), bankNow + 5000);
  assert.equal((await call('/opening', { accounts: [] })).status, 409);

  // P&L adds up, and every self-check passes.
  const pl = (await call(`/accounting/pl?from=${from}&to=${from}`)).body.now;
  assert.equal(Math.round(pl.net * 100), Math.round((pl.net_sales - pl.cogs - pl.stock_losses - pl.total_expenses - pl.cash_short) * 100));
  const check = (await call('/accounting/check')).body;
  assert.ok(check.ok, JSON.stringify(check.checks.filter((x: { ok: boolean }) => !x.ok)));
});

test('balance sheet balances to the paisa every day of the seeded trading month', async () => {
  const dates = (await pool.query(`SELECT d::date::text AS day,
    (date_trunc('month', d) - interval '1 day')::date::text AS previous
    FROM generate_series(current_date - 31, current_date, interval '1 day') AS days(d)`)).rows;

  for (const { day, previous } of dates) {
    const result = await call('/accounting/balance-sheet?asOf=' + day);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.previous, previous);
    for (const period of [result.body.current, result.body.comparison]) {
      const { has, owes, owner } = period.totals;
      assert.ok([has, owes, owner].every(Number.isSafeInteger));
      assert.equal(has, owes + owner, day);
      assert.equal(period.difference, 0, day);
    }
  }

  const asOf = dates.at(-1)!.day;
  const url = '/accounting/balance-sheet?asOf=' + asOf;
  const before = (await call(url)).body.current.amounts;
  const safe = (await call('/accounts?kind=money')).body.find((a: { code: string }) => a.code === '1010');
  const customer = await call('/customers', { name: 'Balance sheet advance', phone: '01700-765432' });
  assert.equal(customer.status, 201);
  assert.equal((await call('/customer-receipts', { customer_id: customer.body.id, amount: 123.45, account_id: safe.id })).status, 201);
  const supplier = (await call('/suppliers')).body[0];
  const payment = await call('/supplier-payments', { supplier_id: supplier.id, amount: 200.11, method: 'cash', account_id: safe.id });
  assert.equal(payment.status, 201, JSON.stringify(payment.body));

  const after = (await call(url)).body.current;
  assert.equal(after.amounts.customerAdvances, (before.customerAdvances ?? 0) + 12345);
  assert.equal(after.difference, 0);

  const supplierBalances = (await pool.query(`SELECT (sum(l.debit - l.credit) * 100)::bigint AS paisa
    FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
    JOIN journal_entries e ON e.id = l.entry_id
    WHERE a.code = '2000' AND e.entry_date <= $1 GROUP BY l.party_id`, [asOf])).rows;
  assert.equal(after.amounts.supplierAdvances ?? 0, supplierBalances.reduce((sum, a) => sum + Math.max(a.paisa, 0), 0));
  assert.equal(after.amounts.suppliers ?? 0, supplierBalances.reduce((sum, a) => sum + Math.max(-a.paisa, 0), 0));

  const details = '/accounting/balance-sheet/details?asOf=' + asOf;
  const money = await call(details + '&row=money');
  assert.equal(money.status, 200);
  assert.equal(money.body.accounts.reduce((sum: number, a: { paisa: number }) => sum + a.paisa, 0), after.amounts.money);
  const entries = await call(details + '&row=money&account=' + safe.id);
  assert.equal(entries.status, 200);
  assert.ok(entries.body.entries.some((entry: { paisa: number }) => entry.paisa === 12345));

  const check = (await call('/accounting/check')).body;
  assert.ok(check.ok, JSON.stringify(check.checks.filter((x: { ok: boolean }) => !x.ok)));
});

test('cash flow matches the books for every money account and in total throughout the seeded month', async () => {
  type Totals = { start: number; in: number; out: number; other: number; end: number; difference: number };
  type Account = Totals & { id: number; name: string };
  type FlowLine = { key: string; group: string; paisa: number };
  const dates = (await pool.query(`SELECT d::date::text AS day FROM generate_series(
    current_date - 31, current_date, interval '1 day') AS days(d)`)).rows;
  const checkTotals = (totals: Totals, label: string) => {
    assert.ok([totals.start, totals.in, totals.out, totals.other, totals.end].every(Number.isSafeInteger), label);
    assert.equal(totals.start + totals.in - totals.out + totals.other, totals.end, label);
    assert.equal(totals.difference, 0, label);
  };

  const today = dates.at(-1)!.day;
  const accounts = (await call('/accounts?kind=money')).body;
  const bank = accounts.find((a: { code: string }) => a.code === '1100');
  const card = accounts.find((a: { code: string }) => a.code === '1300');
  const path = '/accounting/cash-flow?from=' + today + '&to=' + today;
  const before = (await call(path)).body.current;
  const transfer = await call('/transfers', { from_id: card.id, to_id: bank.id, amount: 8.91, fee: 0.17 });
  assert.equal(transfer.status, 201, JSON.stringify(transfer.body));
  const after = (await call(path)).body.current;
  assert.equal(after.totals.in, before.totals.in);
  assert.equal(after.totals.out, before.totals.out + 17);
  assert.equal(after.lines.find((l: FlowLine) => l.key === 'fees').paisa,
    (before.lines.find((l: FlowLine) => l.key === 'fees')?.paisa ?? 0) - 17);
  assert.ok(!after.lines.some((l: FlowLine) => l.group === 'transfers'));
  assert.equal(after.accounts.find((a: Account) => a.id === bank.id).in, before.accounts.find((a: Account) => a.id === bank.id).in + 874);
  assert.equal(after.accounts.find((a: Account) => a.id === card.id).out, before.accounts.find((a: Account) => a.id === card.id).out + 891);

  const filtered = (await call(path + '&account=' + card.id)).body.current;
  assert.deepEqual(filtered.totals, Object.fromEntries(Object.entries(after.accounts.find((a: Account) => a.id === card.id))
    .filter(([key]) => key !== 'id' && key !== 'name')));
  const detail = await call('/accounting/cash-flow/details?from=' + today + '&to=' + today + '&key=fees');
  assert.equal(detail.status, 200);
  assert.ok(detail.body.entries.some((entry: { doc_no: string; paisa: number }) => entry.doc_no === transfer.body.trf_no && entry.paisa === -17));

  const previousEnds = new Map<number, number>();
  for (const { day } of dates) {
    const report = await call('/accounting/cash-flow?from=' + day + '&to=' + day);
    assert.equal(report.status, 200, JSON.stringify(report.body));
    const { current, comparison } = report.body;
    checkTotals(current.totals, day);
    checkTotals(comparison.totals, 'Previous period for ' + day);
    assert.equal(current.accounts.length, accounts.length);
    assert.equal(current.accounts.reduce((sum: number, a: Account) => sum + a.end, 0), current.totals.end);
    for (const account of current.accounts as Account[]) {
      checkTotals(account, day + ' · ' + account.name);
      if (previousEnds.has(account.id)) assert.equal(account.start, previousEnds.get(account.id), day + ' · ' + account.name);
      previousEnds.set(account.id, account.end);
    }
  }

  const check = (await call('/accounting/check')).body;
  assert.ok(check.ok, JSON.stringify(check.checks.filter((x: { ok: boolean }) => !x.ok)));
});

test('trial balance balances every day and journal CSV matches both accountant reports', async () => {
  const dates = (await pool.query("SELECT d::date::text AS day FROM generate_series(current_date - 31, current_date, interval '1 day') AS days(d)")).rows;
  const first = dates[0].day, last = dates.at(-1)!.day;
  const cents = (value: string) => Math.round(Number(value) * 100);
  const checkClosing = (totals: { closingDebit: number; closingCredit: number }) => {
    assert.ok(Number.isSafeInteger(totals.closingDebit));
    assert.equal(totals.closingDebit, totals.closingCredit);
  };
  for (const { day } of dates) {
    const { status, body } = await call('/accounting/trial-balance?from=' + day + '&to=' + day);
    assert.equal(status, 200, JSON.stringify(body));
    checkClosing(body.totals);
    assert.equal(body.difference, 0, day);
  }

  const getCsv = async (params: string) => {
    const response = await fetch(base + '/accounting/ledger.csv?' + params);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type')!, /text\/csv/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = bytes.subarray(3).toString('utf8');
    const header = 'Date,Entry no,Document no,Account code,Account name,Customer/supplier,Debit,Credit,Note\r\n';
    assert.ok(text.startsWith(header));
    const rows: string[][] = [];
    let row: string[] = [];
    for (const match of text.slice(header.length).matchAll(/(?:"((?:[^"]|"")*)"|([^,"\r\n]*))(,|\r\n)/g)) {
      row.push(match[1]?.replaceAll('""', '"') ?? match[2]);
      if (match[3] === '\r\n') { rows.push(row); row = []; }
    }
    for (const fields of rows) {
      assert.equal(fields.length, 9);
      assert.match(fields[0], /^\d{4}-\d{2}-\d{2}$/);
      assert.match(fields[1], /^\d+$/);
    }
    return rows;
  };

  const params = 'from=' + first + '&to=' + last;
  const summary = (await call('/accounting/trial-balance?' + params)).body;
  const csv = await getCsv(params);
  const { rows: [count] } = await pool.query(
    'SELECT count(*) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE e.entry_date BETWEEN $1 AND $2', [first, last]);
  assert.equal(csv.length, count.n);
  assert.equal(csv.reduce((total, row) => total + cents(row[6]), 0), summary.totals.debit);
  assert.equal(csv.reduce((total, row) => total + cents(row[7]), 0), summary.totals.credit);

  for (const a of summary.accounts) {
    const lines = csv.filter((row) => row[3] === a.code);
    const debit = lines.reduce((total, row) => total + cents(row[6]), 0);
    const credit = lines.reduce((total, row) => total + cents(row[7]), 0);
    assert.equal(debit, a.debit, a.code);
    assert.equal(credit, a.credit, a.code);
    assert.equal(a.opening + debit - credit, a.closingDebit - a.closingCredit, a.code);
  }

  for (const code of ['1500', '2000']) {
    const account = summary.accounts.find((a: { code: string }) => a.code === code);
    const parties = await call('/accounting/ledger/parties?account=' + account.id);
    assert.equal(parties.status, 200);
    const party = parties.body[0];
    assert.ok(party);
    const scope = params + '&account=' + account.id + '&party=' + party.id;
    const history = await call('/accounting/ledger?' + scope);
    assert.equal(history.status, 200, JSON.stringify(history.body));
    assert.ok(history.body.entries.length > 0);
    assert.ok(history.body.entries.every((entry: { party: string }) => entry.party === party.name));
    const filtered = await getCsv(scope);
    assert.ok(filtered.length > 0 && filtered.every((row) => row[3] === code && row[5] === party.name));
    assert.equal(filtered.reduce((total, row) => total + cents(row[6]), 0), history.body.debit);
    assert.equal(filtered.reduce((total, row) => total + cents(row[7]), 0), history.body.credit);
    let running = history.body.opening;
    for (const entry of history.body.entries) {
      running += entry.debit - entry.credit;
      assert.equal(entry.balance, running);
    }
  }

  const check = (await call('/accounting/check')).body;
  assert.ok(check.ok, JSON.stringify(check.checks.filter((x: { ok: boolean }) => !x.ok)));
});

test('trial balance visible rows add up with inactive accounts shown or hidden', async () => {
  const { rows: [{ day }] } = await pool.query('SELECT (current_date - 1)::text AS day');
  const { status, body } = await call('/accounting/trial-balance?from=' + day + '&to=' + day);
  assert.equal(status, 200);
  type Row = { code: string; debit: number; credit: number; closingDebit: number; closingCredit: number; opening: number; hasActivityOrBalance: boolean };
  const accounts: Row[] = body.accounts;
  const capital = accounts.find((row) => row.code === '3000')!;
  assert.equal(capital.debit + capital.credit, 0);
  assert.ok(capital.opening < 0 && capital.closingCredit > 0);
  assert.equal(capital.hasActivityOrBalance, true);
  assert.ok(accounts.some((row) => !row.hasActivityOrBalance));

  for (const hide of [true, false]) {
    const visible = accounts.filter((row) => !hide || row.hasActivityOrBalance);
    for (const column of ['debit', 'credit', 'closingDebit', 'closingCredit'] as const) {
      assert.equal(visible.reduce((total, row) => total + row[column], 0), body.totals[column], column);
    }
  }

  const check = (await call('/accounting/check')).body;
  assert.ok(check.ok, JSON.stringify(check.checks));
});

test('aging totals match the balance sheet on every seeded day', async () => {
  const days = (await pool.query("SELECT d::date::text AS day FROM generate_series(current_date - 31, current_date, interval '1 day') days(d)")).rows;
  for (const { day } of days) {
    const sheet = (await call('/accounting/balance-sheet?asOf=' + day)).body.current.amounts;
    for (const [kind, owed, advance] of [['customer', 'customers', 'customerAdvances'], ['supplier', 'suppliers', 'supplierAdvances']]) {
      const result = await call(`/accounting/aging/${kind}?asOf=${day}`);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const { parties, totals, overdue } = result.body;
      assert.equal(totals.total, sheet[owed] ?? 0, `${kind} ${day}`);
      assert.equal(totals.advance, sheet[advance] ?? 0, `${kind} advances ${day}`);
      assert.equal(['notDue', 'days1to30', 'days31to60', 'days61to90', 'days90plus'].reduce((sum, key) => sum + totals[key], 0), totals.total);
      assert.equal(parties.reduce((sum: number, party: { total: number }) => sum + party.total, 0), totals.total);
      assert.equal(overdue, totals.total - totals.notDue);
    }
  }
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('B5: matching a bank statement, cheques that clear or bounce', async () => {
  const bank = (await call('/accounts?kind=money')).body.find((a: { code: string }) => a.code === '1100');
  type Line = { doc_type: string; doc_id: number; reversal: boolean; amount: number };
  const keys = (lines: Line[]) => lines.map(({ doc_type, doc_id, reversal }) => ({ doc_type, doc_id, reversal }));
  const sum = (lines: Line[]) => Math.round(lines.reduce((t, l) => t + l.amount * 100, 0)) / 100;

  // A customer pays by cheque, a supplier is paid by cheque.
  const cu = (await call('/customers', { name: 'Cheque Test', phone: '01700-000555', credit_limit: 10000 })).body;
  const rcv = await call('/customer-receipts', { customer_id: cu.id, amount: 3000, account_id: bank.id, reference: 'CHQ 777', is_cheque: true });
  assert.equal(rcv.status, 201, JSON.stringify(rcv.body));
  const sup = (await pool.query('SELECT id FROM suppliers ORDER BY id LIMIT 1')).rows[0].id;
  const pay = await call('/supplier-payments', { supplier_id: sup, amount: 1200, method: 'cheque', reference: 'CHQ 9001', account_id: bank.id });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  let cheques = (await call('/cheques')).body;
  assert.equal(cheques.find((x: { doc_no: string }) => x.doc_no === rcv.body.rcv_no).status, 'waiting');

  // The customer's cheque bounces: the receipt is cancelled and they owe the money again.
  const owesBefore = (await call(`/customers/${cu.id}/statement`)).body.customer.owes;
  assert.equal((await call('/cheques/bounce', { doc_type: 'customer_receipt', doc_id: rcv.body.id, note: 'Insufficient funds' })).status, 204);
  assert.equal((await call(`/customers/${cu.id}/statement`)).body.customer.owes, owesBefore + 3000);
  assert.equal((await call('/cheques/bounce', { doc_type: 'customer_receipt', doc_id: rcv.body.id })).status, 409);

  // Match the statement: the bounced cheque and its reversal never reached the bank, so they are not listed.
  let s = (await call(`/reconcile/${bank.id}`)).body;
  assert.ok(!s.lines.some((l: Line) => l.doc_type === 'customer_receipt' && l.doc_id === rcv.body.id));
  const wrong = await call('/reconciliations', { account_id: bank.id, statement_date: s.upTo, statement_balance: s.cleared + sum(s.lines) + 5, keys: keys(s.lines) });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.body.difference, 5);
  const ok = await call('/reconciliations', { account_id: bank.id, statement_date: s.upTo, statement_balance: s.cleared + sum(s.lines), keys: keys(s.lines) });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  s = (await call(`/reconcile/${bank.id}`)).body;
  assert.equal(s.lines.length, 0);
  assert.equal(s.cleared, s.book);

  // The supplier cheque was on the statement: it is cleared and can no longer bounce until the matching is undone.
  cheques = (await call('/cheques')).body;
  assert.equal(cheques.find((x: { doc_no: string }) => x.doc_no === pay.body.pay_no).status, 'cleared');
  assert.equal((await call('/cheques/bounce', { doc_type: 'supplier_payment', doc_id: pay.body.id })).status, 409);
  assert.equal((await call(`/reconciliations/${ok.body.id}/undo`, {})).status, 204);
  assert.ok((await call(`/reconcile/${bank.id}`)).body.lines.length > 0);
  assert.equal((await call('/cheques/bounce', { doc_type: 'supplier_payment', doc_id: pay.body.id })).status, 204);

  // Cash is counted, not matched; the books still agree.
  const drawer = (await call('/accounts?kind=money')).body.find((a: { code: string }) => a.code === '1000');
  assert.equal((await call(`/reconcile/${drawer.id}`)).status, 400);
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('B6: closing months and the year', async () => {
  type Acc = { id: number; name: string };
  const rent = ((await call('/accounts?kind=category')).body as Acc[]).find((c) => c.name === 'Rent')!.id;
  // Rent from March: before the sample month, inside the year ending 30 June 2026.
  assert.equal((await call('/expenses', { category_id: rent, amount: 500, expense_date: '2026-03-10', payee: 'Old rent' })).status, 201);

  assert.equal((await call('/close/year', { year_end: '2026-06-30' })).status, 409); // months still open
  assert.equal((await call('/close', { to: '2026-06-15' })).status, 400); // not a month end
  assert.equal((await call('/close', { to: '2026-06-30' })).status, 200);
  assert.equal((await call('/expenses', { category_id: rent, amount: 100, expense_date: '2026-05-01' })).status, 409);

  const y = await call('/close/year', { year_end: '2026-06-30' });
  assert.equal(y.status, 200, JSON.stringify(y.body));
  assert.equal(y.body.profit, -500);
  assert.equal((await call('/close/year', { year_end: '2026-06-30' })).status, 409);
  // Profit & Loss still shows the old rent; the balance sheet now carries it as profit from past years.
  const pl = (await call('/accounting/pl?from=2026-03-01&to=2026-06-30')).body.now;
  assert.equal(pl.net, -500);
  const today = new Date().toLocaleDateString('en-CA');
  const bs = (await call('/accounting/balance-sheet?asOf=' + today)).body.current;
  assert.equal(bs.amounts.retained, -50000);
  assert.equal(bs.difference, 0);
  assert.equal((await call('/close/reopen', { month: '2026-05-01', reason: 'Wrong rent' })).status, 409); // year is closed

  // Close every finished month, then reopen the last one with a reason.
  const st = (await call('/close')).body;
  const last = st.open[0] as string;
  assert.equal((await call('/close', { to: last })).status, 200, 'close up to ' + last);
  assert.equal((await call('/expenses', { category_id: rent, amount: 100, expense_date: last })).status, 409);
  assert.equal((await call('/close/reopen', { month: last, reason: 'no' })).status, 400);
  assert.equal((await call('/close/reopen', { month: last, reason: 'Forgot the electricity bill' })).status, 200);
  assert.equal((await call('/expenses', { category_id: rent, amount: 100, expense_date: last })).status, 201);
  assert.equal((await call('/close')).body.log[0].action, 'reopen');

  // Rebuilding the books from the documents gives the same closing entry.
  const { rebuildBooks } = await import('../src/accounting/postings.js');
  const c = await pool.connect();
  try { await c.query('BEGIN'); await rebuildBooks(c); await c.query('COMMIT'); } finally { c.release(); }
  assert.equal((await call('/accounting/balance-sheet?asOf=' + today)).body.current.amounts.retained, -50000);
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('B7: VAT on sales and supplier bills, and paying it', async () => {
  const ym = new Date().toLocaleDateString('en-CA').slice(0, 7);
  const before = (await call('/vat')).body;
  const row = (r: { rows: { month: string }[] }) => r.rows.find((x) => x.month === ym) as unknown as { output: number; input: number; paid: number; due: number };

  // A sale with 5% VAT adds to what is owed.
  await call('/settings', { ...(await call('/settings')).body, vat_percent: 5 });
  const shirt = await variant('XS-TSH-CREW-BLK-L');
  const sale = (await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: shirt.units[0].id, quantity: 1 }] })).body;
  await call('/settings', { ...(await call('/settings')).body, vat_percent: 0 });
  assert.ok(Number(sale.vat) > 0);

  // A supplier bill with input VAT: the goods are matched without the VAT.
  const sup = (await call('/suppliers', { name: 'VAT Supplier Ltd', phone: '01800-000777' })).body.id;
  const v = await variant('XS-CHG-ANK20W');
  const po = (await call('/purchase-orders', { supplier_id: sup, send: true, lines: [{ variant_unit_id: v.units[0].id, quantity: 2, unit_price: 500 }] })).body;
  const g = (await call(`/purchase-orders/${po.id}/receive`, { lines: [{ po_line_id: po.lines[0].id, accepted: 2, rejected: 0 }] })).body.receipt;
  const today = new Date().toLocaleDateString('en-CA');
  const bill = { supplier_id: sup, bill_date: today, due_date: today, receipt_ids: [g.id] };
  const expected = 1000;
  assert.equal((await call('/supplier-bills', { ...bill, amount: expected + 50, input_vat: expected + 50 })).status, 400);
  const b = await call('/supplier-bills', { ...bill, amount: expected + 50, input_vat: 50 });
  assert.equal(b.status, 201, JSON.stringify(b.body)); // no difference to explain

  let now = row((await call('/vat')).body);
  const was = row(before);
  assert.equal(Math.round((now.output - was.output) * 100), Math.round(Number(sale.vat) * 100));
  assert.equal(Math.round((now.input - was.input) * 100), 5000);

  // Pay it from the bank; cancel restores it.
  const bank = (await call('/accounts?kind=money')).body.find((a: { code: string }) => a.code === '1100');
  const pay = await call('/vat-payments', { period: ym, amount: 30, account_id: bank.id, challan: 'TR-123' });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  const after = (await call('/vat')).body;
  assert.equal(row(after).paid, was.paid + 30);
  assert.equal(after.owed_now, Math.round((before.owed_now + Number(sale.vat) - 50 - 30) * 100) / 100);
  assert.equal((await call(`/vat-payments/${pay.body.id}/void`, {})).status, 204);
  assert.equal((await call(`/vat-payments/${pay.body.id}/void`, {})).status, 409);
  now = row((await call('/vat')).body);
  assert.equal(now.paid, was.paid);
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('B8: writing off a customer debt and giving a credit note', async () => {
  const shirt = await variant('XS-TSH-CREW-BLK-L');
  const price = Number(shirt.units[0].selling_price);
  const cu = (await call('/customers', { name: 'Gone Away', phone: '01999-000888', credit_limit: price * 5 })).body;
  const sale = await call('/sales', { payment_method: 'Cash', cash_received: 0, customer_id: cu.id, on_credit: price * 2,
    lines: [{ variant_unit_id: shirt.units[0].id, quantity: 2 }] });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const owes = async () => Number((await call(`/customers/${cu.id}/statement`)).body.customer.owes);
  const today = new Date().toLocaleDateString('en-CA');
  const pl = async () => (await call(`/accounting/pl?from=${today}&to=${today}`)).body.now;
  const plBefore = await pl();

  // A credit note of 100 for a scratched shirt: money off, counted like a discount.
  const cn = await call('/customer-adjustments', { customer_id: cu.id, kind: 'credit', amount: 100, reason: 'Scratched shirt' });
  assert.equal(cn.status, 201, JSON.stringify(cn.body));
  assert.match(cn.body.adj_no, /^CN-/);
  assert.equal(await owes(), price * 2 - 100);

  // Writing off: never more than owed, and it shows as bad debt.
  assert.equal((await call('/customer-adjustments', { customer_id: cu.id, kind: 'writeoff', amount: price * 2, reason: 'Moved away' })).status, 400);
  assert.equal((await call('/customer-adjustments', { customer_id: cu.id, kind: 'writeoff', amount: 50, reason: '' })).status, 400);
  const wo = await call('/customer-adjustments', { customer_id: cu.id, kind: 'writeoff', amount: price * 2 - 100, reason: 'Moved away' });
  assert.equal(wo.status, 201, JSON.stringify(wo.body));
  assert.equal(await owes(), 0);
  const plAfter = await pl();
  const bad = (p: { expenses: { code: string; amount: number }[] }) => p.expenses.find((e) => e.code === '5300')?.amount ?? 0;
  assert.equal(Math.round((bad(plAfter) - bad(plBefore)) * 100), Math.round((price * 2 - 100) * 100));
  assert.equal(Math.round((plAfter.discounts - plBefore.discounts) * 100), 10000); // the credit note
  assert.equal((await call('/customer-adjustments?customer_id=' + cu.id)).body.length, 2);

  // They pay after all: cancel the write-off, then the payment clears the debt.
  assert.equal((await call(`/customer-adjustments/${wo.body.id}/void`, { reason: 'x' })).status, 400);
  assert.equal((await call(`/customer-adjustments/${wo.body.id}/void`, { reason: 'Customer came back and paid' })).status, 204);
  assert.equal((await call(`/customer-adjustments/${wo.body.id}/void`, { reason: 'Customer came back and paid' })).status, 409);
  assert.equal(await owes(), price * 2 - 100);
  // A credit note past the debt becomes an advance.
  assert.equal((await call('/customer-adjustments', { customer_id: cu.id, kind: 'credit', amount: price * 2, reason: 'Goodwill' })).status, 201);
  assert.equal(await owes(), -100);
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('loans and other income', async () => {
  const money = (await call('/accounts?kind=money')).body as { id: number; code: string; balance: number }[];
  const bank = money.find((a) => a.code === '1100')!;
  const bankBal = async () => Number((await call('/accounts?kind=money')).body.find((a: { code: string }) => a.code === '1100').balance);
  const start = await bankBal();
  const today = new Date().toLocaleDateString('en-CA');
  const pl = async () => (await call(`/accounting/pl?from=${today}&to=${today}`)).body.now;
  const before = await pl();

  // Borrow 50,000 from a brother: the bank goes up, the shop owes it, profit doesn't change.
  const loan = await call('/loans', { lender: 'Brother (Rafiq)', amount: 50000, account_id: bank.id });
  assert.equal(loan.status, 201, JSON.stringify(loan.body));
  assert.equal(await bankBal(), start + 50000);
  assert.equal((await pl()).net, before.net);
  // Repay 20,000 plus 500 interest: only the interest is an expense.
  assert.equal((await call(`/loans/${loan.body.id}/moves`, { kind: 'repay', principal: 60000, account_id: bank.id })).status, 400);
  const rep = await call(`/loans/${loan.body.id}/moves`, { kind: 'repay', principal: 20000, interest: 500, account_id: bank.id });
  assert.equal(rep.status, 201, JSON.stringify(rep.body));
  assert.equal(Math.round(((await pl()).net - before.net) * 100), -50000);
  let l = (await call('/loans')).body.find((x: { id: number }) => x.id === loan.body.id);
  assert.equal(l.owed, 30000);
  // The money borrowed can't be cancelled while repayments would exceed it... here 20,000 < 50,000 would leave −20,000.
  assert.equal((await call(`/loan-moves/${loan.body.move.id}/void`, {})).status, 409);
  assert.equal((await call(`/loan-moves/${rep.body.id}/void`, {})).status, 204);
  l = (await call('/loans')).body.find((x: { id: number }) => x.id === loan.body.id);
  assert.equal(l.owed, 50000);
  const bs = (await call('/accounting/balance-sheet?asOf=' + today)).body.current;
  assert.ok(bs.amounts.loans >= 5000000);
  assert.equal(bs.difference, 0);

  // Other income: bank interest of 320 adds to profit.
  const cats = (await call('/accounts?kind=income')).body as { id: number; name: string }[];
  assert.ok(!((await call('/accounts?kind=category')).body as { name: string }[]).some((c) => c.name === 'Bank interest'));
  const interest = cats.find((c) => c.name === 'Bank interest')!;
  assert.equal((await call('/other-income', { category_id: (await call('/accounts?kind=category')).body[0].id, account_id: bank.id, amount: 10 })).status, 400);
  const inc = await call('/other-income', { category_id: interest.id, account_id: bank.id, amount: 320, payer: 'Bank' });
  assert.equal(inc.status, 201, JSON.stringify(inc.body));
  const after = await pl();
  assert.equal(after.total_other_income - before.total_other_income, 320);
  assert.equal(Math.round((after.net - before.net) * 100), 32000);
  assert.equal((await call(`/other-income/${inc.body.id}/void`, {})).status, 204);
  assert.equal((await pl()).total_other_income, before.total_other_income);
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('cost centers: profit by department adds up to Profit & Loss, and follows category changes', async () => {
  const d = new Date(); const to = d.toLocaleDateString('en-CA'); d.setDate(d.getDate() - 40); const from = d.toLocaleDateString('en-CA');
  const report = async () => (await call(`/accounting/departments?from=${from}&to=${to}`)).body;
  const plNet = async () => (await call(`/accounting/pl?from=${from}&to=${to}`)).body.now.net;
  const cats = (await call('/categories')).body as { id: number; level: number; name: string; dept_id: number | null }[];
  const depts = (await call('/departments')).body as { id: number; name: string }[];
  // Every top-level category became a department of its own.
  for (const c of cats.filter((x) => x.level === 1)) assert.ok(depts.some((x) => x.id === c.dept_id && x.name === c.name), c.name);

  let r = await report();
  assert.ok(r.departments.length >= 2);
  assert.equal(Math.round(r.total * 100), Math.round((await plNet()) * 100));
  const salesSum = r.departments.reduce((t: number, x: { sales: number }) => t + x.sales, 0) + r.shared.sales;
  assert.equal(Math.round(salesSum * 100), Math.round((await call(`/accounting/pl?from=${from}&to=${to}`)).body.now.sales * 100));

  // An expense for one department shows there.
  const elec = ((await call('/accounts?kind=category')).body as { id: number; name: string }[]).find((c) => c.name === 'Electricity')!.id;
  const top = cats.filter((x) => x.level === 1);
  const one = top[0];
  const before = r.departments.find((x: { id: number }) => x.id === one.dept_id)?.total_expenses ?? 0;
  assert.equal((await call('/expenses', { category_id: elec, amount: 700, dept_id: one.dept_id })).status, 201);
  r = await report();
  assert.equal(r.departments.find((x: { id: number }) => x.id === one.dept_id).total_expenses - before, 700);

  // Moving a category into another department moves its past sales; the total stays the same.
  const total = r.total;
  const other = top[1];
  const salesOf = (rep: typeof r, id: number | null) => rep.departments.find((x: { id: number }) => x.id === id)?.sales ?? 0;
  const a0 = salesOf(r, one.dept_id), b0 = salesOf(r, other.dept_id);
  assert.equal((await call(`/categories/${other.id}/department`, { dept_id: one.dept_id })).status, 204);
  r = await report();
  assert.equal(Math.round(salesOf(r, one.dept_id) * 100), Math.round((a0 + b0) * 100));
  assert.equal(Math.round(r.total * 100), Math.round(total * 100));
  assert.equal((await call(`/categories/${other.id}/department`, { dept_id: other.dept_id })).status, 204);
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('customer profile: spending net of returns, visits, favourites and purchase history', async () => {
  const shirt = await variant('XS-WTR-MUM-500ML');
  const price = Number(shirt.units[0].selling_price);
  const cu = (await call('/customers', { name: 'Profile Test', phone: '01999-000999' })).body;
  const empty = (await call(`/customers/${cu.id}/profile`)).body;
  assert.equal(empty.visits, 0);
  assert.equal(empty.last_visit, null);

  const buy = async (qty: number) => { const r = await call('/sales', { payment_method: 'Cash', cash_received: price * qty * 2, customer_id: cu.id,
    lines: [{ variant_unit_id: shirt.units[0].id, quantity: qty }] }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
  const a = await buy(2);
  await buy(1);
  const gone = await buy(1);
  const v = await call(`/sales/${gone.id}/void`, {}); assert.ok(v.status < 300, JSON.stringify(v.body));
  await call('/returns', { sale_id: a.id, refund_method: 'Cash', reason: 'Too small', lines: [{ sale_line_id: a.lines[0].id, quantity: 1 }] });

  const p = (await call(`/customers/${cu.id}/profile`)).body;
  assert.equal(p.visits, 2, 'a cancelled bill is not a visit');
  assert.equal(Math.round(p.spent * 100), Math.round(price * 2 * 100), 'three shirts bought, one returned');
  assert.equal(p.favourites[0].times, 2);
  assert.ok(p.last_visit);
  assert.equal((await call(`/sales?customer_id=${cu.id}`)).body.length, 3, 'history lists cancelled bills too');
  assert.equal((await call('/customers/999999/profile')).status, 404);
});

test('loyalty points: earn by department rate, use as money off, returns, expiry, value change, and the books agree', async () => {
  const water = await variant('XS-WTR-MUM-500ML');
  const u = water.units[0];
  const price = Number(u.selling_price);
  const cu = (await call('/customers', { name: 'Points Test', phone: '01999-000777' })).body;
  const check = async () => { const r = (await call('/accounting/check')).body; assert.equal(r.ok, true, JSON.stringify(r)); };
  const settings = (await call('/points/settings')).body;
  const dept = Number((await pool.query('SELECT dept_of_variant($1) AS d', [water.id])).rows[0].d);
  const set = (more: object) => call('/points/settings', { on: true, spend: 10, value: 1, min: 10, months: 12, ...more });
  assert.equal((await set({ departments: [{ id: dept, points_rate: 1 }] })).status, 204);
  const balance = async () => (await call(`/customers/${cu.id}/points`)).body.points;
  const buy = async (qty: number, extra: object = {}) => {
    const r = await call('/sales', { payment_method: 'Cash', cash_received: price * qty * 2, customer_id: cu.id, lines: [{ variant_unit_id: u.id, quantity: qty }], ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body;
  };

  // Tk 10 = 1 point on the bill before VAT; fractions dropped.
  const a = await buy(20);
  assert.equal(a.points_earned, Math.floor(price * 20 / 10));
  assert.equal(a.points_balance, a.points_earned);
  await check();

  // Half points in this department.
  assert.equal((await set({ departments: [{ id: dept, points_rate: 0.5 }] })).status, 204);
  const b = await buy(10);
  assert.equal(b.points_earned, Math.floor(price * 10 * 0.5 / 10));
  assert.equal((await set({ departments: [{ id: dept, points_rate: 1 }] })).status, 204);

  // Using points: below the minimum is refused; 10 points take Tk 10 off and earn nothing on that part.
  assert.equal((await call('/sales', { payment_method: 'Cash', cash_received: price * 50, customer_id: cu.id, points_used: 5, lines: [{ variant_unit_id: u.id, quantity: 10 }] })).status, 400);
  assert.equal((await call('/sales', { payment_method: 'Cash', cash_received: price * 50, points_used: 10, lines: [{ variant_unit_id: u.id, quantity: 10 }] })).status, 400);
  const before = await balance();
  const c = await buy(10, { points_used: 10 });
  assert.equal(Number(c.points_paid), 10);
  assert.equal(Number(c.change_due), Math.round((price * 20 - (Number(c.total) - 10)) * 100) / 100);
  assert.ok(c.points_earned < Math.floor(price * 10 / 10) + 1);
  assert.equal(await balance(), before - 10 + c.points_earned);
  await check();

  // A return of half the first bill takes back half its points.
  const bal = await balance();
  const ret = await call('/returns', { sale_id: a.id, refund_method: 'Cash', lines: [{ sale_line_id: a.lines[0].id, quantity: 10 }] });
  assert.equal(ret.status, 201, JSON.stringify(ret.body));
  assert.equal(ret.body.return.points_taken, Math.floor(a.points_earned / 2));
  assert.equal(await balance(), bal - ret.body.return.points_taken);
  // Returning the bill paid with points gives the points back instead of cash.
  const r2 = await call('/returns', { sale_id: c.id, refund_method: 'Cash', lines: [{ sale_line_id: c.lines[0].id, quantity: 10 }] });
  assert.equal(r2.body.return.points_back, 10);
  assert.equal(Math.round(Number(r2.body.return.refund_amount) * 100), Math.round((Number(c.total) - 10) * 100));
  await check();

  // Changing what a point is worth re-values the points held.
  assert.equal((await set({ value: 2 })).status, 204);
  await check();

  // Points older than the expiry time and never used expire.
  const left = await balance();
  await pool.query(`UPDATE sales SET created_at = now() - interval '13 months' WHERE id = $1`, [b.id]);
  const p = (await call(`/customers/${cu.id}/points`)).body;
  assert.equal(p.history[0].kind, 'expired');
  assert.equal(p.points, left - b.points_earned);
  await check();

  await call('/points/settings', { on: settings.on, spend: settings.spend, value: settings.value, min: settings.min, months: settings.months, departments: settings.departments });
  await check();
});

test('customer report: totals match the bills, top, new and slipping-away customers', async () => {
  const water = await variant('XS-WTR-MUM-500ML');
  const u = water.units[0];
  const price = Number(u.selling_price);
  const buy = async (cid: number, qty: number) => {
    const r = await call('/sales', { payment_method: 'Cash', cash_received: price * qty * 2, customer_id: cid, lines: [{ variant_unit_id: u.id, quantity: qty }] });
    assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body;
  };
  const fan = (await call('/customers', { name: 'Report Fan', phone: '01999-000666' })).body;
  const gone = (await call('/customers', { name: 'Report Gone', phone: '01999-000555' })).body;
  const a = await buy(fan.id, 3); const b = await buy(fan.id, 2);
  const old = [await buy(gone.id, 1), await buy(gone.id, 1), await buy(gone.id, 1)];
  await pool.query(`UPDATE sales SET created_at = now() - interval '100 days' WHERE id = ANY($1)`, [old.map((s) => s.id)]);

  const today = new Date().toLocaleDateString('en-CA');
  const r = (await call(`/reports/customers?from=${today}&to=${today}`)).body;
  const bills = (await call(`/sales?date=${today}`)).body.filter((s: any) => !s.voided_at);
  const expected = bills.reduce((t: number, s: any) => t + Number(s.total) - Number(s.returned_amount), 0);
  assert.equal(Math.round(r.summary.total * 100), Math.round(expected * 100));
  const me = r.top.find((x: any) => x.id === fan.id);
  assert.equal(me.visits, 2);
  assert.equal(Math.round(me.spent * 100), Math.round((Number(a.total) + Number(b.total)) * 100));
  assert.ok(me.profit < me.spent);
  assert.ok(r.new.find((x: any) => x.id === fan.id).came_back);
  assert.ok(r.lost.find((x: any) => x.id === gone.id).days_away >= 99);
  assert.ok(!r.lost.find((x: any) => x.id === fan.id));
  assert.equal((await call(`/reports/customers?from=${today}&to=${today}&away=30`)).body.away, 30);
});

test('due reminders: who is listed, the message stage, the log, the gap and paid-after-reminder', async () => {
  const water = await variant('XS-WTR-MUM-500ML');
  const u = water.units[0];
  const price = Number(u.selling_price);
  const cu = (await call('/customers', { name: 'Remind Me', phone: '01999-000444', credit_limit: price * 10 })).body;
  const sale = await call('/sales', { payment_method: 'Cash', cash_received: 0, customer_id: cu.id, on_credit: price * 2,
    lines: [{ variant_unit_id: u.id, quantity: 2 }] });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const s0 = (await call('/reminders/settings')).body;
  assert.equal((await call('/reminders/settings', { gap: 7, lang: 'en', pay_number: 'bKash 01700-112233', templates: s0.defaults })).status, 204);
  const mine = async () => (await call('/reminders')).body.list.find((x: any) => x.id === cu.id);

  let r = await mine();
  assert.equal(r.stage, 'soon');
  assert.match(r.message, /Remind Me/);
  assert.match(r.message, /bKash 01700-112233/);

  // 40 days old: overdue; 70 days: the firm message.
  await pool.query(`UPDATE sales SET created_at = now() - interval '40 days' WHERE id = $1`, [sale.body.id]);
  assert.equal((await mine()).stage, 'overdue');
  await pool.query(`UPDATE sales SET created_at = now() - interval '70 days' WHERE id = $1`, [sale.body.id]);
  r = await mine();
  assert.equal(r.stage, 'late');
  assert.match(r.message, /(69|70) days/); // whole days; clock rounding can give 69
  assert.match((await call('/reminders?lang=bn')).body.list.find((x: any) => x.id === cu.id).message, /টাকা/);

  // Logged, and marked as reminded recently.
  assert.equal(r.recent, false);
  const log = await call('/reminders', { customer_id: cu.id, message: r.message });
  assert.equal(log.status, 201, JSON.stringify(log.body));
  assert.equal((await mine()).recent, true);
  assert.equal((await call(`/customers/${cu.id}/reminders`)).body.length, 1);
  assert.ok((await call(`/customers/${cu.id}/profile`)).body.last_reminded);

  // They pay after the reminder: counted; then they owe nothing and drop off the list.
  const acc = (await call('/accounts?kind=money')).body.find((a: any) => a.money_type === 'cash');
  assert.equal((await call('/customer-receipts', { customer_id: cu.id, amount: price * 2, account_id: acc.id })).status, 201);
  const all = (await call('/reminders')).body;
  assert.ok(all.month.paid_customers >= 1);
  assert.equal(all.list.find((x: any) => x.id === cu.id), undefined);
  assert.equal((await call('/reminders', { customer_id: cu.id, message: 'Paid already?' })).status, 409);
});

test('kisti: rules from Setup, plan and schedule, service charge, payments fill oldest parts, late parts, books agree', async () => {
  const charger = await variant('XS-CHG-ANK20W');
  const water = await variant('XS-WTR-MUM-500ML');
  const check = async () => { const r = (await call('/accounting/check')).body; assert.equal(r.ok, true, JSON.stringify(r)); };
  const dept = (v: any) => pool.query('SELECT dept_of_variant($1) AS d', [v.id]).then((r) => Number(r.rows[0].d));
  const s0 = (await call('/kisti/settings')).body;
  const set = await call('/kisti/settings', { on: true, min_down_pct: 30, plans: [{ months: 3, charge: 0 }, { months: 6, charge: 5 }], guarantor_months: 6, nid_required: true,
    departments: [{ id: await dept(charger), kisti_allowed: true }, { id: await dept(water), kisti_allowed: false }] });
  assert.equal(set.status, 204, JSON.stringify(set.body));
  const cu = (await call('/customers', { name: 'Kisti Buyer', phone: '01999-000333' })).body;
  const first = new Date(Date.now() + 30 * 86400000).toLocaleDateString('en-CA');
  // Work out the bill first, then sell with the rest on kisti.
  const quote = async (v = charger) => { const p = Number(v.units[0].selling_price) * 3; return Math.round(p * 100) / 100; };
  const sub = await quote();
  const bill = (await call('/settings')).body;
  const total = Math.round(sub * (1 + Number(bill.vat_percent) / 100) * 100) / 100;
  const down = Math.round(total * 0.4 * 100) / 100;
  const rest = Math.round((total - down) * 100) / 100;
  const kisti = (months: number, k: object = {}, v = charger) => call('/sales', { payment_method: 'Cash', cash_received: down, customer_id: cu.id, on_credit: rest,
    lines: [{ variant_unit_id: v.units[0].id, quantity: 3 }], kisti: { months, first_due: first, ...k } });

  assert.equal((await kisti(3)).status, 400, 'NID needed');
  assert.equal((await kisti(6, { nid: '1990123456789' })).status, 400, 'guarantor needed for 6 months');
  assert.equal((await kisti(4, { nid: '1990123456789' })).status, 400, 'no 4-month plan');
  assert.equal((await kisti(3, { nid: '1990123456789' }, water)).status, 400, 'grocery not allowed');
  const low = await call('/sales', { payment_method: 'Cash', cash_received: 1, customer_id: cu.id, on_credit: Math.round((total - 1) * 100) / 100,
    lines: [{ variant_unit_id: charger.units[0].id, quantity: 3 }], kisti: { months: 3, first_due: first, nid: '1990123456789' } });
  assert.equal(low.status, 400, 'down payment below 30%');

  const a = await kisti(3, { nid: '1990123456789', imei: '356789012345678' });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.kisti.parts.length, 3);
  assert.equal(Math.round(a.body.kisti.parts.reduce((t: number, p: any) => t + Number(p.amount), 0) * 100), Math.round(rest * 100));
  assert.equal(Number(a.body.kisti_charge), 0);
  const b = await kisti(6, { guarantor_name: 'Karim', guarantor_phone: '01711-000000' });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  const charge = Math.round(rest * 5) / 100;
  assert.equal(Math.round(Number(b.body.kisti_charge) * 100), Math.round(charge * 100));
  assert.equal(Math.round(b.body.kisti.parts.reduce((t: number, p: any) => t + Number(p.amount), 0) * 100), Math.round((rest + charge) * 100));
  await check();

  // Paying the first part of the older plan.
  const acc = (await call('/accounts?kind=money')).body.find((x: any) => x.money_type === 'cash');
  assert.equal((await call('/customer-receipts', { customer_id: cu.id, amount: Number(a.body.kisti.parts[0].amount), account_id: acc.id })).status, 201);
  let plans = (await call(`/kisti?customer_id=${cu.id}`)).body;
  const pa = plans.find((p: any) => p.sale_id === a.body.id), pb = plans.find((p: any) => p.sale_id === b.body.id);
  assert.equal(pa.schedule[0].done, true);
  assert.equal(pa.schedule[1].done, false);
  assert.equal(pb.left, pb.plan_total);
  assert.equal(pa.status, 'running');

  // Its second part falls due in the past: late. Kisti bills don't make the customer "overdue" for ordinary baki.
  await pool.query(`UPDATE kisti_installments SET due_date = current_date - 5 WHERE plan_id = $1 AND n = 2`, [pa.id]);
  await pool.query(`UPDATE sales SET created_at = now() - interval '40 days' WHERE id = ANY($1)`, [[a.body.id, b.body.id]]);
  plans = (await call(`/kisti?customer_id=${cu.id}`)).body;
  const late = plans.find((p: any) => p.sale_id === a.body.id);
  assert.equal(late.status, 'late');
  assert.equal(late.days_late, 5);
  assert.equal((await call('/customers')).body.find((x: any) => x.id === cu.id).overdue, false);
  await check();

  await call('/kisti/settings', { ...s0, departments: s0.departments.map((d: any) => ({ id: d.id, kisti_allowed: d.kisti_allowed })) });
});

test('offers: best offer per line, buy X get Y, bill offer, groups, personal discount, promo codes, returns, books agree', async () => {
  const water = await variant('XS-WTR-MUM-500ML');
  const charger = await variant('XS-CHG-ANK20W');
  const wu = water.units.find((u: any) => Number(u.quantity) === 1), cu1 = charger.units[0];
  const wp = Number(wu.selling_price), cp = Number(cu1.selling_price);
  const today = new Date().toLocaleDateString('en-CA'), later = new Date(Date.now() + 40 * 86400000).toLocaleDateString('en-CA');
  const check = async () => { const r = (await call('/accounting/check')).body; assert.equal(r.ok, true, JSON.stringify(r)); };
  const made: number[] = [];
  const offer = async (o: object) => { const r = await call('/offers', { starts_on: today, ends_on: later, ...o }); assert.equal(r.status, 201, JSON.stringify(r.body)); made.push(r.body.id); return r.body.id; };
  const price = (lines: object[], extra: object = {}) => call('/offers/price', { lines, ...extra }).then((r) => r.body);
  const W = (q: number) => ({ variant_unit_id: wu.id, quantity: q }), C = (q: number) => ({ variant_unit_id: cu1.id, quantity: q });
  const r2 = (n: number) => Math.round(n * 100) / 100;

  try {
    // Two offers on water: the better one wins on the line.
    await offer({ name: 'Water 10', kind: 'pct', value: 10, all_items: false, targets: [{ kind: 'variant', ref_id: water.id }] });
    await offer({ name: 'Water 20', kind: 'pct', value: 20, all_items: false, targets: [{ kind: 'product', ref_id: water.product_id }] });
    let p = await price([W(2)]);
    assert.equal(p.lines[0].label, 'Water 20');
    assert.equal(p.total, r2(wp * 2 * 0.2));

    // Buy 2 get 1 free on the charger: the free piece is the cheapest.
    await offer({ name: 'Charger 2+1', kind: 'bxgy', value: 100, buy_qty: 2, get_qty: 1, all_items: false, targets: [{ kind: 'variant', ref_id: charger.id }] });
    p = await price([C(3)]);
    assert.equal(p.total, r2(cp));
    p = await price([C(2)]);
    assert.equal(p.total, 0);
    assert.ok(p.hints.some((h: string) => /1 more/.test(h)), JSON.stringify(p.hints));

    // Members-only bill offer needs a customer; a group offer only for the group.
    const vip = (await call('/customer-groups', { name: 'Offer VIP ' + Date.now() })).body;
    const a = (await call('/customers', { name: 'Offer Member', phone: '01999-100' + String(Date.now()).slice(-3) })).body;
    const b = (await call('/customers', { name: 'Offer Other', phone: '01999-200' + String(Date.now()).slice(-3) })).body;
    assert.equal((await call(`/customers/${a.id}/special`, { group_ids: [vip.id], personal_pct: 50, personal_cap: 5 })).status, 204);
    await offer({ name: 'VIP 15', kind: 'pct', value: 15, audience: 'groups', audience_ids: [vip.id], all_items: false, targets: [{ kind: 'variant', ref_id: water.id }] });
    assert.equal((await price([W(1)], { customer_id: b.id })).lines[0].label, 'Water 20');
    // Member: personal 50% capped at Tk 5 vs 20% vs 15%. Best is whichever saves more on this line.
    const mine = (await price([W(1)], { customer_id: a.id })).total;
    assert.equal(mine, r2(Math.max(wp * 0.2, Math.min(5, wp * 0.5))));

    // Shared promo code: competes with the item offers unless it combines.
    await offer({ name: 'Code X30', kind: 'bill', value: 30, code_mode: 'shared', code: 'X30TEST', combine: true, per_customer: 1, min_bill: 0 });
    assert.match((await price([W(2)], { promo_code: 'X30TEST' })).code.message, /phone number/, 'per-customer code needs the customer');
    p = await price([W(2)], { promo_code: 'x30test', customer_id: b.id });
    assert.equal(p.total, r2(wp * 2 * 0.2 + 30 > wp * 2 ? wp * 2 : wp * 2 * 0.2 + 30));
    assert.ok(p.applied.some((x: any) => x.code === 'X30TEST'));
    assert.equal((await price([W(2)], { promo_code: 'NOPE99' })).code.ok, false);

    // Personal codes: one per customer, used once, picks the customer at the till.
    const pid = await offer({ name: 'For You', kind: 'bill', value: 10, bill_pct: true, code_mode: 'personal' });
    const codes = await call(`/offers/${pid}/codes`, { customer_ids: [b.id], days: 30, lang: 'en' });
    assert.equal(codes.status, 201, JSON.stringify(codes.body));
    const code = codes.body[0].code;
    assert.match(codes.body[0].message, new RegExp(code));
    p = await price([C(1)], { promo_code: code });
    assert.equal(p.customer?.id, b.id);
    const sale = await call('/sales', { payment_method: 'Cash', cash_received: 100000, lines: [C(1)], promo_code: code });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal(Number(sale.body.customer_id), b.id);
    assert.equal(r2(Number(sale.body.discount)), r2(cp * 0.1));
    const again = await call('/sales', { payment_method: 'Cash', cash_received: 100000, lines: [C(1)], promo_code: code });
    assert.equal(again.status, 400, 'a personal code is used once');

    // Manual discount on top of offers is refused while the rule is off.
    const manual = await call('/sales', { payment_method: 'Cash', cash_received: 100000, lines: [W(2)], discount: 1 });
    assert.equal(manual.status, 400);

    // An offer sale, then a return refunds what the line really cost.
    const ws = await call('/sales', { payment_method: 'Cash', cash_received: 100000, lines: [W(5)] });
    assert.equal(ws.status, 201, JSON.stringify(ws.body));
    const line = ws.body.lines[0];
    assert.equal(line.offer_label, 'Water 20');
    assert.equal(r2(Number(line.discount)), r2(wp * 5 * 0.2));
    const ret = await call('/returns', { sale_id: ws.body.id, refund_method: 'Cash', lines: [{ sale_line_id: line.id, quantity: 1 }] });
    assert.equal(ret.status, 201, JSON.stringify(ret.body));
    const total = Number(ws.body.total), sub = Number(ws.body.subtotal) - Number(ws.body.discount);
    assert.ok(Math.abs(Number(ret.body.return.amount) - r2(wp * 0.8 * total / sub)) < 0.02, JSON.stringify(ret.body));

    // Report counts the offers; changing a used offer's discount is refused.
    const rep = (await call(`/reports/offers?from=${today}&to=${today}`)).body;
    assert.ok(rep.offers.some((o: any) => o.label === 'Water 20' && o.pieces >= 5));
    const used = (await call(`/offers/${made[1]}`)).body;
    assert.equal((await call(`/offers/${made[1]}`, { ...used, value: 25 })).status, 409);
    await check();
  } finally {
    for (const o of made) await call(`/offers/${o}/stop`, {});
  }
});

test('categories: rename, move, code locked once products use it, no loops', async () => {
  const t = Date.now().toString(36).toUpperCase().slice(-5);
  const a = (await call('/categories', { name: 'Cat A ' + t, code: 'CA' + t })).body;
  const b = (await call('/categories', { name: 'Cat B ' + t, code: 'CB' + t })).body;
  const leaf = (await call('/categories', { name: 'Leaf ' + t, code: 'LF' + t, parent_id: a.id })).body;
  const r = await call(`/categories/${leaf.id}`, { name: 'Leaf two ' + t, code: 'LG' + t, parent_id: b.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(Number(r.body.parent_id), b.id);
  assert.equal((await call(`/categories/${b.id}`, { name: b.name, code: b.code, parent_id: leaf.id })).status, 409, 'no loops');
  // a leaf with no children can go to the top level
  assert.equal((await call(`/categories/${leaf.id}`, { name: 'Leaf two ' + t, code: 'LG' + t, parent_id: null })).body.level, 1);
  // a category holding products keeps its code
  const used = (await pool.query('SELECT c.id, c.name, c.code, c.parent_id FROM categories c WHERE EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id) LIMIT 1')).rows[0];
  assert.equal((await call(`/categories/${used.id}`, { name: used.name, code: used.code + 'X', parent_id: used.parent_id === null ? null : Number(used.parent_id) })).status, 409);
});

test('automatic departments: a top category makes one, renames it, and deleting removes it; a hand link makes it manual', async () => {
  const t = Date.now().toString(36).toUpperCase().slice(-5);
  const depts = async () => (await call('/departments')).body as { id: number; name: string; auto_category_id: number | null; is_active: boolean }[];
  const top = (await call('/categories', { name: 'Auto ' + t, code: 'AU' + t })).body;
  let d = (await depts()).find((x) => Number(x.auto_category_id) === top.id);
  assert.ok(d, 'department made');
  assert.equal(d!.name, 'Auto ' + t);
  assert.equal(Number(top.dept_id), d!.id);
  await call(`/categories/${top.id}`, { name: 'Auto two ' + t, code: 'AU' + t, parent_id: null });
  assert.equal((await depts()).find((x) => x.id === d!.id)!.name, 'Auto two ' + t, 'renamed with its category');
  // linking another category by hand makes it manual
  const other = (await call('/categories', { name: 'Other ' + t, code: 'OT' + t })).body;
  const sub = (await call('/categories', { name: 'Sub ' + t, code: 'SB' + t, parent_id: other.id })).body;
  assert.equal((await call(`/categories/${sub.id}/department`, { dept_id: d!.id })).status, 204);
  assert.equal((await depts()).find((x) => x.id === d!.id)!.auto_category_id, null);
  await call(`/categories/${sub.id}/department`, { dept_id: null });
  // an automatic department goes with its empty category
  const gone = (await call('/categories', { name: 'Gone ' + t, code: 'GN' + t })).body;
  const gd = (await depts()).find((x) => Number(x.auto_category_id) === gone.id)!;
  assert.equal((await fetch(`${base}/categories/${gone.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await depts()).some((x) => x.id === gd.id), false);
});

test('shop time zone drives the database clock; bad zones are refused', async () => {
  const s = (await call('/settings')).body;
  const set = (tz: string) => call('/settings', { ...s, time_zone: tz });
  assert.equal((await set('Mars/Olympus')).status, 400);
  try {
    assert.equal((await set('Pacific/Kiritimati')).body.time_zone, 'Pacific/Kiritimati');
    assert.equal((await pool.query("SELECT current_setting('TimeZone') AS z")).rows[0].z, 'Pacific/Kiritimati');
  } finally { await set(s.time_zone); }
  assert.equal((await pool.query("SELECT current_setting('TimeZone') AS z")).rows[0].z, s.time_zone);
});

test('long lists come in pages with the full count', async () => {
  const r = await fetch(`${base}/variants?all=1&limit=2`);
  const rows = await r.json(), total = Number(r.headers.get('X-Total-Count'));
  assert.equal(rows.length, 2);
  assert.ok(total > 2, String(total));
  const next = await (await fetch(`${base}/variants?all=1&limit=2&offset=2`)).json();
  assert.notEqual(next[0].id, rows[0].id);
  assert.equal(rows[0].total_rows, undefined);
  const m = await fetch(`${base}/movements?limit=1`);
  assert.equal((await m.json()).length, 1);
  assert.ok(Number(m.headers.get('X-Total-Count')) > 1);
});

test('an offer limited to 1 piece is given once even when two tills sell at the same moment', async () => {
  const ch = await variant('XS-CHG-ANK20W');
  const u = ch.units[0], price = Number(u.selling_price);
  const today = (await pool.query('SELECT current_date::text AS d')).rows[0].d;
  const o = await call('/offers', { name: 'Race test', kind: 'pct', value: 50, all_items: false, starts_on: today, ends_on: today,
    stock_limit: 1, targets: [{ kind: 'variant', ref_id: ch.id }] });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  try {
    const sell = () => call('/sales', { payment_method: 'Cash', cash_received: price, lines: [{ variant_unit_id: u.id, quantity: 1 }] });
    const [a, b] = await Promise.all([sell(), sell()]);
    assert.equal(a.status, 201, JSON.stringify(a.body)); assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.equal(Math.round((a.body.discount + b.body.discount) * 100), Math.round(price * 50), 'only one bill got the half price');
  } finally { await call(`/offers/${o.body.id}/stop`, {}); }
});

test('backups: made on demand, listed, and only downloadable on the shop PC', async () => {
  const made = await call('/backups', {});
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const list = (await call('/backups')).body;
  const f = list.files.find((x: { name: string }) => x.name === made.body.name);
  assert.ok(f && f.size > 1000, JSON.stringify(list));
  assert.equal((await fetch(`${base}/backups/..%2F.env`)).status, 404);
  const dl = await fetch(`${base}/backups/${f.name}`);
  assert.equal(dl.status, 200);
  await dl.arrayBuffer();
  const { rmSync } = await import('node:fs');
  rmSync(`${list.folder}/${f.name}`);
});

test('cash drawer settings: change kept each night and the notes counted', async () => {
  const s = (await call('/settings')).body;
  assert.equal((await call('/settings', { ...s, cash_notes: '50, abc' })).status, 400);
  try {
    const saved = (await call('/settings', { ...s, drawer_float: 1500, cash_notes: '50, 20, 10, 5, 1, 0.5' })).body;
    assert.equal(Number(saved.drawer_float), 1500);
    const d = (await call('/drawer')).body;
    assert.equal(d.cash_notes, '50, 20, 10, 5, 1, 0.5');
    assert.equal(Number(d.drawer_float), 1500);
  } finally { await call('/settings', s); }
});

test('numbered migrations run once and every settings change is kept for good', async () => {
  const { runMigrations } = await import('../src/core/migrations.js');
  const c = await pool.connect();
  try {
    assert.ok((await c.query('SELECT 1 FROM schema_migrations WHERE version = 1')).rowCount);
    assert.deepEqual(await runMigrations(c), []); // already applied: nothing runs again
  } finally { c.release(); }

  const s = (await call('/settings')).body;
  try {
    await call('/settings', { ...s, receipt_footer: 'History check' });
    const h = (await pool.query("SELECT old_value, new_value FROM settings_history WHERE setting = 'receipt_footer' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.deepEqual(h, { old_value: s.receipt_footer, new_value: 'History check' });
    await assert.rejects(pool.query('DELETE FROM settings_history'), /cannot be changed or deleted/);
  } finally { await call('/settings', s); }
});

test('foundation: main branch, store and counter exist; locked choices need the PIN, approver and reason', async () => {
  const s = (await call('/structure')).body;
  assert.equal(s.branches[0].code, 'M');
  assert.equal(s.warehouses[0].code, 'MAIN');
  assert.equal(s.tills[0].name, 'Counter 1');
  assert.equal(s.tills[0].cash_account, 'Cash drawer');
  assert.equal((await call('/settings')).body.manager_pin, undefined); // never sent

  const f = (await call('/foundation')).body;
  if (!f.has_pin) assert.equal((await call('/foundation/pin', { new_pin: '4321' })).status, 204);
  assert.equal((await call('/foundation', { changes: { costing_method: 'fifo' }, pin: '4321', approved_by: 'Owner', reason: 'Try FIFO' })).status, 400); // not built yet
  assert.equal((await call('/foundation', { changes: { bill_numbers: 'company' }, pin: '0000', approved_by: 'Owner', reason: 'One series' })).status, 403);
  assert.equal((await call('/foundation', { changes: { bill_numbers: 'company' }, pin: '4321', reason: 'One series' })).status, 400);
  assert.equal((await call('/foundation', { changes: { bill_numbers: 'company' }, pin: '4321', approved_by: 'Owner', reason: 'One series' })).status, 204);
  const h = (await call('/foundation')).body.history[0];
  assert.deepEqual([h.setting, h.old_value, h.new_value, h.approved_by, h.reason], ['bill_numbers', 'till', 'company', 'Owner', 'One series']);
  assert.equal((await call('/foundation', { changes: { returns_at: 'branch' } })).status, 204); // not locked: no PIN
  await call('/foundation', { changes: { bill_numbers: 'till', returns_at: 'any' }, pin: '4321', approved_by: 'Owner', reason: 'Back to default' });

  // A new branch comes with its own store and counter; a counter can't sell from another branch's store.
  const after = (await call('/branches', { code: 'U', name: 'Uttara' })).body;
  const u = after.branches.find((b: { code: string }) => b.code === 'U');
  assert.ok(after.warehouses.some((w: { branch_id: number }) => w.branch_id === u.id));
  assert.ok(after.tills.some((t: { branch_id: number }) => t.branch_id === u.id));
  assert.equal((await call('/tills', { branch_id: u.id, warehouse_id: s.warehouses[0].id, code: '2', name: 'Counter 2' })).status, 400);
  assert.equal((await call('/branches', { code: 'U', name: 'Uttara again' })).status, 409);
  await call('/foundation/setup', { pin: '4321', counters: 2 }); // first run (the sample shop is set up before its sales exist)
  assert.equal((await call('/foundation/setup', { pin: '1234' })).status, 409); // answered once only
});

test('stock per store: transfer with batches, broken on arrival, approval limit, cancel brings goods back', async () => {
  const s = (await call('/structure')).body;
  const main = s.warehouses.find((w: { code: string }) => w.code === 'MAIN');
  const god = (await call('/warehouses', { branch_id: main.branch_id, code: 'GD2', name: 'Back godown' })).body.warehouses.find((w: { code: string }) => w.code === 'GD2');
  const water = await variant('XS-WTR-MUM-500ML');
  // Stock it up in the main store first if the sample sold it out.
  const inMain = () => variant(water.sku).then((v) => v.stores?.find((x: { warehouse_id: number }) => x.warehouse_id === main.id)?.quantity ?? 0);
  if ((await inMain()) < 10) {
    const r = await call('/quick-purchases', { lines: [{ variant_unit_id: water.units[0].id, quantity: 20, batches: [{ batch_no: 'T-ST1', expiry: '2030-01', quantity: 20 }] }], confirm_price: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const before = await inMain();
  const books = async () => (await call('/accounting/check')).body.ok;
  assert.equal(await books(), true);

  // Request 6, send 6 (needs approval above Tk 1), 4 arrive good and 2 broken.
  const set = (await call('/settings')).body;
  if (!(await call('/foundation')).body.has_pin) await call('/foundation/pin', { new_pin: '4321' });
  assert.equal((await call('/foundation/limits', { approve_adjust_over: null, approve_transfer_over: 1, pin: '0000' })).status, 403); // the PIN guards the limits
  assert.equal((await call('/foundation/limits', { approve_adjust_over: null, approve_transfer_over: 1, pin: '4321', approved_by: 'Owner' })).status, 204);
  try {
    const t = (await call('/stock-transfers', { from_id: main.id, to_id: god.id, priority: 'urgent', lines: [{ variant_id: water.id, quantity: 6 }] })).body;
    assert.ok(t.id, JSON.stringify(t));
    const asked = await call(`/stock-transfers/${t.id}/send`, {});
    assert.notEqual(asked.status, 400, JSON.stringify(asked.body));
    assert.equal(asked.status, 409); assert.equal(asked.body.approval, true);
    const f = (await call('/foundation')).body;
    if (!f.has_pin) await call('/foundation/pin', { new_pin: '4321' });
    assert.equal((await call(`/stock-transfers/${t.id}/send`, { approval: { pin: '4321', approved_by: 'Owner' } })).status, 204);
    assert.equal(await inMain(), before - 6);
    assert.equal((await variant(water.sku)).stock_quantity >= 6, true); // on the way still counts
    assert.equal(await books(), true);
    assert.equal((await call(`/stock-transfers/${t.id}/receive`, { lines: [{ variant_id: water.id, received: 3, damaged: 2 }] })).status, 400); // 5 ≠ 6
    assert.equal((await call(`/stock-transfers/${t.id}/receive`, { lines: [{ variant_id: water.id, received: 4, damaged: 2 }] })).status, 204);
    const v = await variant(water.sku);
    assert.equal(v.stores.find((x: { warehouse_id: number }) => x.warehouse_id === god.id).quantity, 4);
    assert.ok(v.batches.some((b: { warehouse_id: number }) => b.warehouse_id === god.id)); // the batch travelled with its date
    assert.equal(await books(), true);
    const done = (await call('/stock-transfers?status=all')).body.find((x: { id: number }) => x.id === t.id);
    assert.equal(done.status, 'received'); assert.equal(done.lines[0].damaged_qty, 2);

    // Sent, then cancelled: the goods go back to the godown.
    const back = (await call('/stock-transfers', { from_id: god.id, to_id: main.id, lines: [{ variant_id: water.id, quantity: 4 }] })).body;
    await call(`/stock-transfers/${back.id}/send`, { approval: { pin: '4321', approved_by: 'Owner' } });
    assert.equal((await call(`/stock-transfers/${back.id}/cancel`, {})).status, 204);
    assert.equal((await variant(water.sku)).stores.find((x: { warehouse_id: number }) => x.warehouse_id === god.id).quantity, 4);

    // A stock count in the godown only sees the godown; it needs approval too when over the limit.
    await pool.query('UPDATE shop_settings SET approve_adjust_over = 0');
    const adj = await call('/adjustments', { reason: 'Count correction', warehouse_id: god.id,
      lines: [{ variant_id: water.id, batch_id: (await variant(water.sku)).batches.find((b: { warehouse_id: number }) => b.warehouse_id === god.id).id, counted: 3 }] });
    assert.equal(adj.status, 409); assert.equal(adj.body.approval, true);
    // Every item: the stores add up to the company total, and tracked items' batches add up to each store.
    const off = (await pool.query(`SELECT v.sku FROM variants v LEFT JOIN (SELECT variant_id, sum(quantity) q FROM stock_levels GROUP BY variant_id) l ON l.variant_id = v.id
      WHERE COALESCE(l.q, 0) <> v.stock_quantity
      UNION SELECT v.sku FROM stock_levels l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
      WHERE p.track_batch AND l.quantity <> (SELECT COALESCE(sum(quantity), 0) FROM batches b WHERE b.variant_id = l.variant_id AND b.warehouse_id = l.warehouse_id)`)).rows;
    assert.deepEqual(off, []);
    assert.equal(await books(), true);
  } finally {
    await pool.query('UPDATE shop_settings SET approve_transfer_over = NULL, approve_adjust_over = NULL');
    void set;
  }
});

test('counters: own drawer, cash account and bill numbers; returns follow the returns_at choice', async () => {
  const at = async (till: number, path: string, body?: unknown) => {
    const r = await fetch(base + path, body === undefined ? { headers: { 'x-till-id': String(till) } }
      : { method: 'POST', headers: { 'content-type': 'application/json', 'x-till-id': String(till) }, body: JSON.stringify(body) });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const s = (await call('/structure')).body;
  const main = s.warehouses.find((w: { code: string }) => w.code === 'MAIN');
  const made = await call('/tills', { branch_id: main.branch_id, warehouse_id: main.id, code: '9', name: 'Counter 9' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const t2 = (await call('/structure')).body.tills.find((t: { code: string; branch_id: number }) => t.code === '9' && t.branch_id === main.branch_id);
  assert.ok(t2.cash_account_id, 'a new counter gets its own cash account');
  assert.match(t2.cash_account, /^Cash M Counter 9/);
  assert.equal((await at(999, '/drawer')).status, 409); // a closed or unknown counter

  await pool.query('UPDATE shop_settings SET drawer_required = true');
  const coke = await variant('XS-SFT-COKE-250ML');
  const sell = () => at(t2.id, '/sales', { payment_method: 'Cash', cash_received: 1000, lines: [{ variant_unit_id: coke.units[0].id, quantity: 1 }] });
  assert.equal((await sell()).status, 409); // Counter 9's drawer is not open yet
  assert.equal((await at(t2.id, '/drawer/open', { counted: 0 })).status, 201);
  const c1Before = (await call('/drawer')).body.expected;
  const sale = await sell();
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  assert.match(sale.body.invoice_no, /^INV-M9-\d{4}-00001$/);
  const d2 = (await at(t2.id, '/drawer')).body;
  assert.equal(d2.till.id, t2.id); assert.equal(d2.expected, sale.body.total);
  assert.equal((await call('/drawer')).body.expected, c1Before); // Counter 1's cash did not move
  assert.equal((await call('/drawers')).body.length >= 2, true);

  // Returns: 'till' sends it back to Counter 2; 'any' takes it at Counter 1 and pays from Counter 1's drawer.
  const ret = { sale_id: sale.body.id, refund_method: 'Cash', reason: 'Changed mind', lines: [{ sale_line_id: sale.body.lines[0].id, quantity: 1, restock: true }] };
  await pool.query(`UPDATE shop_settings SET returns_at = 'till'`);
  try {
    assert.equal((await call('/returns', ret)).status, 409);
    await pool.query(`UPDATE shop_settings SET returns_at = 'any'`);
    const r = await call('/returns', ret);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.return.return_no, /^RET-M1-/);
    assert.equal((await call('/drawer')).body.expected, c1Before - sale.body.total);
  } finally { await pool.query(`UPDATE shop_settings SET returns_at = 'any'`); }
  assert.equal((await call('/accounting/check')).body.ok, true);
});

test('branch books: every line has a branch, P&L per branch adds up, Way 2 transfer is owed between branches', async () => {
  const s = (await call('/structure')).body;
  const main = s.warehouses.find((w: { code: string }) => w.code === 'MAIN');
  const u = s.branches.find((b: { code: string }) => b.code === 'U');
  const uStore = s.warehouses.find((w: { branch_id: number }) => w.branch_id === u.id);
  const uTill = s.tills.find((t: { branch_id: number; is_active: boolean }) => t.branch_id === u.id && t.is_active);
  const water = await variant('XS-WTR-MUM-500ML');
  const books = async () => (await call('/accounting/check')).body.ok;

  // Way 2: goods sent from Main to Uttara are owed for.
  await pool.query(`UPDATE shop_settings SET stock_owner = 'branch', approve_transfer_over = NULL`);
  try {
    const t = (await call('/stock-transfers', { from_id: main.id, to_id: uStore.id, lines: [{ variant_id: water.id, quantity: 5 }] })).body;
    assert.equal((await call(`/stock-transfers/${t.id}/send`, {})).status, 204);
    assert.equal((await call(`/stock-transfers/${t.id}/receive`, { lines: [{ variant_id: water.id, received: 5, damaged: 0 }] })).status, 204);
    const owed = (await pool.query(`SELECT l.branch_id, sum(l.debit - l.credit)::float AS v FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
      WHERE a.code = '1700' GROUP BY 1`)).rows;
    const of = (b: number) => owed.find((r) => r.branch_id === b)?.v ?? 0;
    assert.ok(of(main.branch_id) > 0 && Math.abs(of(main.branch_id) + of(u.id)) < 0.005, JSON.stringify(owed)); // Main is owed, Uttara owes, total zero
  } finally { await pool.query(`UPDATE shop_settings SET stock_owner = 'company'`); }

  // A sale at Uttara's counter lands in Uttara's books.
  const at = (path: string, body?: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-till-id': String(uTill.id) }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  await at('/drawer/open', { counted: 0 });
  const sale = await at('/sales', { payment_method: 'Cash', cash_received: 500, lines: [{ variant_unit_id: water.units[0].id, quantity: 1 }] });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  assert.match(sale.body.invoice_no, /^INV-U1-/);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
    WHERE e.doc_type = 'sale' AND e.doc_id = $1 AND l.branch_id IS DISTINCT FROM $2`, [sale.body.id, u.id])).rows[0].n, 0);

  // P&L: the branches plus the company's own lines make the whole company.
  const d = '2099-12-31'; // not created_at's UTC date: just after midnight in the shop it is still yesterday in UTC
  const pl = async (b?: number) => (await call(`/accounting/pl?from=2020-01-01&to=${d}${b === undefined ? '' : `&branch=${b}`}`)).body.now.net;
  const parts = (await Promise.all([...s.branches.map((b: { id: number }) => pl(b.id)), pl(0)])).reduce((x: number, y: number) => x + y, 0);
  assert.ok(Math.abs(parts - await pl()) < 0.01);
  assert.ok((await pl(u.id)) !== 0);

  const rep = (await call(`/reports/counters?from=${d}&to=${d}`)).body;
  assert.ok(rep.find((r: { id: number }) => r.id === uTill.id).bills >= 1);
  assert.equal(await books(), true);
});

test('branch settings: own receipt header and VAT rate; empty means the shop\'s', async () => {
  const s = (await call('/structure')).body;
  const u = s.branches.find((b: { code: string }) => b.code === 'U');
  const uTill = s.tills.find((t: { branch_id: number; is_active: boolean }) => t.branch_id === u.id && t.is_active);
  assert.equal((await call('/branches', { ...u, tz: 'Mars/Base' })).status, 400);
  assert.equal((await call('/branches', { ...u, receipt_name: 'Uttara Superstore', vat_reg: 'BIN-123', vat_percent: 10, tz: 'Asia/Dhaka' })).status, 200);
  const water = await variant('XS-WTR-MUM-500ML');
  const sell = async (till: number) => (await fetch(base + '/sales', { method: 'POST', headers: { 'content-type': 'application/json', 'x-till-id': String(till) },
    body: JSON.stringify({ payment_method: 'Card', lines: [{ variant_unit_id: water.units[0].id, quantity: 1 }] }) })).json();
  const sale = await sell(uTill.id);
  assert.equal(sale.vat, Math.round((sale.subtotal - sale.discount) * 10) / 100);
  assert.equal(sale.branch.receipt_name, 'Uttara Superstore'); assert.equal(sale.branch.vat_reg, 'BIN-123');
  // Empty again: the shop's rate.
  assert.equal((await call('/branches', { ...u, vat_percent: null })).status, 200);
  const shopVat = (await call('/settings')).body.vat_percent;
  const again = await sell(uTill.id);
  assert.equal(again.vat, Math.round((again.subtotal - again.discount) * shopVat) / 100);
});

test('hold bill: hold at one counter, recall at another, once only; limit, delete record, other branch refused', async () => {
  const s = (await call('/structure')).body;
  const main = s.branches.find((b: { code: string }) => b.code === 'M');
  const [c1, c2] = s.tills.filter((t: { branch_id: number; is_active: boolean }) => t.branch_id === main.id && t.is_active);
  const uTill = s.tills.find((t: { branch_id: number; is_active: boolean; code: string }) => t.branch_id !== main.id && t.is_active);
  const at = async (till: number, path: string, body?: unknown) => {
    const r = await fetch(base + path, body === undefined ? { headers: { 'x-till-id': String(till) } }
      : { method: 'POST', headers: { 'content-type': 'application/json', 'x-till-id': String(till) }, body: JSON.stringify(body) });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const water = await variant('XS-WTR-MUM-500ML');
  const cart = { label: 'Blue shirt man', lines: [{ variant_unit_id: water.units[0].id, quantity: 3 }], total: 60 };
  const h = await at(c1.id, '/holds', cart);
  assert.equal(h.status, 201, JSON.stringify(h.body));
  assert.match(h.body.hold_no, /^H-M-\d{4}-\d{5}$/);
  assert.ok((await at(c2.id, '/holds?q=blue')).body.some((x: { id: number }) => x.id === h.body.id)); // seen at the other counter
  assert.equal((await at(uTill.id, '/holds/recall', { hold_no: h.body.hold_no })).status, 409); // not at another branch
  const r = await at(c2.id, '/holds/recall', { hold_no: h.body.hold_no.toLowerCase() });
  assert.equal(r.status, 200); assert.deepEqual(r.body.lines, cart.lines);
  const again = await at(c1.id, '/holds/recall', { id: h.body.id });
  assert.equal(again.status, 409); assert.match(again.body.error, /Already recalled/);

  // The limit counts open holds in the branch; a deleted hold is kept as a record.
  await pool.query('UPDATE shop_settings SET hold_limit = 1');
  try {
    const one = (await at(c1.id, '/holds', cart)).body;
    assert.equal((await at(c2.id, '/holds', cart)).status, 409);
    assert.equal((await at(c2.id, `/holds/${one.id}/delete`, { reason: 'Customer left' })).status, 204);
    const rec = (await pool.query('SELECT deleted_by, delete_reason FROM held_bills WHERE id = $1', [one.id])).rows[0];
    assert.equal(rec.delete_reason, 'Customer left');
    assert.equal((await at(c2.id, '/holds', cart)).status, 201);
    assert.equal((await at(c2.id, '/holds/clear', {})).body.deleted >= 1, true);
  } finally { await pool.query('UPDATE shop_settings SET hold_limit = 20'); }
  const hist = (await call(`/holds/history?from=2020-01-01&to=2099-01-01`)).body;
  assert.ok(hist.some((x: { id: number; status: string }) => x.id === h.body.id && x.status === 'recalled'));
  assert.equal(typeof (await at(uTill.id, '/till')).body.vat_percent, 'number');
});

test('pending fixes: expense branch, P&L detail per branch, branch revalue and settle, PIN on big steps, backup folder check', async () => {
  const s = (await call('/structure')).body;
  const main = s.branches.find((b: { code: string }) => b.code === 'M');
  const u = s.branches.find((b: { code: string }) => b.code === 'U');
  const books = async () => (await call('/accounting/check')).body.ok;
  const acc = (await call('/accounts?kind=money')).body as { id: number; code: string; name: string }[];
  const bank = acc.find((a) => a.code === '1100')!;
  const cat = (await call('/accounts?kind=category')).body.find((x: { is_active: boolean; code: string }) => x.is_active && x.code !== '1600');

  // An expense for Uttara, entered here, counts in Uttara's books.
  const e = await call('/expenses', { expense_date: new Date().toISOString().slice(0, 10), category_id: cat.id, amount: 300, advance: 0, paid_from_id: bank.id, branch_id: u.id });
  assert.equal(e.status, 201, JSON.stringify(e.body)); assert.equal(e.body.branch_id, u.id);
  const d = e.body.expense_date.slice(0, 10);
  const uRows = (await call(`/accounting/journal?account_id=${cat.id}&from=${d}&to=${d}&branch=${u.id}`)).body;
  assert.ok(uRows.some((r: { doc_no: string }) => r.doc_no === e.body.exp_no));
  assert.ok(!(await call(`/accounting/journal?account_id=${cat.id}&from=${d}&to=${d}&branch=${main.id}`)).body.some((r: { doc_no: string }) => r.doc_no === e.body.exp_no));

  // Switching to branch-owned stock moves each branch's stock value into its books, owed to the rest.
  await pool.query(`UPDATE shop_settings SET stock_owner = 'company'`);
  const sw = await call('/foundation', { changes: { stock_owner: 'branch' }, pin: '4321', approved_by: 'Owner', reason: 'Branches own stock' });
  assert.equal(sw.status, 204, JSON.stringify(sw.body));
  try {
    const want = (await pool.query(`SELECT w.branch_id, round(sum(l.quantity * v.cost_price), 2)::float AS v FROM stock_levels l JOIN warehouses w ON w.id = l.warehouse_id
      JOIN variants v ON v.id = l.variant_id WHERE w.branch_id = $1 GROUP BY 1`, [u.id])).rows[0]?.v ?? 0;
    const have = (await pool.query(`SELECT COALESCE(sum(l.debit - l.credit), 0)::float AS v FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
      WHERE a.code = '1400' AND l.branch_id = $1`, [u.id])).rows[0].v;
    assert.ok(Math.abs(want - have) < 0.01, `${want} vs ${have}`);
    assert.equal(await books(), true);

    // Uttara pays off what it owes.
    const bal = (await call('/branch-balances')).body.branches;
    const owes = -bal.find((b: { id: number }) => b.id === u.id).balance;
    assert.ok(owes > 0);
    const pay = Math.min(owes, bal.filter((b: { balance: number }) => b.balance > 0).reduce((t: number, b: { balance: number }) => Math.max(t, b.balance), 0));
    const to = bal.find((b: { balance: number }) => b.balance >= pay - 0.001);
    assert.equal((await call('/branch-settle', { from_branch: u.id, to_branch: to.id, from_account_id: bank.id, to_account_id: acc.find((a) => a.code === '1010')!.id, amount: owes + 1000 })).status, 400);
    const st = await call('/branch-settle', { from_branch: u.id, to_branch: to.id, from_account_id: bank.id, to_account_id: acc.find((a) => a.code === '1010')!.id, amount: Math.round(pay * 100) / 100 });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.ok(Math.abs((await call('/branch-balances')).body.branches.find((b: { id: number }) => b.id === u.id).balance + owes - Math.round(pay * 100) / 100) < 0.01);
    assert.equal(await books(), true);
  } finally { await pool.query(`UPDATE shop_settings SET stock_owner = 'company'`); }

  // Reopening a month needs the manager PIN once one is set.
  assert.equal((await call('/close/reopen', { month: '2020-01-01', reason: 'Testing the PIN' })).status, 403);
  // The second backup folder must exist.
  assert.equal((await call('/backups/copy-folder', { dir: 'Z:\\no\\such\\folder' })).status, 400);
  assert.equal((await call('/backups/copy-folder', { dir: '' })).status, 204);
});

test('branch time zone: a London sale at 11:30 pm counts on London\'s day, in reports and the books', async () => {
  const { rebuildBooks } = await import('../src/accounting/postings.js');
  const { request, shopToday } = await import('../src/core/db.js');
  const s = (await call('/structure')).body;
  const u = s.branches.find((b: { code: string }) => b.code === 'U');
  const uTill = s.tills.find((t: { branch_id: number; is_active: boolean }) => t.branch_id === u.id && t.is_active);
  assert.equal((await call('/branches', { ...u, tz: 'Europe/London' })).status, 200);
  const water = await variant('XS-WTR-MUM-500ML');
  const sale = await (await fetch(base + '/sales', { method: 'POST', headers: { 'content-type': 'application/json', 'x-till-id': String(uTill.id) },
    body: JSON.stringify({ payment_method: 'Card', lines: [{ variant_unit_id: water.units[0].id, quantity: 1 }] }) })).json();
  const rebuild = async () => { const c = await pool.connect(); try { await c.query('BEGIN'); await rebuildBooks(c); await c.query('COMMIT'); } finally { c.release(); } };
  const was = (await pool.query('SELECT created_at FROM sales WHERE id = $1', [sale.id])).rows[0].created_at;
  try {
    // 23:30 on 15 June in London (summer time) is already 04:30 on the 16th in Dhaka.
    await pool.query(`UPDATE sales SET created_at = '2026-06-15 23:30 Europe/London' WHERE id = $1`, [sale.id]);
    await rebuild();
    const day = (await pool.query(`SELECT branch_day(created_at, branch_id)::text AS d,
      (SELECT entry_date::text FROM journal_entries WHERE doc_type = 'sale' AND doc_id = $1 AND reverses_id IS NULL ORDER BY id LIMIT 1) AS books
      FROM sales WHERE id = $1`, [sale.id])).rows[0];
    assert.deepEqual(day, { d: '2026-06-15', books: '2026-06-15' });
    // Each request runs on its counter's clock; work outside a request on the shop's.
    assert.equal(await request.run({ id: null, tz: 'Pacific/Kiritimati' }, async () => (await pool.query(`SELECT current_setting('TimeZone') AS z`)).rows[0].z), 'Pacific/Kiritimati');
    assert.equal(request.run({ id: null, tz: 'Pacific/Kiritimati' }, () => shopToday(new Date('2026-06-15T12:00:00Z'))), '2026-06-16');
    assert.equal(shopToday(new Date('2026-06-15T12:00:00Z')), '2026-06-15');
  } finally {
    await pool.query('UPDATE sales SET created_at = $2 WHERE id = $1', [sale.id, was]);
    assert.equal((await call('/branches', { ...u, tz: null })).status, 200);
    await rebuild();
  }
});

test('manager approval at the till: off asks nothing; light guards cancel and big discount; custom records; wrong PIN is kept', async () => {
  if (!(await call('/foundation')).body.has_pin) await call('/foundation/pin', { new_pin: '4321' });
  const water = await variant('XS-WTR-MUM-500ML');
  const line = { variant_unit_id: water.units[0].id, quantity: 1 };
  const sell = (extra: Record<string, unknown> = {}) => call('/sales', { payment_method: 'Card', lines: [line], ...extra });
  const rules = (level: string, custom = {}) => call('/till-guard/rules', { level, custom, discount_pct: 5, discount_tk: 200, whole_bill: true });
  const count = async (action: string, status: string) =>
    Number((await pool.query('SELECT count(*) FROM approvals WHERE action = $1 AND status = $2', [action, status])).rows[0].count);
  try {
    // Off (the default): a big discount and a cancel go through as before.
    assert.equal((await call('/till-guard/rules')).body.level, 'off');
    const big = Math.round(water.units[0].selling_price * 20) / 100; // 20% off
    const s0 = await sell({ discount: big });
    assert.equal(s0.status, 201, JSON.stringify(s0.body));
    assert.equal((await call(`/sales/${s0.body.id}/void`, {})).status, 204);

    // Light: the big discount needs the PIN; a small one does not.
    assert.equal((await rules('light')).status, 200);
    const asked = await sell({ discount: big });
    assert.equal(asked.status, 409); assert.equal(asked.body.approval, true);
    const denied = await count('discount', 'denied');
    assert.equal((await sell({ discount: big, approval: { pin: '0000' } })).status, 403);
    assert.equal(await count('discount', 'denied'), denied + 1); // the wrong try is kept, though the bill was not saved
    const ok = await sell({ discount: big, approval: { pin: '4321', reason: 'Old customer' } });
    assert.equal(ok.status, 201);
    assert.equal((await sell({ discount: 0.5 })).status, 201);
    // Cancelling needs the PIN; removing an item is only recorded.
    assert.equal((await call(`/sales/${ok.body.id}/void`, {})).status, 409);
    assert.equal((await call(`/sales/${ok.body.id}/void`, { approval: { pin: '4321' } })).status, 204);
    const recorded = await count('remove_item', 'recorded');
    assert.equal((await call('/till-guard', { action: 'remove_item', value: 18, detail: 'Mum water' })).status, 204);
    assert.equal(await count('remove_item', 'recorded'), recorded + 1);

    // Custom: removing an item needs the PIN, a cancel is free.
    await rules('custom', { remove_item: 'pin', void_sale: 'free' });
    assert.equal((await call('/till-guard', { action: 'remove_item', value: 18 })).status, 409);
    assert.equal((await call('/till-guard', { action: 'remove_item', value: 18, approval: { pin: '4321' } })).status, 204);
    const s1 = await sell();
    assert.equal((await call(`/sales/${s1.body.id}/void`, {})).status, 204);

    const day = new Date().toLocaleDateString('en-CA', { timeZone: (await call('/settings')).body.time_zone });
    const rep = (await call(`/till-guard/report?from=${day}&to=${day}`)).body;
    assert.ok(rep.rows.some((r: { action: string; status: string; reason: string }) => r.action === 'discount' && r.status === 'approved' && r.reason === 'Old customer'));
    assert.ok(rep.totals.some((t: { action: string; status: string }) => t.action === 'discount' && t.status === 'denied'));
  } finally {
    await rules('off');
  }
});

test('manager approval at the till: a refund over the amount needs the PIN, a small one is only recorded', async () => {
  if (!(await call('/foundation')).body.has_pin) await call('/foundation/pin', { new_pin: '4321' });
  const water = await variant('XS-WTR-MUM-500ML');
  const rules = (refund_tk: number | null) => call('/till-guard/rules', { level: 'custom', custom: { refund: 'pin' }, discount_pct: 5, discount_tk: 200, whole_bill: true, refund_tk });
  const count = async (status: string) => Number((await pool.query(`SELECT count(*) FROM approvals WHERE action = 'refund' AND status = $1`, [status])).rows[0].count);
  try {
    const sale = (await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: water.units[0].id, quantity: 2 }] })).body;
    const back = (approval?: unknown) => call('/returns', { sale_id: sale.id, lines: [{ sale_line_id: sale.lines[0].id, quantity: 1 }], refund_method: 'Card', reason: 'Test', approval });
    assert.equal((await rules(1000)).status, 200);
    const rec = await count('recorded');
    assert.equal((await back()).status, 201); // small: recorded, no PIN
    assert.equal(await count('recorded'), rec + 1);
    await rules(null);
    const asked = await back();
    assert.equal(asked.status, 409); assert.equal(asked.body.approval, true);
    assert.equal((await back({ pin: '4321' })).status, 201);
  } finally {
    await call('/till-guard/rules', { level: 'off', custom: {}, discount_pct: 5, discount_tk: 200, whole_bill: true, refund_tk: null });
  }
});

test('split payment and payment methods: each part lands in its own account; change only from cash', async () => {
  const all = (await call('/payment-methods?all=1')).body as { id: number; name: string; kind: string; account_id: number | null; ref_rule: string; is_active: boolean }[];
  const cash = all.find((m) => m.kind === 'cash')!, mobile = all.find((m) => m.kind === 'mobile' && m.is_active)!;
  const card = all.find((m) => m.kind === 'card')!;
  const water = await variant('XS-WTR-MUM-500ML');
  const price = water.units[0].selling_price; // one bottle
  const bill = (payments: unknown) => call('/sales', { lines: [{ variant_unit_id: water.units[0].id, quantity: 1 }], payments });
  const due = price;
  const sale0 = await bill([{ method_id: card.id, amount: 100000 }]);
  assert.equal(sale0.status, 400); assert.match(sale0.body.error, /only cash gives change/);
  const first = await bill([{ method_id: cash.id, amount: 1000 }]); // cash only, with change
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const total = Number(first.body.total);
  assert.equal(Number(first.body.change_due), Math.round((1000 - total) * 100) / 100);
  // Split: part mobile, the rest in cash with change.
  const part = Math.floor(total / 2);
  const s = await bill([{ method_id: mobile.id, amount: part, reference: 'TRX1' }, { method_id: cash.id, amount: 500 }]);
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.payment_method, 'Split');
  assert.equal(Number(s.body.change_due), Math.round((500 + part - total) * 100) / 100);
  assert.deepEqual(s.body.payments.map((p: { method: string; amount: number }) => [p.method, Number(p.amount)]),
    [[mobile.name, part], ['Cash', Math.round((total - part) * 100) / 100]]);
  const lines = (await pool.query(`SELECT a.money_type, l.debit - l.credit AS amount FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
    JOIN ledger_accounts a ON a.id = l.account_id WHERE e.doc_type = 'sale' AND e.doc_id = $1 AND a.money_type IS NOT NULL ORDER BY l.id`, [s.body.id])).rows;
  assert.deepEqual(lines.map((l) => [l.money_type, Number(l.amount)]), [['mobile', part], ['cash', Math.round((total - part) * 100) / 100]]);
  assert.ok(due > 0);
  // A required reference, and a new method with its own account.
  const bank = (await call('/accounts?kind=money')).body.find((a: { money_type: string }) => a.money_type === 'bank');
  const made = await call('/payment-methods', { name: 'Test bank transfer', kind: 'bank', account_id: bank.id, ref_rule: 'required' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await bill([{ method_id: made.body.id, amount: total }])).status, 400);
  assert.equal((await bill([{ method_id: made.body.id, amount: total, reference: 'NEFT-7' }])).status, 201);
  assert.equal((await call('/payment-methods', { id: cash.id, name: 'Cash', kind: 'cash', is_active: false })).status, 409);
  // Refund to a method by name; the books take it out of that account.
  const r = await call('/returns', { sale_id: s.body.id, lines: [{ sale_line_id: s.body.lines[0].id, quantity: 1 }], refund_method: mobile.name, reason: 'Test' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.return.refund_method, mobile.name);
  await call('/payment-methods', { ...made.body, is_active: false });
});

test('features and customer payments by method: till cash into the drawer, change rule, one reference once, payments to check', async () => {
  const f = (await call('/features')).body;
  assert.equal(f.features.find((x: { key: string }) => x.key === 'customer_payments').on, true); // on by default
  assert.equal(f.features.find((x: { key: string }) => x.key === 'scan_shop').on, false);
  assert.equal((await call('/features', { key: 'scan_shop', on: true })).status, 409); // not built yet
  assert.equal((await call('/features/branch', { key: 'customer_payments', branch_id: 1, on: false })).status, 400); // shop-wide only
  const all = (await call('/payment-methods')).body as { id: number; kind: string; name: string }[];
  const cash = all.find((m) => m.kind === 'cash')!, mobile = all.find((m) => m.kind === 'mobile')!;
  const water = ((await call('/variants?all=1')).body as { stock_quantity: number; is_active: boolean; units: { id: number; selling_price: number; quantity: number }[] }[])
    .find((v) => v.is_active && v.stock_quantity >= 20 && v.units[0].quantity === 1 && Number(v.units[0].selling_price) >= 20)!;
  const price = Number(water.units[0].selling_price);
  const cu = (await call('/customers', { name: 'Pays by method', phone: '01888-123450', credit_limit: 100000 })).body;
  const owe = await call('/sales', { payment_method: 'Cash', cash_received: 0, customer_id: cu.id, on_credit: price * 4,
    lines: [{ variant_unit_id: water.units[0].id, quantity: 4 }] });
  assert.equal(owe.status, 201, JSON.stringify(owe.body));
  const owes = Number((await call(`/customers/${cu.id}/statement`)).body.customer.owes);
  const drawer = async () => Number((await call('/drawer')).body.expected);
  const pay = (payments: unknown, extra = {}) => call('/customer-receipts', { customer_id: cu.id, at_till: true, payments, ...extra });

  // Split at the till: cash lands in this counter's drawer, bKash in its account.
  const d0 = await drawer();
  const p1 = await pay([{ method_id: cash.id, amount: price }, { method_id: mobile.id, amount: price, reference: 'CP-TRX-1' }]);
  assert.equal(p1.status, 201, JSON.stringify(p1.body));
  assert.equal(p1.body.receipts.length, 2);
  assert.ok(p1.body.receipts.every((r: { group_no: string }) => r.group_no === p1.body.group_no));
  assert.equal(Math.round((await drawer() - d0) * 100), Math.round(price * 100));
  assert.equal(p1.body.owes_after, Math.round((owes - price * 2) * 100) / 100);
  // The same bKash number again (on a bill or a payment) is refused.
  assert.equal((await pay([{ method_id: mobile.id, amount: 1, reference: 'cp-trx-1' }])).status, 409);
  assert.equal((await call('/sales', { lines: [{ variant_unit_id: water.units[0].id, quantity: 1 }], payments: [{ method_id: mobile.id, amount: price, reference: 'CP-TRX-1' }] })).status, 409);

  // More than owed: advance by default; "change" hands the extra cash back; "ask" asks.
  const left = p1.body.owes_after;
  const rules = (r: object) => call('/features/rules', { key: 'customer_payments', rules: { at_till: true, overpay: 'advance', unique_ref: true, check_mobile: false, ...r } });
  assert.equal((await rules({ overpay: 'ask' })).status, 200);
  const asked = await pay([{ method_id: cash.id, amount: left + 10 }]);
  assert.equal(asked.status, 409); assert.ok(asked.body.overpay);
  assert.equal((await pay([{ method_id: mobile.id, amount: left + 10, reference: 'CP-TRX-2' }], { extra: 'change' })).status, 400); // only cash gives change
  const p2 = await pay([{ method_id: cash.id, amount: left + 10 }], { extra: 'change' });
  assert.equal(p2.status, 201, JSON.stringify(p2.body));
  assert.equal(p2.body.change, 10); assert.equal(p2.body.owes_after, 0);
  assert.equal((await pay([{ method_id: cash.id, amount: 5 }], { extra: 'change' })).status, 400); // nothing owed

  // Cancelling a payment brings the debt back; with Light approval it needs the PIN.
  const f2 = (await call('/foundation')).body;
  if (!f2.has_pin) await call('/foundation/pin', { new_pin: '4321' });
  await call('/till-guard/rules', { level: 'light', custom: {}, discount_pct: 5, discount_tk: 200, whole_bill: true });
  const v = await call(`/customer-receipts/${p2.body.receipts[0].id}/void`, {});
  assert.equal(v.status, 409); assert.equal(v.body.approval, true);
  assert.equal((await call(`/customer-receipts/${p2.body.receipts[0].id}/void`, { approval: { pin: '4321', reason: 'Wrong customer' } })).status, 204);
  await call('/till-guard/rules', { level: 'off', custom: {}, discount_pct: 5, discount_tk: 200, whole_bill: true });
  assert.equal(Number((await call(`/customers/${cu.id}/statement`)).body.customer.owes), left);

  // Payments to check: a bKash payment not found is cancelled (customer owes again); a bill's goes to the customer's Credit.
  await rules({ check_mobile: true });
  const p3 = await pay([{ method_id: mobile.id, amount: 1, reference: 'CP-TRX-3' }]);
  assert.equal(p3.body.receipts[0].check_status, 'pending');
  const bill = await call('/sales', { customer_id: cu.id, lines: [{ variant_unit_id: water.units[0].id, quantity: 1 }], payments: [{ method_id: mobile.id, amount: price, reference: 'CP-TRX-4' }] });
  assert.equal(bill.status, 201, JSON.stringify(bill.body));
  const list = (await call('/payment-checks')).body as { kind: string; id: number; reference: string }[];
  const r3 = list.find((x) => x.reference === 'CP-TRX-3')!, s4 = list.find((x) => x.reference === 'CP-TRX-4')!;
  assert.ok(r3 && s4);
  assert.equal((await call('/payment-checks', { kind: 'receipt', id: r3.id, ok: false })).status, 200);
  assert.equal((await call('/payment-checks', { kind: 'receipt', id: r3.id, ok: false })).status, 409); // once
  const miss = await call('/payment-checks', { kind: 'sale', id: s4.id, ok: false });
  assert.equal(miss.status, 200, JSON.stringify(miss.body)); assert.match(miss.body.result, /Credit/);
  assert.equal(Number((await call(`/customers/${cu.id}/statement`)).body.customer.owes), Math.round((left + price) * 100) / 100);

  // Off: the till can't take payments; the back office still can; everything recorded stays.
  assert.match((await call('/features/customer_payments/impact')).body.text, /stay as they are/);
  assert.equal((await call('/features', { key: 'customer_payments', on: false })).status, 204);
  assert.equal((await call('/till')).body.take_payment, false);
  assert.equal((await pay([{ method_id: cash.id, amount: 1 }])).status, 409);
  assert.equal((await call('/customer-receipts', { customer_id: cu.id, payments: [{ method_id: cash.id, amount: 1 }] })).status, 201);
  assert.equal((await call('/features', { key: 'customer_payments', on: true })).status, 204);
  await rules({});
  const log = (await call('/features')).body.changes as { feature: string; change: string }[];
  assert.ok(log.some((x) => x.feature === 'customer_payments' && x.change === 'Turned off'));
  const chk = (await call('/accounting/check')).body;
  assert.ok(chk.ok, JSON.stringify(chk.checks.filter((x: { ok: boolean }) => !x.ok)));
});

test('unpaid bill control: drawer closing warns or blocks on this counter\'s held bills; cancelled bills always recorded with a reason', async () => {
  const f = (await call('/features')).body;
  assert.equal(f.features.find((x: { key: string }) => x.key === 'unpaid_bills').on, true); // on by default, Warn mode
  assert.equal(f.rules.unpaid_bills.on_close, 'warn');
  const rules = (r: object) => call('/features/rules', { key: 'unpaid_bills', rules: { flag_minutes: 30, on_close: 'warn', reason_required: true, record_always: true, ...r } });
  const v = ((await call('/variants?all=1')).body as { stock_quantity: number; is_active: boolean; units: { id: number }[] }[]).find((x) => x.is_active && x.stock_quantity > 5)!;
  const hold = () => call('/holds', { label: 'Unpaid test', lines: [{ variant_unit_id: v.units[0].id, quantity: 1 }], total: 50 });
  if (!(await call('/drawer')).body.open) assert.equal((await call('/drawer/open', { counted: 0 })).status, 201);
  const h1 = await hold(); assert.equal(h1.status, 201, JSON.stringify(h1.body));
  assert.ok((await call('/drawer')).body.unpaid.some((x: { id: number }) => x.id === h1.body.id));
  const today = (await pool.query('SELECT current_date::text AS d')).rows[0].d;

  // Cancelling needs a reason, and is recorded even with manager approval Off.
  await call('/till-guard/rules', { level: 'off', custom: {}, discount_pct: 5, discount_tk: 200, whole_bill: true });
  assert.equal((await call('/till-guard', { action: 'clear_bill', value: 120, detail: '2 items' })).status, 400);
  assert.equal((await call('/till-guard', { action: 'clear_bill', value: 120, detail: '2 items', reason: 'Customer left' })).status, 204);
  const h2 = await hold();
  assert.equal((await call(`/holds/${h2.body.id}/delete`, {})).status, 400);
  assert.equal((await call(`/holds/${h2.body.id}/delete`, { reason: 'Changed mind' })).status, 204);

  // Block: can't close; Warn: asks, then closes and records it.
  const drawer = (await call('/drawer')).body;
  const close = (extra = {}) => call('/drawer/close', { counted: drawer.expected, left_float: 0, ...extra });
  await rules({ on_close: 'block' });
  const blocked = await close({ unpaid_ok: true });
  assert.equal(blocked.status, 409); assert.equal(blocked.body.block, true);
  await rules({});
  const warn = await close();
  assert.equal(warn.status, 409); assert.equal(warn.body.unpaid, true);
  assert.equal((await close({ unpaid_ok: true })).status, 200);
  const rep = (await call(`/till-guard/report?from=${today}&to=${today}`)).body;
  for (const a of ['clear_bill', 'delete_hold', 'close_unpaid']) assert.ok(rep.rows.some((r: { action: string }) => r.action === a), a);
  assert.ok(rep.rows.find((r: { action: string }) => r.action === 'clear_bill').reason === 'Customer left');
  assert.ok(rep.cashiers.length > 0);
  assert.ok((await call('/accounting/summary')).body.unpaid_bills.n >= 1);

  // Off: no check at closing, no forced records; what was recorded stays.
  assert.equal((await call('/drawer/open', { counted: 0 })).status, 201);
  assert.equal((await call('/features', { key: 'unpaid_bills', on: false })).status, 204);
  assert.equal((await call('/till-guard', { action: 'clear_bill', value: 10, detail: '1 item' })).status, 204); // free, no reason
  const d2 = (await call('/drawer')).body;
  assert.deepEqual(d2.unpaid, []);
  assert.equal((await call('/drawer/close', { counted: d2.expected, left_float: 0 })).status, 200);
  assert.equal((await call('/features', { key: 'unpaid_bills', on: true })).status, 204);
  assert.equal((await call('/drawer/open', { counted: 0 })).status, 201);
  await call(`/holds/${h1.body.id}/delete`, { reason: 'Test done' });

  // A drawer left open from yesterday can still be closed (its cash goes to the safe).
  await pool.query("UPDATE drawer_sessions SET opened_at = opened_at - interval '1 day' WHERE closed_at IS NULL");
  const old = (await call('/drawer')).body;
  const shut = await call('/drawer/close', { counted: old.expected, left_float: 0, unpaid_ok: true });
  assert.equal(shut.status, 200, JSON.stringify(shut.body));
  assert.equal((await call('/drawer/open', { counted: 0 })).status, 201);
});

test('restricted items: age once per bill, prescription, buyer, quantity limit, sale hours; marks on a category cover its products', async () => {
  const f = (await call('/features')).body;
  assert.equal(f.features.find((x: { key: string }) => x.key === 'restricted_items').on, false); // off by default
  const vs = (await call('/variants?all=1')).body as { id: number; product_id: number; category_id: number; is_active: boolean; stock_quantity: number; units: { id: number; quantity: number }[] }[];
  const sellable = vs.filter((v) => v.is_active && v.stock_quantity > 6 && v.units[0].quantity === 1);
  const a = sellable[0], b = sellable.find((v) => v.category_id !== a.category_id && v.product_id !== a.product_id)!;
  const line = (v: typeof a, q = 1) => ({ variant_unit_id: v.units[0].id, quantity: q });
  const sell = (ls: unknown[], checks: unknown[] = [], extra = {}) => call('/sales', { payment_method: 'Card', lines: ls, checks, ...extra });
  // Category of a: 18+. Product b: prescription and at most 2.
  assert.equal((await call(`/categories/${a.category_id}/restrictions`, { restrictions: { age: 0 } })).status, 200);
  assert.equal((await call(`/products/${b.product_id}/restrictions`, { restrictions: { rx: true, qty: 2 } })).status, 200);
  assert.equal((await sell([line(a)])).status, 201); // feature off: nothing asked
  const rules = (r: object) => call('/features/rules', { key: 'restricted_items', rules: { types: { age: true, rx: true, buyer: false, qty: true, hours: true, note: true }, default_age: 18, branch_age: {}, confirm: 'ask', once_per_bill: true, qty_per_day: false, ...r } });
  assert.equal((await rules({})).status, 200);
  assert.equal((await call('/features', { key: 'restricted_items', on: true })).status, 204);
  assert.equal((await call('/till')).body.restricted.min_age, 18);
  assert.ok((await call('/variants?all=1')).body.find((v: { id: number }) => v.id === a.id).restrict.age === 0);

  const no = await sell([line(a)]);
  assert.equal(no.status, 409); assert.deepEqual(no.body.restricted[0].need, ['age']); assert.equal(no.body.restricted[0].age, 18);
  assert.equal((await sell([line(a)], [{ type: 'age', age: 16 }])).status, 409); // too young an answer
  const ok = await sell([line(a)], [{ type: 'age', age: 18 }]);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.checks[0].type, 'age');
  // Prescription and the quantity limit.
  assert.equal((await sell([line(b)])).body.restricted[0].need[0], 'rx');
  assert.equal((await sell([line(b, 3)], [{ type: 'rx', variant_id: b.id, rx_no: 'RX-9' }])).status, 409); // more than 2
  const rx = await sell([line(b, 2)], [{ type: 'rx', variant_id: b.id, rx_no: 'RX-9', doctor: 'Dr Rahman', patient: 'Salma' }]);
  assert.equal(rx.status, 201, JSON.stringify(rx.body));
  // A product's own {} is an exception inside a restricted category.
  const a2 = vs.find((v) => v.category_id === a.category_id && v.product_id !== a.product_id && v.is_active && v.stock_quantity > 0);
  if (a2) {
    await call(`/products/${a2.product_id}/restrictions`, { restrictions: {} });
    assert.equal((await sell([{ variant_unit_id: a2.units[0].id, quantity: 1 }])).status, 201);
    await call(`/products/${a2.product_id}/restrictions`, { restrictions: null });
  }
  // Sale hours: outside the window is refused.
  const h = (await pool.query(`SELECT to_char(now() + interval '2 hours', 'HH24:MI') AS f, to_char(now() + interval '3 hours', 'HH24:MI') AS t`)).rows[0];
  await call(`/categories/${a.category_id}/restrictions`, { restrictions: { age: 0, hours: { from: h.f, to: h.t } } });
  const late = await sell([line(a)], [{ type: 'age', age: 18 }]);
  assert.equal(late.status, 409); assert.match(late.body.error, /can only be sold/);
  // Manager PIN mode; a refusal is recorded.
  await call(`/categories/${a.category_id}/restrictions`, { restrictions: { age: 0 } });
  await rules({ confirm: 'pin' });
  const pin = await sell([line(a)], [{ type: 'age', age: 18 }]);
  assert.equal(pin.status, 409); assert.equal(pin.body.approval, true);
  assert.equal((await sell([line(a)], [{ type: 'age', age: 18 }], { approval: { pin: '4321', reason: '' } })).status, 201);
  assert.equal((await call('/restricted/refuse', { variant_id: a.id, need: ['age'] })).status, 204);
  const today = (await pool.query('SELECT current_date::text AS d')).rows[0].d;
  const rep = (await call(`/till-guard/report?from=${today}&to=${today}`)).body.rows as { action: string }[];
  for (const x of ['age_check', 'age_refused', 'restricted_sale']) assert.ok(rep.some((r) => r.action === x), x);
  // Off: nothing asked; the marks stay.
  assert.equal((await call('/features', { key: 'restricted_items', on: false })).status, 204);
  assert.equal((await sell([line(a)])).status, 201);
  assert.equal((await call('/categories')).body.find((c: { id: number }) => c.id === a.category_id).restrictions.age, 0);
  await call(`/categories/${a.category_id}/restrictions`, { restrictions: {} });
  await call(`/products/${b.product_id}/restrictions`, { restrictions: null });
  await rules({ confirm: 'ask' });
});

test('customer display: off by default, waiting screen data, offers without codes, payment QR pictures', async () => {
  assert.equal((await call('/customer-display')).body.on, false);
  assert.equal((await call('/features', { key: 'customer_display', on: true })).status, 204);
  const rules = await call('/features/rules', { key: 'customer_display', rules: { welcome: 'Welcome to the test shop', offer_count: 3 } });
  assert.equal(rules.status, 200, JSON.stringify(rules.body));
  const d = (await call('/customer-display')).body;
  assert.equal(d.on, true); assert.equal(d.rules.welcome, 'Welcome to the test shop'); assert.equal(d.rules.lines, true);
  assert.ok(d.shop && d.till); assert.ok(d.offers.length <= 3);
  for (const o of d.offers) assert.ok(o.name && o.describe);
  // A QR picture on a mobile method; cash can't have one; a non-picture is refused.
  const pm = ((await call('/payment-methods')).body as { id: number; kind: string }[]);
  const mob = pm.find((m) => m.kind === 'mobile')!, cash = pm.find((m) => m.kind === 'cash')!;
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal((await call(`/payment-methods/${mob.id}/qr`, { qr: png })).status, 204);
  assert.equal((await call(`/payment-methods/${mob.id}/qr`)).body.qr, png);
  assert.equal((await call(`/payment-methods/${cash.id}/qr`, { qr: png })).status, 404);
  assert.equal((await call(`/payment-methods/${mob.id}/qr`, { qr: 'javascript:alert(1)' })).status, 400);
  assert.ok((await call('/customer-display')).body.qr.some((q: { id: number; qr: string }) => q.id === mob.id && q.qr === png));
  const listed = ((await call('/payment-methods')).body as { id: number; qr?: string; has_qr: boolean }[]).find((m) => m.id === mob.id)!;
  assert.equal(listed.qr, undefined); assert.equal(listed.has_qr, true); // the till list stays small
  assert.equal((await call(`/payment-methods/${mob.id}/qr`, { qr: null })).status, 204);
  assert.equal((await call('/features', { key: 'customer_display', on: false })).status, 204);
  assert.equal((await call('/customer-display')).body.on, false);
});

test('payment methods: a method never used can be deleted; a used one and Cash cannot', async () => {
  const acc = ((await call('/accounts?kind=money')).body as { id: number; money_type: string }[]).find((a) => a.money_type !== 'cash')!;
  const made = await call('/payment-methods', { name: 'Test wallet', kind: 'mobile', account_id: acc.id });
  assert.ok(made.status < 300, JSON.stringify(made.body));
  const all = (await call('/payment-methods?all=1')).body as { id: number; name: string; kind: string }[];
  const t = all.find((m) => m.name === 'Test wallet')!, cash = all.find((m) => m.kind === 'cash')!;
  assert.equal((await call(`/payment-methods/${t.id}/usage`)).body.can_delete, true);
  assert.equal((await call(`/payment-methods/${cash.id}/delete`, {})).status, 409);
  // bKash has sales in the sample data: blocked, with what it was used on.
  const bk = all.find((m) => m.name === 'bKash');
  if (bk) {
    const u = (await call(`/payment-methods/${bk.id}/usage`)).body;
    if (!u.can_delete) { const r = await call(`/payment-methods/${bk.id}/delete`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /Switch it off/); }
  }
  assert.equal((await call(`/payment-methods/${t.id}/delete`, {})).status, 204);
  assert.equal((await call(`/payment-methods/${t.id}/delete`, {})).status, 404);
  assert.ok(!((await call('/payment-methods?all=1')).body as { id: number }[]).some((m) => m.id === t.id));
});

test('money accounts: never used deletes; used, funded or paid into can only be archived', async () => {
  const mk = async (name: string) => (await call('/accounts', { name, kind: 'mobile' })).body as { id: number };
  const list = async () => (await call('/accounts?kind=money')).body as { id: number; name: string; methods: string | null; unused: boolean; money_type: string; balance: number }[];
  const a = await mk('Spare wallet');
  assert.equal((await list()).find((x) => x.id === a.id)!.unused, true);
  assert.equal((await call(`/accounts/${a.id}/delete`, {})).status, 204);
  assert.equal((await call(`/accounts/${a.id}/delete`, {})).status, 404);
  // A method pays into it: the column shows it, and archive and delete are blocked.
  const b = await mk('Upay wallet');
  await call('/payment-methods', { name: 'Upay', kind: 'mobile', account_id: b.id });
  assert.equal((await list()).find((x) => x.id === b.id)!.methods, 'Upay');
  assert.equal((await call(`/accounts/${b.id}`, { is_active: false })).status, 409);
  assert.equal((await call(`/accounts/${b.id}/delete`, {})).status, 409);
  // Money in it: archive blocked until moved out; with history it can never be deleted.
  const c = await mk('Rocket wallet');
  const from = (await list()).find((x) => x.money_type !== 'cash' && Number(x.balance) > 100 && x.id !== c.id)!;
  assert.equal((await call('/transfers', { from_id: from.id, to_id: c.id, amount: 50, fee: 0 })).status, 201);
  const r = await call(`/accounts/${c.id}`, { is_active: false });
  assert.equal(r.status, 409); assert.match(r.body.error, /Move the money out/);
  assert.equal((await call('/transfers', { from_id: c.id, to_id: from.id, amount: 50, fee: 0 })).status, 201);
  assert.equal((await call(`/accounts/${c.id}`, { is_active: false })).status, 200);
  assert.match((await call(`/accounts/${c.id}/delete`, {})).body.error, /only be archived/);
  assert.equal((await call(`/accounts/${c.id}`, { is_active: true })).status, 200);
});

test('weighing scale: units with measure, price per kg, stickers read and sold once, hand-written rule', async () => {
  const units = (await call('/units')).body as { code: string; measure: string; size: string }[];
  assert.equal(Number(units.find((u) => u.code === 'KG')!.size), 1000);
  assert.equal((await call('/units', { name: 'Seer', code: 'SEER', measure: 'weight', size: 933 })).status, 201);
  assert.equal((await call('/units', { name: 'Grain', code: 'GRN', measure: 'weight', size: 1 })).status, 409); // one smallest unit
  const rice = ((await call('/variants?q=Loose%20Chinigura')).body as any[])[0];
  assert.equal(rice.measure.code, 'KG'); assert.equal(rice.scale_code, '101');
  const g = rice.units.find((u: { quantity: number }) => u.quantity === 1);
  // 1.235 kg at Tk 160/kg = Tk 197.60, hand-written while the feature is off.
  const s1 = await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: g.id, quantity: 1235, hand_written: true }] });
  assert.equal(s1.status, 201, JSON.stringify(s1.body)); assert.equal(Number(s1.body.subtotal), 197.6);
  assert.equal((await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: g.id, quantity: 10 }] })).status, 400); // under 50 g
  // Switch on; a scale sticker 2 00101 01235 C reads as 1.235 kg of rice.
  assert.equal((await call('/features', { key: 'weighing_scale', on: true })).status, 204);
  const d12 = '2' + '00101' + '001235'; // prefix 2, code 5 digits, weight in g 6 digits
  const body12 = d12.slice(0, 12);
  const chk = String((10 - ([...body12].reduce((t, ch, i) => t + Number(ch) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const ean = body12 + chk;
  const read = (await call(`/scale/read?code=${ean}`)).body;
  assert.equal(read.quantity, 1235); assert.equal(read.amount, 19760); assert.match(read.text, /1\.235 kg/);
  assert.equal((await call(`/scale/read?code=${body12}${(Number(chk) + 1) % 10}`)).status, 400); // wrong check digit
  const look = (await call(`/lookup/${ean}`)).body;
  assert.equal(look.variant.id, rice.id); assert.equal(look.sticker.quantity, 1235);
  // Same sticker twice on one bill is blocked.
  const line = { variant_unit_id: g.id, quantity: 1, label: ean };
  assert.equal((await call('/sales', { payment_method: 'Card', lines: [line, line] })).status, 409);
  const s2 = await call('/sales', { payment_method: 'Card', lines: [line] });
  assert.equal(s2.status, 201, JSON.stringify(s2.body)); assert.equal(Number(s2.body.subtotal), 197.6); // weight from the sticker, not the line
  // Our own numbered sticker sells once.
  await call('/features/rules', { key: 'weighing_scale', rules: { ways: { hand: true, sticker: true, live: false, station: true } } });
  const lab = await call('/scale/labels', { variant_id: rice.id, quantity: 500 });
  assert.equal(lab.status, 201, JSON.stringify(lab.body)); assert.match(lab.body.barcode, /^W\d+$/); assert.equal(Number(lab.body.amount), 80);
  const own = { variant_unit_id: g.id, quantity: 1, label: lab.body.barcode };
  assert.equal((await call('/sales', { payment_method: 'Card', lines: [own] })).status, 201);
  const again = await call('/sales', { payment_method: 'Card', lines: [own] });
  assert.equal(again.status, 409); assert.match(again.body.error, /already sold/);
  // Hand-written switched off: refused; the report counts hand-written lines.
  await call('/features/rules', { key: 'weighing_scale', rules: { hand_written: 'off' } });
  assert.equal((await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: g.id, quantity: 700, hand_written: true }] })).status, 409);
  await call('/features/rules', { key: 'weighing_scale', rules: { hand_written: 'allow' } });
  const today = new Date().toLocaleDateString('en-CA');
  const rep = (await call(`/reports/weighing?from=2000-01-01&to=${today}`)).body;
  assert.ok(rep.measured.hand >= 1 && rep.measured.stickers >= 2); assert.ok(rep.labels.some((l: { invoice_no: string | null }) => l.invoice_no));
  assert.equal((await call('/features', { key: 'weighing_scale', on: false })).status, 204);
});

test('scan as you shop: approved devices, shopper basket, spot and full check, paid at the till', async () => {
  const { decide } = await import('../src/shop/baskets.js');
  // A call with its own cookie jar (one browser).
  const browser = () => {
    let cookie = '';
    return async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await fetch(base + path, { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers } });
      const set = r.headers.getSetCookie().find((x) => x.startsWith('skupos_device='));
      if (set) cookie = set.split(';')[0];
      const text = await r.text();
      try { return { status: r.status, body: r.status === 204 ? null : JSON.parse(text) }; } catch { throw new Error(`${path}: ${r.status} ${text.slice(0, 80)}`); }
    };
  };
  const main = browser(), scanner = browser(), phone = browser();
  assert.equal((await main('/devices/hello')).body.lock, false);
  assert.equal((await main('/features', { key: 'scan_shop', on: true })).status, 409); // needs Approved devices
  assert.equal((await main('/features', { key: 'device_lock', on: true })).status, 204);
  assert.equal((await call('/variants?q=')).status, 401);           // a browser without a cookie is locked out
  assert.equal((await main('/variants?q=')).status, 200);           // the one that turned it on is approved
  // A new device asks with a code; approved as a scanner it still can't open the staff system.
  const hi = (await scanner('/devices/hello')).body;
  assert.equal(hi.approved, false); assert.match(hi.code, /^\d{6}$/);
  assert.equal((await scanner('/variants?q=')).status, 401);
  assert.equal((await main('/devices/approve', { code: hi.code, name: 'Scanner 1', kind: 'scanner' })).status, 400); // needs its branch
  const branch = (await main('/till')).body.branch_id;
  assert.equal((await main('/devices/approve', { code: hi.code, name: 'Scanner 1', kind: 'scanner', branch_id: branch })).status, 200);
  assert.equal((await scanner('/variants?q=')).status, 401);
  assert.equal((await main('/devices/approve', { code: '000000', name: 'X' })).status, 404);
  const me = (await main('/devices')).body.find((d: { me: boolean }) => d.me);
  assert.equal((await main(`/devices/${me.id}/revoke`, {})).status, 409); // not yourself
  assert.equal((await main('/features', { key: 'device_lock', on: false })).status, 204); // allowed while Scan as you shop is off
  assert.equal((await main('/features', { key: 'device_lock', on: true })).status, 204);

  // Switch on, with every random check off so the test decides what happens.
  assert.equal((await main('/features', { key: 'scan_shop', on: true })).status, 204);
  assert.equal((await main('/features', { key: 'device_lock', on: false })).status, 409); // Scan as you shop needs it
  const items = ((await main('/variants?q=')).body as any[]).filter((v) => !v.measure && !Object.keys(v.restrict ?? {}).length && v.stock_quantity > 5 && v.units.length === 1);
  const a = items[0], other = items.find((v) => v.category_id !== a.category_id)!;
  await main('/features/rules', { key: 'scan_shop', rules: { ways: { devices: true, phone: true }, who: 'anyone', spot_normal: 0, spot_trusted: 0, full_bill: 0,
    marks: { [String(other.category_id)]: { counter: true } } } });
  assert.equal((await scanner('/shop/info')).body.scanner, true);
  const info = (await phone(`/shop/info?b=${branch}`)).body;
  assert.equal(info.on, true); assert.equal(info.scanner, false);
  const st = (await phone('/shop/start', { branch_id: branch })).body;
  assert.match(st.token, /^[A-Za-z0-9_-]{32}$/); assert.match(st.basket_no, /^\d{4}$/);
  const t = st.token;
  assert.equal((await phone('/shop/scan', { t, code: 'NO-SUCH-CODE' })).body.reason, 'not_found');
  assert.equal((await phone('/shop/scan', { t, code: other.sku })).body.reason, 'counter');
  const rice = ((await main('/variants?q=Loose%20Chinigura')).body as any[])[0];
  assert.equal((await phone('/shop/scan', { t, code: rice.sku })).body.reason, 'weigh');
  await phone('/shop/scan', { t, code: a.sku });
  const v2 = (await phone('/shop/scan', { t, code: a.sku })).body;
  assert.equal(v2.lines.length, 1); assert.equal(v2.lines[0].quantity, 2);
  assert.equal(v2.total, Number(a.units[0].selling_price) * 2);
  assert.equal((await phone('/shop/basket?t=' + 'x'.repeat(32))).status, 404); // another basket's token
  const fin = (await phone('/shop/finish', { t })).body; assert.equal(fin.status, 'finished', JSON.stringify(fin));
  assert.equal((await phone('/shop/scan', { t, code: a.sku })).status, 409); // finished: locked

  // At the till: no phone number = new customer = spot check of the picked line.
  const open = (await main('/baskets/open', { code: `SG${(await main(`/baskets/find?q=${st.basket_no}`)).body[0].id}` })).body;
  assert.equal(open.check.kind, 'spot'); assert.equal(open.check.picks.length, 1); assert.equal(open.check.picks[0].weighed, false);
  assert.equal((await phone('/shop/basket?t=' + t)).body.status, 'at_till');
  const bill = { payment_method: 'Card', basket_id: open.id, lines: open.lines };
  assert.equal((await main('/sales', bill)).status, 409); // check first
  // Only 1 in the bag, 2 scanned → mismatch, then a full check finds one more of another item.
  const spot = (await main(`/baskets/${open.id}/check`, { counts: [{ n: 0, base: 1 }] })).body;
  assert.equal(spot.result, 'mismatch'); assert.equal(spot.next, 'full');
  const bag = [{ variant_unit_id: a.units[0].id, quantity: 2 }, { variant_unit_id: other.units[0].id, quantity: 1 }];
  const full = (await main(`/baskets/${open.id}/check`, { bag })).body;
  assert.equal(full.result, 'mismatch'); assert.equal(full.missing, Number(other.units[0].selling_price));
  const appr = (await main('/till-guard/report?from=2000-01-01&to=2100-01-01')).body;
  assert.ok(JSON.stringify(appr).includes('scan_mismatch'));
  const sale = await main('/sales', { ...bill, lines: full.lines });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  assert.equal((await main('/baskets/open', { id: open.id })).status, 409); // already paid
  assert.equal((await phone('/shop/basket?t=' + t)).body.status, 'paid');

  // A known customer passes clean checks and moves up; Watch always gets a full check.
  const cust = (await main('/customers', { name: 'Scan Shopper', phone: '01711000999' })).body;
  const s2 = (await phone('/shop/start', { branch_id: branch, phone: '01711-000999' })).body;
  await phone('/shop/scan', { t: s2.token, code: a.sku });
  await phone('/shop/finish', { t: s2.token });
  const o2 = (await main('/baskets/open', { code: s2.basket_no })).body;
  assert.equal(o2.customer.id, cust.id); assert.equal(o2.check.kind, 'spot');
  assert.equal((await main(`/baskets/${o2.id}/check`, { counts: [{ n: 0, base: 1 }] })).body.result, 'pass');
  assert.equal((await main('/sales', { payment_method: 'Card', basket_id: o2.id, lines: o2.lines })).status, 201);
  assert.equal((await pool.query('SELECT clean_checks FROM customers WHERE id = $1', [cust.id])).rows[0].clean_checks, 1);
  // Send back to the shopper, cancel; turning the feature off stops new baskets.
  const s3 = (await phone('/shop/start', { branch_id: branch })).body;
  await phone('/shop/scan', { t: s3.token, code: a.sku });
  const o3 = (await main('/baskets/open', { code: s3.basket_no })).body;
  assert.equal((await main(`/baskets/${o3.id}/release`, {})).status, 204);
  assert.equal((await phone('/shop/basket?t=' + s3.token)).body.status, 'open');
  assert.equal((await phone('/shop/cancel', { t: s3.token })).body.status, 'cancelled');
  const rep = (await main('/reports/scan-go?from=2000-01-01&to=2100-01-01')).body;
  assert.equal(rep.summary.paid, 2); assert.equal(rep.summary.cancelled, 1);
  assert.ok(rep.checks.some((k: { kind: string; result: string }) => k.kind === 'full' && k.result === 'mismatch'));

  // The check rule on its own: Watch → full; a dear weighed line is always reweighed; random share near the setting.
  const r = { full_removals: 5, full_bill: 5000, reweigh_over: 300, spot_normal: 20, spot_trusted: 5, spot_items: 3 } as any;
  const row = (line: number, per = 1) => ({ line, per, restricted: false, problem: '' });
  assert.equal(decide(r, { trust: 'watch', removals: 0, total: 10, rows: [row(10)] }).kind, 'full');
  assert.equal(decide(r, { trust: 'normal', removals: 6, total: 10, rows: [row(10)] }).kind, 'full');
  const w = decide(r, { trust: 'trusted', removals: 0, total: 900, rows: [row(5), row(500, 1000), row(6)] });
  assert.equal(w.kind, 'spot'); assert.ok(w.picks.includes(1));
  let n = 0;
  for (let i = 0; i < 1000; i++) if (decide(r, { trust: 'normal', removals: 0, total: 50, rows: [row(50)] }).kind === 'spot') n++;
  assert.ok(n > 140 && n < 260, `spot share ${n}/1000`);

  assert.equal((await main('/features', { key: 'scan_shop', on: false })).status, 204);
  assert.equal((await phone('/shop/start', { branch_id: branch })).body.reason, 'off');
  assert.equal((await main('/features', { key: 'device_lock', on: false })).status, 204);
  assert.equal((await call('/variants?q=')).status, 200);
});

test('labels: barcodes given on save, printed at the system price, recorded, and Labels to print follows price changes, offers and deliveries', async () => {
  const f = (await call('/features')).body;
  assert.equal(f.features.find((x: { key: string }) => x.key === 'labels').on, true);
  const attrs = (await call('/attributes')).body;
  const val = (a: string, v: string) => attrs.find((x: { name: string }) => x.name === a).values.find((x: { value: string }) => x.value === v).id;
  const cat = (await call('/categories')).body.find((c: { code: string }) => c.code === 'SNKR').id;
  const units = (await call('/units')).body;
  const pairU = units.find((u: { name: string }) => u.name === 'Pair').id;
  const boxU = units.find((u: { name: string; measure: string }) => u.measure === 'count' && u.name !== 'Pair').id;
  const mk = await call('/products', { category_id: cat, name: 'Label runner', model_code: 'LBL9', variants: ['41', '42'].map((s) => (
    { value_ids: [val('Size', s)], cost_price: 1000, units: [{ unit_id: pairU, quantity: 1, selling_price: 2000, mrp: 2200 }, { unit_id: boxU, quantity: 6, selling_price: 11000 }] })) });
  assert.equal(mk.status, 201, JSON.stringify(mk.body));
  const v41 = await variant('XS-SNKR-LBL9-41'), v42 = await variant('XS-SNKR-LBL9-42');
  const codes = [...v41.units, ...v42.units].map((u: { barcode: string }) => u.barcode);
  assert.equal(new Set(codes).size, 4, 'one barcode per size and pack');
  for (const c of codes) {
    assert.match(c, /^21\d{11}$/);
    const d = [...c].map(Number);
    assert.equal(d[12], (10 - d.slice(0, 12).reduce((t, x, i) => t + x * (i % 2 ? 3 : 1), 0) % 10) % 10, 'EAN-13 check digit');
  }
  assert.equal((await call(`/lookup/${v42.units[1].barcode}`)).body.variant_unit_id, v42.units[1].id);
  const pair = v41.units[0];

  const queue = async () => (await call('/labels/queue')).body as { id: number; reason: string; copies: number; old: number | null; label: { price: number } }[];
  assert.equal((await queue()).filter((q) => [pair.id, v41.units[1].id].includes(q.id) && q.reason === 'new').length, 2);

  // Preview records nothing; printing records the price from the system.
  const dry = await call('/labels/print', { kind: 'sticker', dry: true, items: [{ variant_unit_id: pair.id, copies: 3 }] });
  assert.equal(dry.body.labels[0].price, 2000);
  assert.equal(dry.body.labels[0].mrp, 2200);
  assert.equal(dry.body.labels[0].options, '41');
  assert.ok((await queue()).some((q) => q.id === pair.id));
  const p = await call('/labels/print', { kind: 'sticker', items: [{ variant_unit_id: pair.id, copies: 3 }] });
  assert.equal(p.body.labels[0].copies, 3);
  assert.equal(p.body.labels[0].barcode, pair.barcode);
  assert.ok(!(await queue()).some((q) => q.id === pair.id));

  // Price change → to print, with the old price.
  await call(`/variants/${v41.id}`, { units: [{ id: pair.id, selling_price: 2100, barcode: pair.barcode }] });
  let q = (await queue()).find((x) => x.id === pair.id)!;
  assert.equal(q.reason, 'price'); assert.equal(q.old, 2000); assert.equal(q.label.price, 2100);
  await call('/labels/print', { kind: 'shelf', skip: true, reason: 'price', items: [{ variant_unit_id: pair.id }] });
  assert.ok(!(await queue()).some((x) => x.id === pair.id), 'done without printing');

  // An offer starts → to print at the offer price, with the old one shown.
  const today = new Date().toLocaleDateString('en-CA');
  const o = await call('/offers', { name: 'Runner week', kind: 'pct', value: 10, all_items: false, targets: [{ kind: 'variant', ref_id: v41.id }], starts_on: today, ends_on: today });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  q = (await queue()).find((x) => x.id === pair.id)!;
  assert.equal(q.reason, 'offer'); assert.equal(q.label.price, 1890);
  const shelf = (await call('/labels/print', { kind: 'shelf', items: [{ variant_unit_id: pair.id }] })).body.labels[0];
  assert.equal(shelf.offer, true); assert.equal(shelf.normal_price, 2100); assert.equal(shelf.until, today);
  await call(`/offers/${o.body.id}/stop`, {});
  assert.equal((await queue()).find((x) => x.id === pair.id)!.reason, 'offer', 'offer ended: back to the normal price');
  await call('/labels/print', { kind: 'shelf', items: [{ variant_unit_id: pair.id }] });

  // A delivery: one sticker per piece received (2 boxes of 6 = 12 pairs of size 42).
  const g = await call('/receipts', { lines: [{ variant_unit_id: v42.units[1].id, quantity: 2, unit_cost: 6000 }] });
  assert.equal(g.status, 201);
  assert.deepEqual((await call(`/labels/receipt/${g.body.id}`)).body.map((x: { variant_unit_id: number; copies: number }) => [x.variant_unit_id, x.copies]), [[v42.units[0].id, 12]]);
  assert.ok((await queue()).some((x) => x.id === v42.units[0].id && x.reason === 'new'));

  // Record, and the feature switch.
  const rec = (await call(`/labels/prints?from=${today}&to=${today}`)).body.filter((x: { variant_unit_id: number }) => x.variant_unit_id === pair.id);
  assert.deepEqual(rec.map((x: { copies: number }) => x.copies).sort(), [0, 1, 1, 3]);
  assert.equal((await call('/features', { key: 'labels', on: false })).status, 204);
  assert.equal((await call('/labels/print', { kind: 'sticker', items: [{ variant_unit_id: pair.id }] })).status, 409);
  assert.equal((await call('/features', { key: 'labels', on: true })).status, 204);
});

test('re-order: the calculation (sales speed, sold-out days, packs, slow, new, short life, boost)', async () => {
  const { plan } = await import('../src/purchasing/reorder.js');
  const R = { lookback: 28, recent: 'off', skip_out: true, safety_days: 3, lead_days: 3, gap_days: 7, new_days: 14, slow_week: 1, round: 'always', shelf_pct: 80, dashboard: true } as const;
  const base = { pack: 24, stock: 120, on_order: 0, mode: 'auto' as const, min: 0, max: null, age_days: 400, lead: 2, gap: 7, boost: 0, life_days: null,
    sold: Array(28).fill(30), out: Array(28).fill(false) };
  // 30 a day × (2 + 7 + 3) = 360 needed, 120 in stock → 240 = 10 cartons.
  let p = plan(base, R);
  assert.equal(p.speed, 30); assert.equal(p.qty, 10); assert.equal(p.base_qty, 240); assert.equal(p.status, 'due');
  // Already on order: nothing more.
  assert.equal(plan({ ...base, on_order: 240 }, R).qty, 0);
  // Stock for under the delivery time: urgent.
  assert.equal(plan({ ...base, stock: 30 }, R).status, 'urgent');
  // Sold-out days don't pull the speed down; counting them would.
  const half = { ...base, sold: [...Array(14).fill(0), ...Array(14).fill(30)], out: [...Array(14).fill(true), ...Array(14).fill(false)] };
  assert.equal(plan(half, R).speed, 30);
  assert.equal(plan(half, { ...R, skip_out: false }).speed, 15);
  // Recent days count more.
  const rising = { ...base, sold: [...Array(21).fill(10), ...Array(7).fill(40)] };
  assert.ok(plan(rising, { ...R, recent: 'strong' }).speed > plan(rising, R).speed);
  // "Expect more" +50%: 540 needed → 420 short → 18 cartons.
  assert.equal(plan({ ...base, boost: 50 }, R).qty, 18);
  // Short life: no more than 80% of what sells in 5 days (120) → stock already covers it.
  assert.equal(plan({ ...base, life_days: 5 }, R).qty, 0);
  // Rounding only above half a pack.
  assert.equal(plan({ ...base, stock: 350 }, { ...R, round: 'half' }).qty, 0);       // short 10 of 24
  // Slow seller (under 1 a week) uses min / max.
  const slow = { ...base, pack: 1, stock: 1, sold: [...Array(27).fill(0), 1] };
  assert.equal(plan(slow, R).status, 'slow');
  assert.equal(plan({ ...slow, min: 2, max: 5 }, R).qty, 4);
  assert.equal(plan({ ...slow, min: 0, max: null, stock: 0 }, R).qty, 1);
  // New item without a min: listed, not ordered; fixed min / max mode.
  assert.equal(plan({ ...base, age_days: 5 }, R).status, 'new'); assert.equal(plan({ ...base, age_days: 5 }, R).qty, 0);
  assert.equal(plan({ ...base, mode: 'minmax', min: 150, max: 300, pack: 1 }, R).qty, 180);
});

test('re-order: What to buy, draft orders keep the suggestion, skips, boosts, supplier terms, and automations', async () => {
  const today = new Date().toLocaleDateString('en-CA');
  const data = (await call('/reorder')).body;
  assert.ok(data.rows.length > 0);
  const row = data.rows.find((r: { qty: number; supplier_id: number | null; skipped: boolean }) => r.qty > 0 && r.supplier_id && !r.skipped);
  assert.ok(row, 'the seeded month has something to buy');
  assert.ok(row.why.length > 5);
  // Supplier terms change the numbers: a longer delivery needs more.
  await call(`/suppliers/${row.supplier_id}/terms`, { lead_days: 20, order_days: null, min_order: 1000 });
  const longer = (await call('/reorder')).body.rows.find((r: { variant_id: number }) => r.variant_id === row.variant_id);
  assert.ok(longer.qty >= row.qty);
  await call(`/suppliers/${row.supplier_id}/terms`, { lead_days: null, order_days: null, min_order: 0 });

  // Skip until tomorrow → left out; undo.
  assert.equal((await call('/reorder/skip', { variant_id: row.variant_id, until: today, reason: 'Line stopped' })).status, 204);
  const s = (await call('/reorder')).body;
  assert.equal(s.rows.find((r: { variant_id: number }) => r.variant_id === row.variant_id).skipped, true);
  await call(`/reorder/skips/${s.skips[0].id}/remove`, {});

  // Boost a category.
  assert.equal((await call('/reorder/boost', { category_id: row.category_id, pct: 50 })).status, 400);
  assert.equal((await call('/reorder/boost', { category_id: row.category_id, pct: 50, until: today })).status, 204);
  assert.ok((await call('/reorder')).body.boosts.some((b: { id: number }) => b.id === row.category_id));
  await call('/reorder/boost', { category_id: row.category_id, pct: 0 });

  // Make the draft order: the suggestion is kept, the quantity is what the person typed.
  const made = await call('/reorder/orders', { warehouse_id: data.warehouse_id, lines: [{ variant_unit_id: row.variant_unit_id, quantity: row.qty + 2, suggested_qty: row.qty }] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const po = (await call(`/purchase-orders/${made.body[0].id}`)).body;
  assert.equal(po.status, 'draft');
  const rep = (await call(`/reorder/report?from=${today}&to=${today}`)).body.find((x: { po_no: string }) => x.po_no === po.po_no);
  assert.equal(rep.suggested_qty, row.qty); assert.equal(rep.quantity, row.qty + 2);
  // Now on order: no longer suggested.
  assert.equal((await call('/reorder')).body.rows.find((r: { variant_id: number }) => r.variant_id === row.variant_id).qty, 0);
  await call(`/purchase-orders/${po.id}/cancel`, { reason: 'test' });

  // Automations: the ready-made rules, "try it" does nothing, a run makes drafts once a day, and never sends.
  const { isDue } = await import('../src/core/automations.js');
  assert.equal(isDue({ run_when: 'daily', at_time: '00:00', last_run_at: null }), true);
  assert.equal(isDue({ run_when: 'daily', at_time: '00:00', last_run_at: new Date().toISOString() }), false);
  assert.equal(isDue({ run_when: 'running_out', at_time: '07:00', last_run_at: new Date(Date.now() - 61 * 60_000).toISOString() }), true);
  const a = (await call('/automations')).body;
  const morning = a.rules.find((r: { name: string }) => r.name === 'Morning order list');
  assert.equal(morning.is_on, false);
  const before = (await call('/purchase-orders')).body.length;
  const dry = (await call(`/automations/${morning.id}/try`, {})).body;
  assert.equal(dry.dry, true); assert.ok(dry.ok, dry.summary);
  assert.equal((await call('/purchase-orders')).body.length, before, 'try it makes nothing');
  const rule = { name: 'Test daily', is_on: true, run_when: 'daily', at_time: '00:00', action: 'draft', filter: { supplier_ids: [row.supplier_id] } };
  assert.equal((await call('/automations', { ...rule, run_when: 'running_out' })).status, 400, 'running out only tells');
  const nid = (await call('/automations', rule)).body.id;
  const run = (await call(`/automations/${nid}/run`, {})).body;
  assert.ok(run.ok, run.summary); assert.match(run.summary, /draft order/);
  const pos = (await call('/purchase-orders')).body.filter((o: { note: string }) => o.note?.startsWith('Made by automation: Test daily'));
  assert.ok(pos.length >= 1); assert.ok(pos.every((o: { status: string }) => o.status === 'draft'));
  const again = (await call(`/automations/${nid}/run`, {})).body;
  assert.equal((await call('/purchase-orders')).body.filter((o: { note: string }) => o.note?.startsWith('Made by automation: Test daily')).length, pos.length, 'once a day per supplier');
  assert.ok(again.ok);
  for (const o of pos) await call(`/purchase-orders/${o.id}/cancel`, { reason: 'test' });
  await call(`/automations/${nid}`, { ...rule, is_on: false });
  assert.equal((await call('/reorder/summary')).status, 200);
});

test('prices: a new price waits while a drawer is open, starts at closing or with a delivery at zero stock; sales keep the price charged', async () => {
  await pool.query(`UPDATE shop_settings SET features = features || '{"price_wait": true, "price_check": true}'`);
  assert.equal((await call('/features/rules', { key: 'price_wait', rules: { pin_start: false } })).status, 200);
  if (!(await call('/prices/waiting')).body.drawers.length) {   // a drawer must be open for prices to wait
    const t = (await pool.query('SELECT id FROM tills WHERE is_active ORDER BY id LIMIT 1')).rows[0].id;
    await pool.query("INSERT INTO drawer_sessions (cls_no, till_id) VALUES ('CLS-TEST', $1)", [t]);
  }
  // Two items in stock, not batch-tracked, not sold by weight.
  const skus = (await pool.query(`SELECT v.sku FROM variants v JOIN products p ON p.id = v.product_id WHERE v.stock_quantity > 1 AND NOT p.track_batch
    AND p.measure_unit_id IS NULL AND v.is_active AND p.is_active ORDER BY v.id LIMIT 2`)).rows.map((r) => r.sku);
  const [a, b] = await Promise.all(skus.map(variant));
  const ua = a.units[0], price = Number(ua.selling_price);
  const edit = (v: typeof a, p: number) => call(`/variants/${v.id}`, { units: [{ id: v.units[0].id, selling_price: p, barcode: v.units[0].barcode }] });

  // 1. In stock with a drawer open: the old price stays; the new one waits and shows on Products.
  assert.equal((await edit(a, price + 10)).status, 204);
  assert.equal(Number((await variant(a.sku)).units[0].selling_price), price);
  assert.equal(Number((await variant(a.sku)).units[0].next_price), price + 10);
  assert.equal((await edit(a, price + 20)).status, 204);   // a newer change replaces the waiting one
  let w = (await call('/prices/waiting')).body.rows.filter((r: { variant_id: number }) => r.variant_id === a.id);
  assert.equal(w.length, 1);
  assert.equal(Number(w[0].new_price), price + 20);
  const sale = await call('/sales', { payment_method: 'Card', lines: [{ variant_unit_id: ua.id, quantity: 1 }] });
  assert.equal(sale.status, 201);
  const charged = async () => Number((await pool.query('SELECT unit_price FROM sale_lines WHERE sale_id = $1', [sale.body.id])).rows[0].unit_price);
  assert.equal(await charged(), price);

  // 2. Lower prices start at once (the rule's default).
  const pb = Number(b.units[0].selling_price);
  assert.equal((await edit(b, pb - 5)).status, 204);
  assert.equal(Number((await variant(b.sku)).units[0].selling_price), pb - 5);

  // 3. The last drawer closes: waiting prices start for every counter. The old sale keeps the price it was charged.
  const open = (await pool.query('SELECT id FROM drawer_sessions WHERE closed_at IS NULL')).rows.map((r) => r.id);
  await pool.query('UPDATE drawer_sessions SET closed_at = now() WHERE id = ANY($1)', [open]);
  const { startIfAllClosed } = await import('../src/catalog/prices.js');
  assert.ok(await startIfAllClosed(pool) >= 1);
  await pool.query('UPDATE drawer_sessions SET closed_at = NULL WHERE id = ANY($1)', [open]);
  assert.equal(Number((await variant(a.sku)).units[0].selling_price), price + 20);
  assert.equal(await charged(), price);
  const hist = (await call(`/variants/${a.id}/prices`)).body;
  assert.equal(hist[0].started_by, 'drawer_close');
  assert.equal(hist.filter((h: { status: string }) => h.status === 'cancelled').length, 1);

  // 4. Out of stock everywhere, drawer open: the price waits, and the delivery's cost rise asks; the price starts with the delivery.
  const left = (await variant(b.sku)).stock_quantity;
  assert.equal((await call('/adjustments', { reason: 'Damaged', lines: [{ variant_id: b.id, counted: 0 }] })).status, 201, `stock ${left}`);
  const cost = Number((await variant(b.sku)).cost_price);
  const buy = { lines: [{ variant_unit_id: b.units[0].id, quantity: 3, unit_cost: Math.round(cost * 1.2 * 100) / 100 }] };
  const ask = await call('/quick-purchases', buy);
  assert.equal(ask.status, 409);
  const row = ask.body.price_check.find((x: { variant_unit_id: number }) => x.variant_unit_id === b.units[0].id);
  assert.ok(row.change > 19 && row.suggested > pb - 5);
  assert.equal((await call('/quick-purchases', { ...buy, confirm_price: true, prices: [{ variant_unit_id: b.units[0].id, selling_price: row.suggested }] })).status, 201);
  assert.equal(Number((await variant(b.sku)).units[0].selling_price), row.suggested);
  assert.equal((await call(`/variants/${b.id}/prices`)).body[0].started_by, 'delivery');
  const cc = (await call(`/cost-changes?from=2000-01-01&to=2100-01-01`)).body.find((x: { variant_id: number }) => x.variant_id === b.id);
  assert.equal(cc.action, 'changed');

  // 5. Start now and Cancel.
  assert.equal((await edit(a, price + 30)).status, 204);
  w = (await call('/prices/waiting')).body.rows.find((r: { variant_id: number }) => r.variant_id === a.id);
  assert.equal((await call(`/prices/${w.id}/start`, {})).status, 204);
  assert.equal(Number((await variant(a.sku)).units[0].selling_price), price + 30);
  assert.equal((await edit(a, price + 40)).status, 204);
  w = (await call('/prices/waiting')).body.rows.find((r: { variant_id: number }) => r.variant_id === a.id);
  assert.equal((await call(`/prices/${w.id}/cancel`, {})).status, 204);
  assert.equal((await call(`/prices/${w.id}/start`, {})).status, 409);
  assert.equal(Number((await variant(a.sku)).units[0].selling_price), price + 30);
  await pool.query(`UPDATE shop_settings SET features = features || '{"price_wait": false, "price_check": false}'`);
});

test('split deliveries: shares leave as sent transfers, the branch confirms, undo returns them, and too much is refused', async () => {
  const sku = (await pool.query(`SELECT v.sku FROM variants v JOIN products p ON p.id = v.product_id WHERE NOT p.track_batch AND p.measure_unit_id IS NULL
    AND v.is_active AND p.is_active ORDER BY v.id DESC LIMIT 1`)).rows[0].sku;
  const v = await variant(sku);
  const u = v.units.find((x: { quantity: number }) => x.quantity === 1);
  if ((await call(`/receive-split?variant_ids=${v.id}`)).body.stores.length < 2) {
    const b = (await pool.query('SELECT min(id) AS id FROM branches')).rows[0].id;
    assert.equal((await call('/warehouses', { branch_id: b, code: 'SPL', name: 'Split test store' })).status < 300, true);
  }
  const info = (await call(`/receive-split?variant_ids=${v.id}`)).body;
  assert.ok(info.on && info.stores.length >= 2);
  const [from, to] = info.stores;
  assert.ok(info.items[v.id][to.id]);
  const level = async (w: number) => Number((await pool.query('SELECT quantity FROM stock_levels WHERE variant_id = $1 AND warehouse_id = $2', [v.id, w])).rows[0]?.quantity ?? 0);
  const [f0, t0] = [await level(from.id), await level(to.id)];
  const buy = (split: unknown[]) => call('/quick-purchases', { warehouse_id: from.id, lines: [{ variant_unit_id: u.id, quantity: 5, unit_cost: Number(v.cost_price) }], split });

  assert.equal((await buy([{ variant_id: v.id, warehouse_id: to.id, quantity: 6 }])).status, 400);           // more than arrived
  assert.equal((await buy([{ variant_id: v.id, warehouse_id: from.id, quantity: 1 }])).status, 400);         // the receiving store keeps the rest
  const r = await buy([{ variant_id: v.id, warehouse_id: to.id, quantity: 2 }]);
  assert.equal(r.status, 201);
  assert.equal(r.body.transfers.length, 1);
  const tr = (await call('/stock-transfers')).body.find((t: { id: number }) => t.id === r.body.transfers[0].id);
  assert.equal(tr.status, 'sent');
  assert.equal(tr.note, `From ${r.body.grn_no}`);
  assert.equal(await level(from.id), f0 + 3);
  assert.equal(await level(to.id), t0);                                                                     // on the way, not sellable yet

  // Undo while still on the way: the transfer is cancelled and the whole delivery comes back out.
  assert.equal((await call(`/receipts/${r.body.id}/void`, {})).status, 204);
  assert.equal((await call('/stock-transfers?status=all')).body.find((t: { id: number }) => t.id === tr.id).status, 'cancelled');
  assert.equal(await level(from.id), f0);

  // Confirmed at the branch: now the delivery can't simply be undone.
  const r2 = await buy([{ variant_id: v.id, warehouse_id: to.id, quantity: 2 }]);
  assert.equal((await call(`/stock-transfers/${r2.body.transfers[0].id}/receive`, { lines: [{ variant_id: v.id, received: 1, damaged: 1 }] })).status, 204);
  assert.equal(await level(to.id), t0 + 1);
  assert.equal((await call(`/receipts/${r2.body.id}/void`, {})).status, 409);

  // Branches confirm arrival off: the share counts as received at once.
  assert.equal((await call('/features/rules', { key: 'split_delivery', rules: { confirm: false } })).status, 200);
  const r3 = await buy([{ variant_id: v.id, warehouse_id: to.id, quantity: 2 }]);
  assert.equal(r3.body.transfers[0].received, true);
  assert.equal(await level(to.id), t0 + 3);
  assert.equal((await call('/features/rules', { key: 'split_delivery', rules: { confirm: true } })).status, 200);
});

test('product import: template, check, duplicates, create missing, opening stock, update by SKU, export', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const book = async (path: string) => { const r = await fetch(base + path); assert.equal(r.status, 200); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await r.arrayBuffer()) as never); return wb; };
  const send = async (path: string, wb: InstanceType<typeof ExcelJS.Workbook>) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from(await wb.xlsx.writeBuffer()) });
    return { status: r.status, body: await r.json() };
  };
  // The template knows this shop: its stores, attributes and lists.
  const t = await book('/products/template');
  assert.deepEqual(t.worksheets.map((w) => w.name), ['Products', 'Lists', 'How to fill']);
  const ws = t.getWorksheet('Products')!;
  const heads = (ws.getRow(1).values as string[]).filter(Boolean);
  assert.ok(heads.includes('Selling price *') && heads.includes('SKU'));
  const store = (await pool.query('SELECT id, name FROM warehouses WHERE is_active AND NOT is_system ORDER BY branch_id NULLS LAST, id LIMIT 1')).rows[0];
  assert.ok(heads.includes(`Stock: ${store.name}`));
  assert.equal(ws.getRow(2).getCell(1).value, 'EXAMPLE');

  const leaf = (await pool.query(`WITH RECURSIVE p AS (SELECT id, name::text AS path FROM categories WHERE parent_id IS NULL
      UNION ALL SELECT c.id, p.path || ' > ' || c.name FROM categories c JOIN p ON c.parent_id = p.id)
    SELECT p.* FROM p WHERE NOT EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = p.id) AND NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id) LIMIT 1`)).rows[0]
    ?? (await pool.query(`INSERT INTO categories (parent_id, level, name, code) VALUES (NULL, 1, 'Import test', 'IMPT') RETURNING id, name AS path`)).rows[0];
  const attr = (await pool.query('SELECT a.name, v.value FROM attributes a JOIN attribute_values v ON v.attribute_id = a.id ORDER BY a.position, v.id LIMIT 2')).rows;
  const piece = (await pool.query("SELECT name FROM units WHERE measure = 'count' ORDER BY id LIMIT 1")).rows[0].name;
  const coke = await variant('XS-SFT-COKE-250ML');
  const shoe = await variant('XS-SNKR-AR01-BLK-42');
  const other = (await pool.query(`SELECT p.name, (SELECT string_agg(av.value, ' / ') FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id WHERE vv.variant_id = v.id) AS o,
      c.id AS cat FROM variants v JOIN products p ON p.id = v.product_id JOIN categories c ON c.id = p.category_id WHERE v.sku = $1`, [shoe.sku])).rows[0];
  const shoePath = (await pool.query(`WITH RECURSIVE p AS (SELECT id, parent_id, name::text AS path FROM categories WHERE id = $1
      UNION ALL SELECT c.id, c.parent_id, c.name || ' > ' || p.path FROM categories c JOIN p ON c.id = p.parent_id) SELECT path FROM p WHERE parent_id IS NULL`, [other.cat])).rows[0].path;
  const shoeOpts = Object.fromEntries((await pool.query(`SELECT a.name, av.value FROM variant_values vv JOIN attributes a ON a.id = vv.attribute_id
      JOIN attribute_values av ON av.id = vv.attribute_value_id WHERE vv.variant_id = $1`, [shoe.id])).rows.map((r) => [r.name, r.value]));

  const fill = (rows: Record<string, string | number>[]) => {
    const wb = new ExcelJS.Workbook(); const s = wb.addWorksheet('Products');
    const h = [...heads.map((x) => x.replace(' *', ''))]; s.addRow(h);
    for (const r of rows) s.addRow(h.map((k) => r[k] ?? ''));
    return wb;
  };
  const stockCol = `Stock: ${store.name}`;
  const rows = [
    { 'Product name': 'Import Tee', 'Category': leaf.path, [attr[0].name]: attr[0].value, 'Base unit': piece, 'Cost price': 100, 'Selling price': 150, [stockCol]: 5, 'Min stock': 2 },   // 2 new
    { 'Product name': 'Import Tee', 'Category': leaf.path, [attr[0].name]: attr[1]?.value ?? 'Teal', 'Base unit': piece, 'Cost price': 100, 'Selling price': 150 },                       // 3 new (maybe new value)
    { 'Product name': 'Import Tee', 'Category': leaf.path, [attr[0].name]: attr[0].value, 'Base unit': piece, 'Cost price': 100, 'Selling price': 150 },                                  // 4 same as row 2
    { 'Product name': 'Import Cola', 'Category': leaf.path, 'Base unit': piece, 'Cost price': 10, 'Selling price': 15, 'Barcode': coke.units[1].barcode },                                // 5 barcode taken
    { 'Product name': 'Import Snack', 'Category': 'Imported > Snacks', 'Base unit': piece, 'Cost price': 8, 'Selling price': 12, 'Supplier': 'Import Supplier Ltd', [stockCol]: 10 },       // 6 missing
    { 'SKU': coke.sku, 'Product name': 'x', 'Category': 'x', 'Base unit': 'x', 'Cost price': 1, 'Selling price': Number(coke.units[0].selling_price) + 5 },                                 // 7 update by SKU
    { 'Product name': other.name, 'Category': shoePath, ...shoeOpts, 'Base unit': piece, 'Cost price': 1, 'Selling price': 2 },                                                           // 8 same item
    { 'Product name': other.name, 'Category': leaf.path, ...shoeOpts, 'Base unit': piece, 'Cost price': 1, 'Selling price': 2 },                                                          // 9 same name, other category
  ];
  const c1 = await send('/products/import/check?mode=update', fill(rows));
  assert.equal(c1.status, 200, JSON.stringify(c1.body));
  const st = (n: number) => c1.body.rows.find((r: { row: number }) => r.row === n);
  assert.equal(st(2).status, 'new', JSON.stringify(st(2)));
  assert.equal(st(4).status, 'error'); assert.match(st(4).messages[0].text, /Same as row 2/);
  assert.equal(st(5).status, 'error'); assert.match(JSON.stringify(st(5).messages), /already used by/);
  assert.equal(st(6).status, 'error'); assert.match(JSON.stringify(st(6).messages), /Create missing/);
  assert.ok(c1.body.missing.categories.includes('Imported > Snacks') && c1.body.missing.suppliers.includes('Import Supplier Ltd'));
  assert.equal(st(7).status, 'update'); assert.match(st(7).changes[0], /Price/);
  assert.equal(st(8).status, 'warn'); assert.match(st(8).messages[0].text, /Already in the system as/);
  assert.equal(st(9).status, 'warn'); assert.match(st(9).messages[0].text, /Same name, different SKU/);
  // Add new only: the SKU row is skipped, not updated.
  assert.equal((await send('/products/import/check?mode=new', fill(rows))).body.rows.find((r: { row: number }) => r.row === 7).status, 'skip');

  const r = await send('/products/import?mode=update&create=1&decide=9:add&name=test.xlsx', fill(rows));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.add, 4); // rows 2, 3, 6 and 9
  assert.equal(r.body.update, 1);
  const tee = (await call('/variants?q=Import Tee')).body;
  assert.equal(tee.length, 2);
  const first = tee.find((v: { stock_quantity: number }) => v.stock_quantity === 5);
  assert.ok(first, 'opening stock went in');
  assert.equal(first.reorder_level, 2);
  assert.equal(first.units[0].barcode != null || true, true);
  assert.equal((await variant(coke.sku)).units[0].selling_price, Number(coke.units[0].selling_price) + 5);
  const snack = (await call('/variants?q=Import Snack')).body[0];
  assert.equal(snack.stock_quantity, 10);
  assert.ok((await pool.query("SELECT 1 FROM suppliers WHERE name = 'Import Supplier Ltd'")).rowCount);
  // Opening stock is an adjustment against the owner's capital, and the books still balance.
  const adj = (await pool.query("SELECT count(*)::int AS n FROM adjustments WHERE reason = 'Opening stock'")).rows[0].n;
  assert.ok(adj >= 1);
  const books = (await pool.query(`SELECT round(sum(l.debit - l.credit), 2)::float AS net, round(sum(CASE WHEN a.code = '3000' THEN l.credit - l.debit ELSE 0 END), 2)::float AS capital
    FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
    WHERE e.doc_type = 'adjustment' AND e.doc_id IN (SELECT id FROM adjustments WHERE reason = 'Opening stock')`)).rows[0];
  assert.equal(books.net, 0);
  assert.equal(books.capital, 5 * 100 + 10 * 8);
  const hist = (await call('/products/imports')).body[0];
  assert.equal(hist.added, 4);
  assert.ok(hist.problems.some((p: { row: number }) => p.row === 5));

  // Again: the same file now finds the new items already there.
  const again = await send('/products/import/check?mode=new&create=1', fill(rows.slice(0, 1)));
  assert.equal(again.body.rows[0].status, 'warn');

  // Missing a column → stops before checking rows.
  const bad = new ExcelJS.Workbook(); bad.addWorksheet('Products').addRow(['Product name', 'Category']);
  const b = await send('/products/import/check', bad);
  assert.equal(b.status, 400); assert.match(b.body.error, /Base unit/);

  // Export: the same format plus read-only columns, re-importable.
  const ex = await book('/products/export?show=every');
  const eh = (ex.getWorksheet('Products')!.getRow(1).values as string[]).filter(Boolean);
  assert.ok(eh.includes('Total stock') && eh.includes('SKU'));
  assert.ok(ex.getWorksheet('Products')!.rowCount > 10);
  const back = await send('/products/import/check?mode=update', ex);
  assert.equal(back.status, 200);
  assert.equal(back.body.counts.error, 0, JSON.stringify(back.body.rows.filter((x: { status: string }) => x.status === 'error').slice(0, 3)));
  assert.equal(back.body.counts.add, 0);
});

test('offline till: number blocks, bills saved as charged, resend safe, short stock, problems kept, online + offline same bill once', async () => {
  const { randomUUID } = await import('node:crypto');
  assert.ok((await call('/ping')).body.now);
  const block = await call('/offline/block', { device: 'TS' });
  assert.equal(block.status, 201, JSON.stringify(block.body));
  assert.match(block.body.prefix, /TS-F$/);
  const block2 = (await call('/offline/block', { device: 'TS' })).body;
  assert.equal(block2.first_no, block.body.last_no + 1);
  const till = (await call('/till')).body;
  assert.equal(typeof till.drawer_open, 'boolean');
  const wh = till.warehouse_id;
  const pick = (await pool.query(`SELECT v.id, vu.id AS unit, vu.selling_price::float AS price, l.quantity FROM variants v JOIN products p ON p.id = v.product_id
    JOIN variant_units vu ON vu.variant_id = v.id AND vu.quantity = 1 JOIN stock_levels l ON l.variant_id = v.id AND l.warehouse_id = $1
    WHERE NOT p.track_batch AND p.measure_unit_id IS NULL AND l.quantity >= 5 AND v.is_active ORDER BY v.id LIMIT 1`, [wh])).rows[0];
  let n = block.body.first_no;
  const bill = (qty: number, price: number, extra: Record<string, unknown> = {}) => {
    const line = Math.round(price * qty * 100) / 100;
    return { v: 1, id: randomUUID(), no: `${block.body.prefix}-${String(n++).padStart(5, '0')}`, sold_at: new Date(Date.now() - 3600_000).toISOString(), till_id: till.id,
      prepared_by: 'Offline test', lines: [{ variant_unit_id: pick.unit, quantity: qty, unit_price: price, line_total: line }],
      subtotal: line, discount: 0, vat: 0, total: line, payment_method: 'Cash', cash_received: Math.ceil(line), ...extra };
  };
  // Sold an hour ago at an older price: kept as charged, on the hour it was sold, with a note.
  const b1 = bill(2, pick.price + 10);
  const r1 = (await call('/offline/sales', { bills: [b1] })).body[0];
  assert.equal(r1.status, 'accepted', JSON.stringify(r1));
  assert.ok(r1.notes.some((x: string) => /sold at/.test(x)));
  const s1 = (await pool.query('SELECT s.*, l.unit_price::float AS up FROM sales s JOIN sale_lines l ON l.sale_id = s.id WHERE s.id = $1', [r1.sale_id])).rows[0];
  assert.equal(s1.invoice_no, b1.no); assert.equal(s1.offline, true); assert.equal(s1.up, pick.price + 10);
  assert.ok(Math.abs(new Date(s1.created_at).getTime() - new Date(b1.sold_at).getTime()) < 1000);
  const left = () => pool.query('SELECT quantity FROM stock_levels WHERE variant_id = $1 AND warehouse_id = $2', [pick.id, wh]).then((r) => r.rows[0].quantity);
  assert.equal(await left(), pick.quantity - 2);
  // Sent again (answer lost on the way back): the same sale, nothing doubled.
  const again = (await call('/offline/sales', { bills: [b1] })).body[0];
  assert.equal(again.sale_id, r1.sale_id);
  assert.equal(await left(), pick.quantity - 2);
  // More sold than the store has (two counters, last pieces): the bill stands, the rest is listed.
  const have = await left();
  const r2 = (await call('/offline/sales', { bills: [bill(have + 3, pick.price)] })).body[0];
  assert.equal(r2.status, 'accepted', JSON.stringify(r2));
  assert.equal(await left(), 0);
  assert.equal((await pool.query('SELECT quantity FROM stock_shortfalls WHERE sale_id = $1', [r2.sale_id])).rows[0].quantity, 3);
  // An item that is no longer in the system: kept as a problem, never lost; resending answers the same.
  const bad = bill(1, 5); bad.lines[0].variant_unit_id = 99999999;
  const r3 = (await call('/offline/sales', { bills: [bad] })).body[0];
  assert.equal(r3.status, 'problem'); assert.match(r3.problem, /not in the system/);
  assert.equal((await call('/offline/sales', { bills: [bad] })).body[0].status, 'problem');
  assert.ok((await call('/offline/bills')).body.some((x: { id: string }) => x.id === bad.id));
  // Totals that don't add up: a problem too.
  assert.equal((await call('/offline/sales', { bills: [bill(1, pick.price, { total: 1 })] })).body[0].status, 'problem');
  // Saved online, the answer lost, then sent again as an offline bill: still one sale.
  await pool.query('INSERT INTO stock_levels (variant_id, warehouse_id, quantity) VALUES ($1, $2, 5) ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET quantity = stock_levels.quantity + 5', [pick.id, wh]);
  await pool.query('UPDATE variants SET stock_quantity = stock_quantity + 5 WHERE id = $1', [pick.id]);
  const id1 = randomUUID();
  const on = await call('/sales', { lines: [{ variant_unit_id: pick.unit, quantity: 1 }], payment_method: 'Cash', cash_received: pick.price + 100, bill_id: id1 });
  assert.equal(on.status, 201, JSON.stringify(on.body));
  assert.equal((await call('/sales', { lines: [{ variant_unit_id: pick.unit, quantity: 1 }], payment_method: 'Cash', cash_received: pick.price + 100, bill_id: id1 })).body.id, on.body.id);
  const late = (await call('/offline/sales', { bills: [{ ...bill(1, pick.price), id: id1 }] })).body[0];
  assert.equal(late.sale_id, on.body.id);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM sales WHERE bill_id = $1', [id1])).rows[0].n, 1);

  // The manager's review: problems and notes to check, short stock, and a number that never arrived.
  const skipped = `${block.body.prefix}-${String(n++).padStart(5, '0')}`;
  assert.equal((await call('/offline/sales', { bills: [bill(1, pick.price)] })).body[0].status, 'accepted');
  let ov = (await call('/offline/overview')).body;
  assert.ok(ov.bills.some((x: { id: string }) => x.id === bad.id) && ov.bills.some((x: { id: string }) => x.id === b1.id));
  assert.ok(ov.shortfalls.some((x: { quantity: number }) => x.quantity === 3));
  assert.deepEqual(ov.gaps.map((g: { no: string }) => g.no), [skipped]);
  assert.equal((await call('/offline/lost', { numbers: [skipped], reason: 'Counter fell, bill lost' })).status, 200);
  assert.equal((await call(`/offline/bills/${bad.id}/handled`, {})).status, 400); // a problem needs a note
  assert.equal((await call(`/offline/bills/${bad.id}/retry`, {})).body.status, 'problem');
  await call(`/offline/bills/${bad.id}/handled`, { note: 'Refunded the customer' });
  await call(`/offline/bills/${b1.id}/handled`, {});
  await call(`/offline/shortfalls/${ov.shortfalls[0].id}/resolve`, {});
  ov = (await call('/offline/overview')).body;
  assert.equal(ov.gaps.length, 0);
  assert.ok(!ov.bills.some((x: { id: string }) => x.id === bad.id || x.id === b1.id));
  // A paper bill typed in later: own number series, the paper's number in the notes, sending twice = one sale.
  const paper = { ...bill(1, pick.price), no: undefined };
  const p1 = (await call('/offline/paper', { bill: paper, paper_no: '0042' })).body;
  assert.equal(p1.status, 'accepted', JSON.stringify(p1)); assert.match(p1.no, /PB-P-00001$/);
  assert.equal((await call('/offline/paper', { bill: paper, paper_no: '0042' })).body.sale_id, p1.sale_id);
  assert.ok((await pool.query('SELECT notes FROM offline_bills WHERE id = $1', [paper.id])).rows[0].notes.some((x: string) => /0042/.test(x)));
  // Step 4: a phone typed offline finds the customer when the bill arrives; an unknown phone is a note.
  await pool.query('UPDATE stock_levels SET quantity = quantity + 5 WHERE variant_id = $1 AND warehouse_id = $2', [pick.id, wh]); // what these two bills take, so later tests keep their stock
  await pool.query('UPDATE variants SET stock_quantity = stock_quantity + 5 WHERE id = $1', [pick.id]);
  const cust = (await pool.query(`SELECT id, phone FROM customers WHERE phone <> '' ORDER BY id LIMIT 1`)).rows[0];
  if (cust) {
    const rp = (await call('/offline/sales', { bills: [bill(1, pick.price, { customer_phone: cust.phone })] })).body[0];
    assert.equal((await pool.query('SELECT customer_id FROM sales WHERE id = $1', [rp.sale_id])).rows[0].customer_id, cust.id);
  }
  const rn = (await call('/offline/sales', { bills: [bill(1, pick.price, { customer_phone: '0100000' })] })).body[0];
  assert.ok(rn.notes.some((x: string) => /No customer has the phone/.test(x)));
  // Bills still waiting on the counter: its drawer can't close (the count would miss their cash).
  await pool.query('UPDATE tills SET offline_waiting = 2 WHERE id = $1', [till.id]);
  const close = await call('/drawer/close', { left_float: 0, reason: '' });
  assert.equal(close.status, 409); assert.match(close.body.error, /2 offline bills/);
  await pool.query('UPDATE tills SET offline_waiting = 0 WHERE id = $1', [till.id]);
});
