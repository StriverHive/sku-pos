// Manager approval at the till (Setup → Rules → Manager approval at the till). Each risky action is free, recorded
// (kept in the report, no PIN) or needs the manager PIN. The PIN rides on the request that does the action, so the
// server decides: a changed screen cannot skip it. Table: approvals (migration 010).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { currentTill, mustTill } from '../core/till.js';
import { type Db, preparedBy } from '../inventory/stock.js';
import { checkPin } from '../settings/foundation.js';
import { cents, fail, fmtMoney } from '../core/util.js';
import { featureOn, featureRules, unpaidRules } from '../settings/features.js';

export const ACTIONS = ['remove_item', 'clear_bill', 'void_sale', 'discount', 'delete_hold', 'credit_over', 'expired', 'refund', 'void_payment', 'age_check', 'age_refused', 'restricted_sale', 'restricted_refused', 'hand_weight', 'scan_mismatch'] as const;
export type Action = typeof ACTIONS[number];
type Mode = 'free' | 'record' | 'pin';
const LEVELS: Record<'off' | 'light' | 'full', Record<Action, Mode>> = {
  off: { remove_item: 'free', clear_bill: 'free', void_sale: 'free', discount: 'free', delete_hold: 'free', credit_over: 'free', expired: 'free', refund: 'free', void_payment: 'free', age_check: 'free', age_refused: 'free', restricted_sale: 'free', restricted_refused: 'free', hand_weight: 'free', scan_mismatch: 'free' },
  light: { remove_item: 'record', clear_bill: 'record', void_sale: 'pin', discount: 'pin', delete_hold: 'record', credit_over: 'free', expired: 'free', refund: 'record', void_payment: 'pin', age_check: 'free', age_refused: 'free', restricted_sale: 'free', restricted_refused: 'free', hand_weight: 'free', scan_mismatch: 'free' },
  full: { remove_item: 'pin', clear_bill: 'pin', void_sale: 'pin', discount: 'pin', delete_hold: 'pin', credit_over: 'pin', expired: 'pin', refund: 'pin', void_payment: 'pin', age_check: 'free', age_refused: 'free', restricted_sale: 'free', restricted_refused: 'free', hand_weight: 'free', scan_mismatch: 'free' },
};
const WHAT: Record<Action, string> = {
  remove_item: 'Remove an item', clear_bill: 'Clear the bill', void_sale: 'Cancel a sale', discount: 'Discount',
  delete_hold: 'Delete a held bill', credit_over: 'Credit over the limit', expired: 'Sell expired goods', refund: 'Refund', void_payment: 'Cancel a customer payment', age_check: 'Age-restricted sale', age_refused: 'Age check refused',
  restricted_sale: 'Restricted sale', restricted_refused: 'Restricted sale refused', hand_weight: 'Hand-written weight', scan_mismatch: 'Scan & go mismatch',
};

export const approval = z.object({ pin: z.string().max(8), reason: z.string().trim().max(300).default('') }).optional();

/** The mode of every action, and the discount limits, as the till needs them. */
export async function guardRules(c: Db) {
  const s = (await c.query('SELECT till_guard, till_guard_custom, till_discount_pct, till_discount_tk, till_guard_whole_bill, till_refund_tk FROM shop_settings')).rows[0];
  const modes = { ...(s.till_guard === 'custom' ? Object.fromEntries(ACTIONS.map((a) => [a, s.till_guard_custom[a] ?? 'free'])) as Record<Action, Mode> : LEVELS[s.till_guard as 'off']) };
  // Setup → Features → Unpaid bill control: a cleared or deleted bill is always kept in the report.
  const unpaid = await unpaidRules(c);
  if (unpaid?.record_always) for (const a of ['clear_bill', 'delete_hold'] as const) if (modes[a] === 'free') modes[a] = 'record';
  // Setup → Features → Restricted items: each confirmed check is recorded, or needs the manager PIN.
  if (await featureOn(c, 'restricted_items', (await currentTill(c))?.branch_id ?? null)) {
    const confirm = (await featureRules(c, 'restricted_items')).confirm === 'pin' ? 'pin' : 'record';
    Object.assign(modes, { age_check: confirm, restricted_sale: confirm, age_refused: 'record', restricted_refused: 'record' });
  } else Object.assign(modes, { age_check: 'free', restricted_sale: 'free', age_refused: 'free', restricted_refused: 'free' });
  // Setup → Features → Weighing scale: every hand-written weight is recorded, or needs the manager PIN.
  const tb = (await currentTill(c))?.branch_id ?? null;
  modes.hand_weight = (await featureOn(c, 'weighing_scale', tb)) ? ((await featureRules(c, 'weighing_scale')).hand_written === 'pin' ? 'pin' : 'record') : 'free';
  // Setup → Features → Scan as you shop: a check that found unscanned items is always recorded.
  modes.scan_mismatch = (await featureOn(c, 'scan_shop', tb)) ? 'record' : 'free';
  return { level: s.till_guard as string, modes, custom: s.till_guard_custom as Partial<Record<Action, Mode>>,
    discount_pct: Number(s.till_discount_pct), discount_tk: Number(s.till_discount_tk), whole_bill: s.till_guard_whole_bill as boolean,
    refund_tk: s.till_refund_tk === null ? null : Number(s.till_refund_tk), reason_required: Boolean(unpaid?.reason_required) };
}

/** A manual discount is big when it is over the % of the bill or over the amount, whichever comes first. */
export const bigDiscount = (r: { discount_pct: number; discount_tk: number }, discountCents: number, subtotalCents: number) =>
  discountCents > 0 && (discountCents > cents(r.discount_tk) || discountCents * 100 > subtotalCents * r.discount_pct);

