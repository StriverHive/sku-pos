// Stock transfers between warehouses: requested → sent (on the way) → received. Inside one company no money changes
// hands: stock moves at the average cost, so the company's stock value never changes. While on the way the goods sit in
// the hidden "On the way" warehouse, so they still count and neither side can sell them. Batches keep their numbers and
// expiry dates on the trip. Goods that arrive broken are written off as a "Damaged" adjustment.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { fail, id } from '../core/util.js';
import { postDoc } from '../accounting/postings.js';
import { approvalBody, needApproval } from '../settings/foundation.js';
import { type Db, type Doc, moveStock, nextNo, preparedBy, storeOf } from './stock.js';

const transitOf = async (c: Db) => (await c.query(`SELECT id FROM warehouses WHERE code = 'ROAD' AND is_system`)).rows[0].id as number;

// n units from one warehouse to another. batches: exactly which batch rows (in `from`) to take; else first expiry first.
async function carry(c: Db, o: { variantId: number; n: number; from: number; to: number; doc: Doc; by: string; batches?: { batch_id: number; qty: number }[] }) {
  const pieces = o.batches?.length ? o.batches.filter((b) => b.qty > 0)
    : (await moveStock(c, { variantId: o.variantId, change: -o.n, reason: 'transfer_out', doc: o.doc, by: o.by, warehouseId: o.from, expired: 'first' }))
      .parts.map((p) => ({ batch_id: p.batch_id, qty: -p.change, out: true }));
  for (const p of pieces as { batch_id: number | null; qty: number; out?: boolean }[]) {
    if (!p.out) await moveStock(c, { variantId: o.variantId, change: -p.qty, reason: 'transfer_out', doc: o.doc, by: o.by, warehouseId: o.from, batchId: p.batch_id });
    await moveStock(c, { variantId: o.variantId, change: p.qty, reason: 'transfer_in', doc: o.doc, by: o.by, warehouseId: o.to, batchId: p.batch_id });
  }
}

// What of this transfer is still on the way, per item and batch (first expiry first).
async function onTheWay(c: Db, transferId: number, transit: number) {
  return (await c.query(`SELECT m.variant_id, m.batch_id, sum(m.change)::int AS qty FROM stock_movements m LEFT JOIN batches b ON b.id = m.batch_id
    WHERE m.doc_type = 'transfer' AND m.doc_id = $1 AND m.warehouse_id = $2
    GROUP BY m.variant_id, m.batch_id, b.expiry_date HAVING sum(m.change) > 0 ORDER BY b.expiry_date NULLS FIRST, m.batch_id`, [transferId, transit])).rows as
    { variant_id: number; batch_id: number | null; qty: number }[];
}
// Take n of one item from what is on the way, batch by batch.
function take(left: { variant_id: number; batch_id: number | null; qty: number }[], variantId: number, n: number) {
  const out: { batch_id: number; qty: number }[] = [];
  for (const r of left.filter((x) => x.variant_id === variantId)) {
    if (!n) break;
    const q = Math.min(n, r.qty);
    r.qty -= q; n -= q;
    out.push({ batch_id: r.batch_id as number, qty: q });
  }
  return out;
}

type SendOpts = { lines?: { variant_id: number; quantity: number }[]; approval?: z.infer<typeof approvalBody>; noApproval?: boolean };
/** Send: what is really packed (can be less than asked). Above the approval limit the manager's PIN is needed. */
export async function sendTransfer(c: Db, tid: number, by: string, o: SendOpts = {}) {
  const t = (await c.query('SELECT * FROM stock_transfers WHERE id = $1 FOR UPDATE', [tid])).rows[0] ?? fail(404, 'No such transfer');
  if (t.status !== 'requested') fail(409, `This transfer is already ${t.status}`);
  const lines = (await c.query('SELECT l.*, v.cost_price FROM stock_transfer_lines l JOIN variants v ON v.id = l.variant_id WHERE transfer_id = $1', [tid])).rows;
  const qty = new Map(o.lines?.map((l) => [l.variant_id, l.quantity]) ?? []);
  const send = lines.map((l) => ({ ...l, n: qty.get(Number(l.variant_id)) ?? l.quantity }));
  if (!send.some((l) => l.n > 0)) fail(400, 'Nothing to send');
  const doc = { type: 'transfer', id: tid, no: t.trf_no };
  const value = Math.round(send.reduce((s, l) => s + l.n * Number(l.cost_price), 0) * 100) / 100;
  if (!o.noApproval) await needApproval(c, { kind: 'transfer', value, doc, approval: o.approval, by, what: 'This transfer' });
  const transit = await transitOf(c);
  for (const l of send) {
    if (l.n) await carry(c, { variantId: Number(l.variant_id), n: l.n, from: t.from_id, to: transit, doc, by });
    await c.query('UPDATE stock_transfer_lines SET sent_qty = $2 WHERE id = $1', [l.id, l.n]);
  }
  await c.query(`UPDATE stock_transfers SET status = 'sent', sent_by = $2, sent_at = now() WHERE id = $1`, [tid, by]);
}

