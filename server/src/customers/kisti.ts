// Kisti (installments): a bill paid as a down payment now and the rest in monthly parts.
// The rest (plus the service charge) is ordinary baki on the customer's account, so statements, payments, returns,
// write-offs and reminders all work as usual; this file adds the plan, its dates, and which parts are paid or late.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { cents, fail, fmtMoney, id } from '../core/util.js';

export type KistiRules = { on: boolean; min_down_pct: number; plans: { months: number; charge: number }[]; guarantor_months: number; nid_required: boolean };

export async function kistiRules(c: Db): Promise<KistiRules> {
  const r = (await c.query('SELECT kisti_on, kisti_min_down_pct, kisti_plans, kisti_guarantor_months, kisti_nid_required FROM shop_settings')).rows[0];
  return { on: r.kisti_on, min_down_pct: Number(r.kisti_min_down_pct), plans: r.kisti_plans, guarantor_months: r.kisti_guarantor_months, nid_required: r.kisti_nid_required };
}

export const kistiBody = z.object({
  months: z.coerce.number().int().positive(),
  first_due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the first installment date'),
  nid: z.string().trim().max(30).default(''),
  guarantor_name: z.string().trim().max(100).default(''),
  guarantor_phone: z.string().trim().max(30).default(''),
  imei: z.string().trim().max(40).default(''),
});
export type KistiInput = z.infer<typeof kistiBody>;

// Same day each month; a short month uses its last day (31 Jan → 28 Feb).
const addMonths = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
};
// Equal parts in paisa; the last part takes the rounding.
export const schedule = (total: number, months: number, first: string) => {
  const part = Math.floor(total / months);
  return Array.from({ length: months }, (_, i) => ({ n: i + 1, due_date: addMonths(first, i), amount: i === months - 1 ? total - part * (months - 1) : part }));
};

// Checks a kisti sale before it is saved; returns the service charge in paisa.
export async function checkKisti(c: Db, k: KistiInput, o: { customer: { id: number; nid: string; name: string } | null; variantIds: number[]; total: number; rest: number; today: string }) {
  const rules = await kistiRules(c);
  if (!rules.on) fail(400, 'Installments are turned off in Setup → Rules');
  if (!o.customer) return fail(400, 'Choose the customer for an installment sale');
  const plan = rules.plans.find((p) => p.months === k.months) ?? fail(400, `Choose one of the plans: ${rules.plans.map((p) => `${p.months} months`).join(', ')}`);
  const off = (await c.query(`SELECT DISTINCT p.name FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN departments d ON d.id = dept_of_variant(v.id)
    WHERE v.id = ANY($1) AND NOT COALESCE(d.kisti_allowed, false)`, [o.variantIds])).rows;
  if (off.length) fail(400, `Installments are not allowed for ${off.map((r) => r.name).join(', ')} (Setup → Rules → Installments)`);
  if (o.rest <= 0) fail(400, 'Nothing is left to pay in installments');
  const down = o.total - o.rest;
  if (down < Math.ceil(o.total * rules.min_down_pct / 100)) fail(400, `The down payment must be at least ${rules.min_down_pct}% (${fmtMoney(Math.ceil(o.total * rules.min_down_pct / 100) / 100)})`);
  if (k.first_due <= o.today) fail(400, 'The first installment date must be after today');
  const nid = k.nid || o.customer.nid;
  if (rules.nid_required && !nid) fail(400, `Enter ${o.customer.name}'s national ID number for an installment sale`);
  if (k.nid && k.nid !== o.customer.nid) await c.query('UPDATE customers SET nid = $2 WHERE id = $1', [o.customer.id, k.nid]);
  if (rules.guarantor_months && k.months >= rules.guarantor_months && (!k.guarantor_name || !k.guarantor_phone))
    fail(400, `A guarantor (name and phone) is needed for ${rules.guarantor_months} months or more`);
  return { charge: Math.round(o.rest * plan.charge / 100), pct: plan.charge };
}

export async function saveKisti(c: Db, k: KistiInput, o: { saleId: number; customerId: number; down: number; rest: number; charge: number; pct: number }) {
  const no = await nextNo(c, 'KST');
  const p = (await c.query(`INSERT INTO kisti_plans (plan_no, sale_id, customer_id, down_payment, financed, charge_pct, charge, months, guarantor_name, guarantor_phone, imei)
    VALUES ($1, $2, $3, $4 / 100.0, $5 / 100.0, $6, $7 / 100.0, $8, $9, $10, $11) RETURNING id`,
    [no, o.saleId, o.customerId, o.down, o.rest, o.pct, o.charge, k.months, k.guarantor_name, k.guarantor_phone, k.imei])).rows[0];
  for (const s of schedule(o.rest + o.charge, k.months, k.first_due))
    await c.query('INSERT INTO kisti_installments (plan_id, n, due_date, amount) VALUES ($1, $2, $3, $4 / 100.0)', [p.id, s.n, s.due_date, s.amount]);
}

