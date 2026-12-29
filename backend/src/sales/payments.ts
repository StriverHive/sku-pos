// Payment methods (Setup → Payment methods) and split payment. Cash lands in the counter's drawer; every other
// method in its own money account. Tables: payment_methods, sale_payments (migration 012).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { type Db } from '../inventory/stock.js';
import { cents, fail, id, money } from '../core/util.js';

export type Method = { id: number; name: string; kind: 'cash' | 'mobile' | 'card' | 'bank'; account_id: number | null; ref_rule: 'off' | 'optional' | 'required'; is_active: boolean };
const LEGACY: Record<string, Method['kind']> = { Mobile: 'mobile', Card: 'card' }; // older screens and data send these

export const paymentsBody = z.array(z.object({ method_id: id, amount: money, reference: z.string().trim().max(40).default('') })).max(4).optional();

// The QR picture (customer display) stays out: only has_qr comes back.
export const methods = async (c: Db) => (await c.query('SELECT *, qr IS NOT NULL AS has_qr FROM payment_methods ORDER BY position, id')).rows
  .map(({ qr: _qr, ...m }) => m) as Method[];

/** A method by id, or by name ('Cash', 'bKash'; the old 'Mobile' / 'Card' mean the first active one of that kind). */
export function methodOf(all: Method[], m: number | string): Method {
  const found = typeof m === 'number' ? all.find((x) => x.id === m)
    : all.find((x) => x.name.toLowerCase() === m.toLowerCase()) ?? (m === 'Cash' ? all.find((x) => x.kind === 'cash')
      : all.find((x) => x.kind === LEGACY[m] && x.is_active) ?? all.find((x) => x.kind === LEGACY[m]));
  if (!found) fail(400, `Unknown payment method ${m}`);
  if (!found!.is_active) fail(409, `${found!.name} is switched off (Setup → Payment methods)`);
  return found!;
}

/**
 * How a bill of `due` cents is paid. Card, mobile and bank never pay more than is due; only cash gives change.
 * Returns the parts as kept (cash after change), the cash handed over and the change.
 */
export function splitPay(all: Method[], due: number, b: { payments?: z.infer<typeof paymentsBody>; payment_method: string; cash_received?: number }) {
  const given = b.payments?.length
    ? b.payments.map((p) => ({ m: methodOf(all, p.method_id), amount: cents(p.amount), reference: p.reference }))
    : (() => { const m = methodOf(all, b.payment_method); return [{ m, amount: m.kind === 'cash' ? cents(b.cash_received ?? (due === 0 ? 0 : -1)) : due, reference: '' }]; })();
  if (due === 0) return { parts: [], cashIn: given.some((p) => p.m.kind === 'cash') ? 0 : null, change: given.some((p) => p.m.kind === 'cash') ? 0 : null, name: given[0].m.name };
  if (b.payments?.length && given.some((p) => p.amount <= 0)) fail(400, 'Every payment needs an amount');
  for (const p of given) if (p.m.ref_rule === 'required' && !p.reference) fail(400, `Enter the ${p.m.name} reference (transaction ID or slip no.)`);
  const cashIn = given.filter((p) => p.m.kind === 'cash').reduce((t, p) => t + p.amount, 0);
  const other = given.reduce((t, p) => t + (p.m.kind === 'cash' ? 0 : p.amount), 0);
  if (other > due) fail(400, "Card, mobile and bank can't pay more than is due; only cash gives change");
  if (cashIn + other < due) fail(400, given.length === 1 && given[0].m.kind === 'cash' ? 'Cash received is less than the amount due' : 'The payments are less than the amount due');
  let change = cashIn + other - due;
  const hasCash = given.some((p) => p.m.kind === 'cash');
  const parts = given.map((p) => {
    if (p.m.kind !== 'cash' || !change) return p;
    const off = Math.min(change, p.amount); change -= off;
    return { ...p, amount: p.amount - off };
  }).filter((p) => p.amount > 0);
  return { parts, cashIn: hasCash ? cashIn : null, change: hasCash ? cashIn + other - due : null, name: parts.length > 1 ? 'Split' : (parts[0] ?? given[0]).m.name };
}

/** A wallet, card or bank reference is used once, on bills and customer payments alike (cheque numbers are left out). */
export async function refsUnused(c: Db, parts: { kind: string; reference: string }[]) {
  const refs = parts.filter((p) => p.kind !== 'cash' && p.reference).map((p) => p.reference.trim().toLowerCase());
  if (new Set(refs).size < refs.length) fail(409, 'The same reference is entered twice');
  for (const r of refs) {
    const hit = (await c.query(`SELECT s.invoice_no AS no FROM sale_payments p JOIN sales s ON s.id = p.sale_id JOIN payment_methods m ON m.id = p.method_id
        WHERE lower(p.reference) = $1 AND p.reference <> '' AND m.kind <> 'cash' AND s.voided_at IS NULL
      UNION ALL SELECT rcv_no FROM customer_receipts WHERE lower(reference) = $1 AND reference <> '' AND voided_at IS NULL AND NOT is_cheque LIMIT 1`, [r])).rows[0];
    if (hit) fail(409, `Reference ${r} was already used on ${hit.no}`);
  }
}