/** Receive: for each item, how many arrived good and how many broken; together they must match what was sent. */
export async function receiveTransfer(c: Db, tid: number, by: string, lines_in: { variant_id: number; received: number; damaged: number }[]) {
  const t = (await c.query('SELECT * FROM stock_transfers WHERE id = $1 FOR UPDATE', [tid])).rows[0] ?? fail(404, 'No such transfer');
  if (t.status !== 'sent') fail(409, t.status === 'requested' ? 'It has not been sent yet' : `This transfer is already ${t.status}`);
  const lines = (await c.query(`SELECT l.*, p.name FROM stock_transfer_lines l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
    WHERE transfer_id = $1 AND sent_qty > 0`, [tid])).rows;
  const got = new Map(lines_in.map((l) => [l.variant_id, l]));
  for (const l of lines) {
    const g = got.get(Number(l.variant_id)) ?? fail(400, `How many ${l.name} arrived?`);
    if (g.received + g.damaged !== l.sent_qty) fail(400, `${l.name}: ${l.sent_qty} were sent; good and broken together must make ${l.sent_qty}`);
  }
  const transit = await transitOf(c);
  const doc = { type: 'transfer', id: tid, no: t.trf_no };
  const left = await onTheWay(c, tid, transit);
  for (const l of lines) {
    const g = got.get(Number(l.variant_id))!;
    if (g.received) await carry(c, { variantId: Number(l.variant_id), n: g.received, from: transit, to: t.to_id, doc, by, batches: take(left, Number(l.variant_id), g.received) });
    await c.query('UPDATE stock_transfer_lines SET received_qty = $2, damaged_qty = $3 WHERE id = $1', [l.id, g.received, g.damaged]);
  }
  // Way 2 (each branch owns its stock): goods crossing to another branch are owed for, at what they left at.
  const way2 = (await c.query(`SELECT s.stock_owner = 'branch' AND f.branch_id IS DISTINCT FROM o.branch_id AS on FROM shop_settings s, warehouses f, warehouses o
    WHERE f.id = $1 AND o.id = $2`, [t.from_id, t.to_id])).rows[0].on;
  if (way2) {
    await c.query(`UPDATE stock_transfers SET value = (SELECT COALESCE(-sum(change * unit_cost), 0) FROM stock_movements
      WHERE doc_type = 'transfer' AND doc_id = $1 AND reason = 'transfer_out' AND warehouse_id = $2) WHERE id = $1`, [tid, t.from_id]);
    await postDoc(c, 'stock_transfer', tid, { by });
  }
  // Broken on the way: one "Damaged" adjustment, at the receiving store, written off in the books.
  const broken = lines.filter((l) => got.get(Number(l.variant_id))!.damaged > 0);
  if (broken.length) {
    const no = await nextNo(c, 'ADJ');
    const a = (await c.query(`INSERT INTO adjustments (adj_no, reason, note, prepared_by, warehouse_id) VALUES ($1, 'Damaged', $2, $3, $4) RETURNING id`,
      [no, `Arrived damaged (${t.trf_no})`, by, t.to_id])).rows[0];
    for (const l of broken) {
      const n = got.get(Number(l.variant_id))!.damaged;
      for (const p of take(left, Number(l.variant_id), n)) {
        await moveStock(c, { variantId: Number(l.variant_id), change: -p.qty, reason: 'adjustment', doc: { type: 'adjustment', id: a.id, no }, by, warehouseId: transit, batchId: p.batch_id });
        await c.query('INSERT INTO adjustment_lines (adjustment_id, variant_id, before_qty, change, batch_id) VALUES ($1, $2, $3, $4, $5)',
          [a.id, l.variant_id, p.qty, -p.qty, p.batch_id]);
      }
    }
    await postDoc(c, 'adjustment', a.id, { by });
  }
  await c.query(`UPDATE stock_transfers SET status = 'received', received_by = $2, received_at = now() WHERE id = $1`, [tid, by]);
}