/**
 * Checks and records one till action. Free: nothing. Record: kept in the report. PIN: without one the request comes back
 * 409 { approval: true } so the till asks the manager and sends it again; a wrong PIN is kept as denied.
 */
export async function tillGuard(c: Db, o: { action: Action; value: number; by: string; detail?: string;
  doc?: { type: string; id: number; no: string }; approval?: z.infer<typeof approval>; atMost?: Mode; reason?: string }) {
  const rules = await guardRules(c);
  let mode = rules.modes[o.action];
  if (rules.reason_required && (o.action === 'clear_bill' || o.action === 'delete_hold') && !o.reason?.trim() && !o.approval?.reason?.trim())
    fail(400, 'Write why this bill is cancelled', { reason: true });
  if (o.atMost === 'record' && mode === 'pin') mode = 'record'; // e.g. a small refund: kept in the report, no PIN
  if (mode === 'free') return;
  const t = await currentTill(c);
  const log = (db: Db, status: string) => db.query(`INSERT INTO approvals (action, doc_type, doc_id, doc_no, value, requested_by, approved_by, reason, status, till_id, branch_id, detail)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, [o.action, o.doc?.type ?? null, o.doc?.id ?? null, o.doc?.no ?? null, o.value, o.by,
    status === 'approved' ? 'Manager' : '', o.approval?.reason || o.reason || '', status, t?.id ?? null, t?.branch_id ?? null, (o.detail ?? '').slice(0, 200)]);
  if (mode === 'pin') {
    if (!o.approval?.pin) fail(409, `${WHAT[o.action]}${o.value ? ` (${fmtMoney(o.value)})` : ''} needs the manager's PIN`, { approval: true, action: o.action });
    try { await checkPin(c, o.approval!.pin); } catch (e) {
      // Kept outside the request's transaction, which is rolled back.
      if ((e as { status?: number }).status === 403) await log(pool, 'denied').catch(() => {});
      throw e;
    }
  }
  await log(c, mode === 'pin' ? 'approved' : 'recorded');
}

export function registerGuard(app: Express) {
  // Actions that happen on the till screen only (removing an item, clearing the bill): checked and recorded here.
  app.post('/api/till-guard', async (req, res) => {
    const b = z.object({ action: z.enum(['remove_item', 'clear_bill']), value: z.coerce.number().min(0).max(1e9), detail: z.string().trim().max(200).default(''),
      reason: z.string().trim().max(200).default(''), approval })
      .parse(req.body);
    await mustTill(pool);
    await tx((c) => tillGuard(c, { ...b, by: preparedBy(req) }));
    res.status(204).end();
  });

  app.get('/api/till-guard/rules', async (_req, res) => { res.json(await guardRules(pool)); });

  app.post('/api/till-guard/rules', async (req, res) => {
    const mode = z.enum(['free', 'record', 'pin']);
    const b = z.object({
      level: z.enum(['off', 'light', 'full', 'custom']),
      custom: z.object(Object.fromEntries(ACTIONS.map((a) => [a, mode.optional()]))).default({}),
      discount_pct: z.coerce.number().min(0).max(100), discount_tk: z.coerce.number().min(0).max(1e9), whole_bill: z.boolean(),
      refund_tk: z.coerce.number().min(0).max(1e9).nullable().default(null),
    }).parse(req.body);
    if (b.level !== 'off' && !(await pool.query('SELECT manager_pin IS NOT NULL AS has FROM shop_settings')).rows[0].has)
      fail(409, 'Set a manager PIN first (Setup → Foundation)');
    await pool.query(`UPDATE shop_settings SET till_guard = $1, till_guard_custom = $2, till_discount_pct = $3, till_discount_tk = $4, till_guard_whole_bill = $5, till_refund_tk = $6`,
      [b.level, b.custom, b.discount_pct, b.discount_tk, b.whole_bill, b.refund_tk]);
    res.json(await guardRules(pool));
  });

  // Report: every approval, record and wrong PIN of a period, with totals per action.
  app.get('/api/till-guard/report', async (req, res) => {
    const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    const rows = (await pool.query(`SELECT a.id, a.action, a.status, a.value, a.doc_no, a.detail, a.reason, a.requested_by, a.created_at,
        t.name AS till, b.name AS branch
      FROM approvals a LEFT JOIN tills t ON t.id = a.till_id LEFT JOIN branches b ON b.id = a.branch_id
      WHERE a.till_id IS NOT NULL AND branch_day(a.created_at, a.branch_id) BETWEEN $1 AND $2 ORDER BY a.id DESC LIMIT 500`, [q.from, q.to])).rows;
    const totals = (await pool.query(`SELECT action, status, count(*)::int AS n, sum(value) AS value FROM approvals
      WHERE till_id IS NOT NULL AND branch_day(created_at, branch_id) BETWEEN $1 AND $2 GROUP BY 1, 2 ORDER BY 1, 2`, [q.from, q.to])).rows;
    const cashiers = (await pool.query(`SELECT requested_by AS cashier, count(*)::int AS n, sum(value) AS value FROM approvals
      WHERE till_id IS NOT NULL AND action IN ('clear_bill', 'delete_hold', 'close_unpaid') AND branch_day(created_at, branch_id) BETWEEN $1 AND $2
      GROUP BY 1 ORDER BY 3 DESC`, [q.from, q.to])).rows;
    res.json({ rows, totals, cashiers });
  });
}