// Each plan with what is still owed on it. The customer's balance pays their oldest bills first, so whatever they
// still owe sits on their newest credit bills: walk them newest first to find how much of this plan is unpaid.
export async function kistiPlans(c: Db, customerId?: number) {
  const plans = (await c.query(`
    SELECT k.*, s.invoice_no, s.total, s.created_at AS sold_at, cu.name, cu.phone, cu.nid,
      (SELECT string_agg(p.name, ', ') FROM sale_lines l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id WHERE l.sale_id = s.id) AS items,
      (SELECT json_agg(json_build_object('n', i.n, 'due_date', i.due_date::text, 'amount', i.amount) ORDER BY i.n) FROM kisti_installments i WHERE i.plan_id = k.id) AS parts
    FROM kisti_plans k JOIN sales s ON s.id = k.sale_id JOIN customers cu ON cu.id = k.customer_id
    WHERE s.voided_at IS NULL AND ($1::bigint IS NULL OR k.customer_id = $1) ORDER BY k.id DESC`, [customerId ?? null])).rows;
  if (!plans.length) return [];
  const ids = [...new Set(plans.map((p) => Number(p.customer_id)))];
  const owes = new Map((await c.query(`SELECT l.party_id AS id, sum(l.debit - l.credit) AS b FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
    WHERE a.code = '1500' AND l.party_type = 'customer' AND l.party_id = ANY($1) GROUP BY l.party_id`, [ids])).rows.map((r) => [Number(r.id), cents(r.b)]));
  const bills = (await c.query(`SELECT id, customer_id, on_credit + kisti_charge AS owed FROM sales WHERE voided_at IS NULL AND customer_id = ANY($1)
    AND on_credit + kisti_charge > 0 ORDER BY created_at DESC, id DESC`, [ids])).rows;
  const open = new Map<number, number>(); // sale id → paisa still owed on it
  for (const cid of ids) {
    let left = Math.max(0, owes.get(cid) ?? 0);
    for (const b of bills) if (Number(b.customer_id) === cid) { const n = Math.min(left, cents(b.owed)); open.set(Number(b.id), n); left -= n; }
  }
  const today = new Date().toLocaleDateString('en-CA');
  return plans.map((p) => {
    const parts = p.parts as { n: number; due_date: string; amount: number }[];
    const planTotal = parts.reduce((t, x) => t + cents(x.amount), 0);
    const left = Math.min(planTotal, open.get(Number(p.sale_id)) ?? 0);
    let paid = planTotal - left;
    const schedule = parts.map((x) => { const a = cents(x.amount); const got = Math.min(a, paid); paid -= got; return { ...x, amount: a / 100, paid: got / 100, done: got === a }; });
    const late = schedule.filter((x) => !x.done && x.due_date < today);
    const next = schedule.find((x) => !x.done) ?? null;
    return {
      id: Number(p.id), plan_no: p.plan_no, sale_id: Number(p.sale_id), invoice_no: p.invoice_no, customer_id: Number(p.customer_id), name: p.name, phone: p.phone, nid: p.nid,
      items: p.items, imei: p.imei, guarantor_name: p.guarantor_name, guarantor_phone: p.guarantor_phone, sold_at: p.sold_at,
      total: Number(p.total), down_payment: Number(p.down_payment), financed: Number(p.financed), charge_pct: Number(p.charge_pct), charge: Number(p.charge), months: p.months,
      plan_total: planTotal / 100, left: left / 100, schedule, next, late_count: late.length, late_amount: late.reduce((t, x) => t + x.amount - x.paid, 0),
      days_late: late.length ? Math.floor((Date.parse(today) - Date.parse(late[0].due_date)) / 86400000) : 0,
      status: left === 0 ? 'done' : late.length ? 'late' : 'running',
    };
  });
}

export function registerKisti(app: Express) {
  app.get('/api/kisti', async (req, res) => {
    const cid = id.optional().parse(req.query.customer_id || undefined);
    res.json(await kistiPlans(pool, cid));
  });

  app.get('/api/kisti/settings', async (_req, res) => {
    res.json({ ...(await kistiRules(pool)),
      departments: (await pool.query('SELECT id, name, kisti_allowed FROM departments WHERE is_active ORDER BY name')).rows });
  });

  app.post('/api/kisti/settings', async (req, res) => {
    const b = z.object({
      on: z.boolean(), min_down_pct: z.coerce.number().min(0).max(100),
      plans: z.array(z.object({ months: z.coerce.number().int().min(1).max(60), charge: z.coerce.number().min(0).max(100) })).min(1, 'Add at least one plan'),
      guarantor_months: z.coerce.number().int().min(0).max(60), nid_required: z.boolean(),
      departments: z.array(z.object({ id, kisti_allowed: z.boolean() })).default([]),
    }).parse(req.body);
    if (new Set(b.plans.map((p) => p.months)).size !== b.plans.length) fail(400, 'Two plans have the same number of months');
    preparedBy(req);
    await tx(async (c) => {
      await c.query('UPDATE shop_settings SET kisti_on = $1, kisti_min_down_pct = $2, kisti_plans = $3, kisti_guarantor_months = $4, kisti_nid_required = $5',
        [b.on, b.min_down_pct, JSON.stringify([...b.plans].sort((x, y) => x.months - y.months)), b.guarantor_months, b.nid_required]);
      for (const d of b.departments) await c.query('UPDATE departments SET kisti_allowed = $2 WHERE id = $1', [d.id, d.kisti_allowed]);
    });
    res.status(204).end();
  });
}