/** Cancel: a request simply closes; goods already on the way go back to the store that sent them. */
export async function cancelTransfer(c: Db, tid: number, by: string) {
  const t = (await c.query('SELECT * FROM stock_transfers WHERE id = $1 FOR UPDATE', [tid])).rows[0] ?? fail(404, 'No such transfer');
  if (!['requested', 'sent'].includes(t.status)) fail(409, `This transfer is already ${t.status}`);
  if (t.status === 'sent') {
    const transit = await transitOf(c);
    const doc = { type: 'transfer', id: tid, no: t.trf_no };
    const left = await onTheWay(c, tid, transit);
    for (const v of new Set(left.map((r) => r.variant_id))) {
      const n = left.filter((r) => r.variant_id === v).reduce((s, r) => s + r.qty, 0);
      await carry(c, { variantId: v, n, from: transit, to: t.from_id, doc, by, batches: take(left, v, n) });
    }
  }
  await c.query(`UPDATE stock_transfers SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [tid]);
}

/** A new transfer request. receiptId: made from a delivery (Split deliveries to branches). */
export async function makeTransfer(c: Db, o: { from: number; to: number; lines: { variant_id: number; quantity: number }[]; note: string; by: string;
  priority?: 'normal' | 'urgent'; neededBy?: string | null; receiptId?: number | null }) {
  const row = (await c.query(`INSERT INTO stock_transfers (trf_no, from_id, to_id, priority, needed_by, note, requested_by, receipt_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [await nextNo(c, 'STR'), o.from, o.to, o.priority ?? 'normal', o.neededBy ?? null, o.note, o.by, o.receiptId ?? null])).rows[0];
  for (const l of o.lines) await c.query('INSERT INTO stock_transfer_lines (transfer_id, variant_id, quantity) VALUES ($1, $2, $3)', [row.id, l.variant_id, l.quantity]);
  return row;
}

const LIST = `
  SELECT t.*, f.name AS from_name, w.name AS to_name, f.branch_id AS from_branch, w.branch_id AS to_branch,
    t.status IN ('requested', 'sent') AND t.needed_by < now() AS late,
    (SELECT json_agg(json_build_object('variant_id', l.variant_id, 'name', p.name, 'sku', v.sku, 'options', COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position)
        FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), ''),
      'unit', (SELECT u.name FROM variant_units vu JOIN units u ON u.id = vu.unit_id WHERE vu.variant_id = v.id AND vu.quantity = 1),
      'quantity', l.quantity, 'sent_qty', l.sent_qty, 'received_qty', l.received_qty, 'damaged_qty', l.damaged_qty,
      'available', COALESCE((SELECT quantity FROM stock_levels s WHERE s.variant_id = v.id AND s.warehouse_id = t.from_id), 0)) ORDER BY l.id)
     FROM stock_transfer_lines l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id WHERE l.transfer_id = t.id) AS lines
  FROM stock_transfers t JOIN warehouses f ON f.id = t.from_id JOIN warehouses w ON w.id = t.to_id`;

export function registerTransfers(app: Express) {
  // Open ones first: urgent, then by when they are needed.
  app.get('/api/stock-transfers', async (req, res) => {
    const open = req.query.status !== 'all';
    res.json((await pool.query(`${LIST} ${open ? "WHERE t.status IN ('requested', 'sent')" : ''}
      ORDER BY t.status NOT IN ('requested', 'sent'), t.priority = 'urgent' DESC, t.needed_by NULLS LAST, t.id DESC LIMIT 200`)).rows);
  });

  app.post('/api/stock-transfers', async (req, res) => {
    const b = z.object({
      from_id: id, to_id: id, priority: z.enum(['normal', 'urgent']).default('normal'), needed_by: z.string().datetime({ offset: true }).nullish(),
      note: z.string().trim().max(200).default(''),
      lines: z.array(z.object({ variant_id: id, quantity: z.coerce.number().int().positive() })).min(1, 'Add at least one item'),
    }).parse(req.body);
    if (b.from_id === b.to_id) fail(400, 'Choose two different stores');
    if (new Set(b.lines.map((l) => l.variant_id)).size !== b.lines.length) fail(400, 'An item is listed twice');
    const by = preparedBy(req);
    const t = await tx(async (c) => {
      await storeOf(c, b.from_id); await storeOf(c, b.to_id);
      return makeTransfer(c, { from: b.from_id, to: b.to_id, lines: b.lines, note: b.note, by, priority: b.priority, neededBy: b.needed_by ?? null });
    });
    res.status(201).json(t);
  });

  app.post('/api/stock-transfers/:id/send', async (req, res) => {
    const tid = id.parse(req.params.id);
    const b = z.object({ lines: z.array(z.object({ variant_id: id, quantity: z.coerce.number().int().min(0) })).optional(), approval: approvalBody }).parse(req.body);
    const by = preparedBy(req);
    await tx((c) => sendTransfer(c, tid, by, { lines: b.lines, approval: b.approval }));
    res.status(204).end();
  });

  app.post('/api/stock-transfers/:id/receive', async (req, res) => {
    const tid = id.parse(req.params.id);
    const b = z.object({ lines: z.array(z.object({ variant_id: id, received: z.coerce.number().int().min(0), damaged: z.coerce.number().int().min(0).default(0) })) }).parse(req.body);
    const by = preparedBy(req);
    await tx((c) => receiveTransfer(c, tid, by, b.lines));
    res.status(204).end();
  });

  app.post('/api/stock-transfers/:id/cancel', async (req, res) => {
    const tid = id.parse(req.params.id);
    const by = preparedBy(req);
    await tx((c) => cancelTransfer(c, tid, by));
    res.status(204).end();
  });
}