export function registerPayments(app: Express) {
  app.get('/api/payment-methods', async (req, res) => {
    const all = await methods(pool);
    res.json(req.query.all ? all : all.filter((m) => m.is_active));
  });

  app.post('/api/payment-methods', async (req, res) => {
    const b = z.object({
      id: id.optional(), name: z.string().trim().min(1).max(40), kind: z.enum(['cash', 'mobile', 'card', 'bank']),
      account_id: id.nullable().default(null), ref_rule: z.enum(['off', 'optional', 'required']).default('optional'),
      is_active: z.boolean().default(true), position: z.coerce.number().int().min(0).max(99).default(5),
    }).parse(req.body);
    const out = await tx(async (c) => {
      const was = b.id ? (await c.query('SELECT * FROM payment_methods WHERE id = $1', [b.id])).rows[0] ?? fail(404, 'Payment method not found') : null;
      if ((was?.kind === 'cash') !== (b.kind === 'cash')) fail(400, was ? "A method's kind can't change to or from cash" : 'There is one cash method already');
      if (b.kind === 'cash') { if (!b.is_active) fail(409, 'Cash cannot be switched off'); b.account_id = null; }
      else {
        const a = (await c.query('SELECT money_type, is_active FROM ledger_accounts WHERE id = $1', [b.account_id])).rows[0];
        if (!a?.money_type || a.money_type === 'cash') fail(400, 'Choose the bank or wallet account this money goes into');
        if (!a.is_active) fail(409, 'That account is switched off');
      }
      if ((await c.query('SELECT 1 FROM payment_methods WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2', [b.name, b.id ?? null])).rowCount) fail(409, 'That name is already used');
      return (b.id
        ? await c.query('UPDATE payment_methods SET name = $2, account_id = $3, ref_rule = $4, is_active = $5, position = $6 WHERE id = $1 RETURNING *',
          [b.id, b.name, b.account_id, b.ref_rule, b.is_active, b.position])
        : await c.query('INSERT INTO payment_methods (name, kind, account_id, ref_rule, is_active, position) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
          [b.name, b.kind, b.account_id, b.ref_rule, b.is_active, b.position])).rows[0];
    });
    res.json(out);
  });

  // How often a method was used; a method never used can be deleted (a used one is only switched off).
  const usage = async (c: Db, m: Method) => (await c.query(`SELECT
      (SELECT count(DISTINCT sale_id) FROM sale_payments WHERE method_id = $1)
        + (SELECT count(*) FROM sales s WHERE s.payment_method = $2 AND NOT EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id)) AS sales,
      (SELECT count(*) FROM customer_receipts WHERE method_id = $1) AS receipts,
      (SELECT count(*) FROM returns WHERE refund_method_id = $1 OR refund_method = $2) AS refunds`, [m.id, m.name])).rows[0] as Record<string, string>;
  const usedText = (u: Record<string, string>) => [['sales', 'sale'], ['receipts', 'customer payment'], ['refunds', 'refund']]
    .filter(([k]) => Number(u[k])).map(([k, w]) => `${u[k]} ${w}${Number(u[k]) === 1 ? '' : 's'}`).join(', ');

  app.get('/api/payment-methods/:id/usage', async (req, res) => {
    const m = (await methods(pool)).find((x) => x.id === id.parse(req.params.id)) ?? fail(404, 'Payment method not found');
    const used = m.kind === 'cash' ? 'Cash is the cash drawer' : usedText(await usage(pool, m));
    res.json({ can_delete: !used, used });
  });

  app.post('/api/payment-methods/:id/delete', async (req, res) => {
    const mid = id.parse(req.params.id);
    await tx(async (c) => {
      const m = (await c.query('SELECT * FROM payment_methods WHERE id = $1 FOR UPDATE', [mid])).rows[0] as Method | undefined;
      if (!m) fail(404, 'Already deleted');
      if (m!.kind === 'cash') fail(409, 'Cash cannot be deleted; the cash drawer needs it');
      const used = usedText(await usage(c, m!));
      if (used) fail(409, `${m!.name} was used on ${used}. Switch it off instead (untick Shown at the till)`);
      await c.query('DELETE FROM payment_methods WHERE id = $1', [mid]);
    });
    res.status(204).end();
  });
}
