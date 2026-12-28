// Foundation engine: branches, warehouses, counters (tills), the foundation choices, the manager PIN and the
// first-run questions. Tables: database/migrations/002_branches_warehouses_tills.sql. Plan: docs/foundation-plan.md.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx, validTz } from '../core/db.js';
import { makeBackup } from './backup.js';
import { revalueBranchStock } from '../accounting/branches.js';
import { code, fail, id } from '../core/util.js';
import { preparedBy, type Db } from '../inventory/stock.js';

// Each choice, its options, whether it is locked, and which options work today (the rest arrive in later phases).
export const CHOICES = {
  costing_method: { options: ['average', 'fifo', 'item'], locked: true, ready: ['average'] },
  cost_scope: { options: ['company', 'warehouse'], locked: true, ready: ['company'] },
  stock_owner: { options: ['company', 'branch'], locked: true, ready: ['company', 'branch'] },
  bill_numbers: { options: ['till', 'branch', 'company'], locked: true, ready: ['till', 'branch', 'company'] },
  buying: { options: ['branch', 'central', 'both'], locked: false, ready: ['branch', 'central', 'both'] },
  returns_at: { options: ['till', 'branch', 'any'], locked: false, ready: ['till', 'branch', 'any'] },
  credit_scope: { options: ['company', 'branch'], locked: false, ready: ['company'] },
  points_scope: { options: ['company', 'branch'], locked: false, ready: ['company'] },
  price_scope: { options: ['company', 'branch'], locked: false, ready: ['company'] },
} as const;
type Key = keyof typeof CHOICES;
const KEYS = Object.keys(CHOICES) as Key[];

// ---------- manager PIN ----------
const hash = (pin: string, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(pin, salt, 32).toString('hex')}`;
let fails = 0, lockedUntil = 0; // ponytail: one counter for the whole shop; per device once login exists
// Big accounting steps (reopening a month, closing a year, starting balances) need the manager PIN once one is set.
export async function pinIfSet(c: Db, pin: string | undefined) {
  if ((await c.query('SELECT manager_pin IS NOT NULL AS has FROM shop_settings')).rows[0]?.has) await checkPin(c, pin);
}

export async function checkPin(c: Db, pin: string | undefined) {
  if (Date.now() < lockedUntil) fail(429, 'Too many wrong PINs. Try again in 5 minutes');
  const saved = (await c.query('SELECT manager_pin FROM shop_settings')).rows[0]?.manager_pin as string | null;
  if (!saved) fail(409, 'Set a manager PIN first (Setup → Foundation)');
  const [salt, want] = saved!.split(':');
  const ok = !!pin && timingSafeEqual(Buffer.from(hash(pin, salt).split(':')[1], 'hex'), Buffer.from(want, 'hex'));
  if (!ok) { if (++fails >= 5) { lockedUntil = Date.now() + 5 * 60_000; fails = 0; } fail(403, 'Wrong manager PIN'); }
  fails = 0;
}
const pin = z.string().regex(/^\d{4,8}$/, 'The PIN is 4 to 8 digits');

// Approval above a limit set in Setup (empty: never, 0: always). Without one, the request comes back with
// approval: true so the screen can ask for the manager's name and PIN and send it again.
export const approvalBody = z.object({ pin: z.string(), approved_by: z.string().trim().max(100), reason: z.string().trim().max(300).default('') }).optional();
export async function needApproval(c: Db, o: { kind: 'adjust' | 'transfer'; value: number; doc: { type: string; id: number; no: string };
  approval?: z.infer<typeof approvalBody>; by: string; what: string }) {
  const limit = (await c.query(`SELECT approve_${o.kind}_over AS l FROM shop_settings`)).rows[0].l as number | null;
  if (limit === null || (Number(limit) > 0 && o.value <= Number(limit))) return;
  if (!o.approval?.pin) fail(409, `${o.what} worth ${o.value.toFixed(2)} needs a manager's approval${Number(limit) ? ` (limit ${Number(limit).toFixed(2)})` : ''}`,
    { approval: true, value: o.value, limit: Number(limit) });
  await checkPin(c, o.approval!.pin);
  if (!o.approval!.approved_by) fail(400, 'Who approved this?');
  await c.query(`INSERT INTO approvals (action, doc_type, doc_id, doc_no, value, requested_by, approved_by, reason) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [o.kind, o.doc.type, o.doc.id, o.doc.no, o.value, o.by, o.approval!.approved_by, o.approval!.reason]);
}

// Who and why, read by the settings history trigger for this transaction.
async function stamp(c: Db, o: { by: string; reason?: string; approvedBy?: string; from?: string }) {
  await c.query(`SELECT set_config('sku.by', $1, true), set_config('sku.reason', $2, true),
    set_config('sku.approved_by', $3, true), set_config('sku.effective_from', $4, true)`, [o.by, o.reason ?? '', o.approvedBy ?? '', o.from ?? '']);
}

async function structure() {
  const [b, w, t] = await Promise.all([
    pool.query('SELECT * FROM branches ORDER BY id'),
    pool.query('SELECT * FROM warehouses WHERE NOT is_system ORDER BY branch_id NULLS LAST, id'),
    pool.query(`SELECT t.*, a.name AS cash_account FROM tills t LEFT JOIN ledger_accounts a ON a.id = t.cash_account_id ORDER BY t.branch_id, t.id`)]);
  return { branches: b.rows, warehouses: w.rows, tills: t.rows };
}

const name = z.string().trim().min(1, 'Enter a name').max(100);
const unique = (e: unknown, what: string) => {
  if ((e as { code?: string }).code === '23505') fail(409, `That ${what} is already used`);
  throw e;
};

export function registerFoundation(app: Express) {
  app.get('/api/structure', async (_req, res) => { res.json(await structure()); });

  app.post('/api/branches', async (req, res) => {
    const b = z.object({ id: id.optional(), code: code.pipe(z.string().max(4, 'Code: at most 4 letters')), name,
      address: z.string().trim().max(200).default(''), phone: z.string().trim().max(30).default(''), is_active: z.boolean().default(true),
      // Phase 5: own receipt header/footer, VAT registration and rate, time zone. Empty = the shop's.
      receipt_name: z.string().trim().max(100).default(''), receipt_footer: z.string().trim().max(200).default(''), vat_reg: z.string().trim().max(40).default(''),
      vat_percent: z.coerce.number().min(0).max(100).nullable().default(null),
      tz: z.string().trim().max(40).nullable().default(null).refine((t) => !t || validTz(t), 'Not a time zone (e.g. Asia/Dhaka, Europe/London)'),
    }).parse(req.body);
    await tx(async (c) => {
      let bid = b.id;
      if (b.id) {
        if (!b.is_active && (await c.query('SELECT 1 FROM tills WHERE branch_id = $1 AND is_active', [b.id])).rowCount) fail(409, 'Close its counters first');
        await c.query('UPDATE branches SET code = $2, name = $3, address = $4, phone = $5, is_active = $6 WHERE id = $1',
          [b.id, b.code, b.name, b.address, b.phone, b.is_active]).catch((e) => unique(e, 'code or name'));
      } else {
        // A new branch starts with its own shop floor and one counter, so it can sell straight away.
        const br = (await c.query('INSERT INTO branches (code, name, address, phone) VALUES ($1, $2, $3, $4) RETURNING id',
          [b.code, b.name, b.address, b.phone]).catch((e) => unique(e, 'code or name'))).rows[0];
        const wh = (await c.query('INSERT INTO warehouses (branch_id, code, name) VALUES ($1, $2, $3) RETURNING id',
          [br.id, `${b.code}1`, `${b.name} store`]).catch((e) => unique(e, 'store code'))).rows[0];
        await c.query(`INSERT INTO tills (branch_id, warehouse_id, code, name) VALUES ($1, $2, '1', 'Counter 1')`, [br.id, wh.id]);
        bid = br.id;
      }
      await c.query('UPDATE branches SET receipt_name = $2, receipt_footer = $3, vat_reg = $4, vat_percent = $5, tz = $6 WHERE id = $1',
        [bid, b.receipt_name, b.receipt_footer, b.vat_reg, b.vat_percent, b.tz || null]);
    });
    res.json(await structure());
  });

  app.post('/api/warehouses', async (req, res) => {
    const b = z.object({ id: id.optional(), branch_id: id.nullable(), code: code.pipe(z.string().max(6, 'Code: at most 6 letters')), name,
      is_active: z.boolean().default(true) }).parse(req.body);
    await tx(async (c) => {
      if (b.id) {
        if (!b.is_active && (await c.query('SELECT 1 FROM tills WHERE warehouse_id = $1 AND is_active', [b.id])).rowCount) fail(409, 'A counter sells from it. Move the counter first');
        const was = (await c.query('SELECT branch_id FROM warehouses WHERE id = $1', [b.id])).rows[0] ?? fail(404, 'No such warehouse');
        if (was.branch_id !== b.branch_id && (await c.query('SELECT 1 FROM tills WHERE warehouse_id = $1', [b.id])).rowCount) fail(409, 'A counter sells from it, so it stays in its branch');
        await c.query('UPDATE warehouses SET branch_id = $2, code = $3, name = $4, is_active = $5 WHERE id = $1',
          [b.id, b.branch_id, b.code, b.name, b.is_active]).catch((e) => unique(e, 'code or name'));
      } else {
        await c.query('INSERT INTO warehouses (branch_id, code, name) VALUES ($1, $2, $3)', [b.branch_id, b.code, b.name]).catch((e) => unique(e, 'code or name'));
      }
    });
    res.json(await structure());
  });

  app.post('/api/tills', async (req, res) => {
    const b = z.object({ id: id.optional(), branch_id: id, warehouse_id: id, code: code.pipe(z.string().max(4, 'Code: at most 4 letters')), name,
      is_active: z.boolean().default(true) }).parse(req.body);
    await tx(async (c) => {
      const q = b.id
        ? c.query('UPDATE tills SET branch_id = $2, warehouse_id = $3, code = $4, name = $5, is_active = $6 WHERE id = $1', [b.id, b.branch_id, b.warehouse_id, b.code, b.name, b.is_active])
        : c.query('INSERT INTO tills (branch_id, warehouse_id, code, name) VALUES ($1, $2, $3, $4)', [b.branch_id, b.warehouse_id, b.code, b.name]);
      await q.catch((e) => { if (/own branch/.test((e as Error).message)) fail(400, 'A counter sells from a warehouse of its own branch'); unique(e, 'counter code or name'); });
    });
    res.json(await structure());
  });

  app.get('/api/foundation', async (_req, res) => {
    const s = (await pool.query(`SELECT ${KEYS.join(', ')}, setup_done, manager_pin IS NOT NULL AS has_pin, approve_adjust_over, approve_transfer_over FROM shop_settings`)).rows[0];
    const history = (await pool.query(`SELECT setting, old_value, new_value, reason, changed_by, approved_by, effective_from::text, created_at
      FROM settings_history WHERE setting = ANY($1) ORDER BY id DESC LIMIT 50`, [[...KEYS, 'manager_pin', 'approve_adjust_over', 'approve_transfer_over']])).rows;
    res.json({ ...s, choices: CHOICES, history });
  });

  // Change foundation choices. Locked ones need the manager PIN, who approved and why.
  app.post('/api/foundation', async (req, res) => {
    const b = z.object({
      changes: z.object(Object.fromEntries(KEYS.map((k) => [k, z.enum(CHOICES[k].options as unknown as [string, ...string[]]).optional()]))),
      pin: z.string().optional(), approved_by: z.string().trim().max(100).default(''), reason: z.string().trim().max(300).default(''),
    }).parse(req.body);
    if (b.changes.stock_owner === 'branch') await makeBackup('before-foundation').catch((e) => console.warn(`Backup skipped: ${(e as Error).message}`));
    await tx(async (c) => {
      const now = (await c.query(`SELECT ${KEYS.join(', ')} FROM shop_settings FOR UPDATE`)).rows[0];
      const diff = KEYS.filter((k) => b.changes[k] !== undefined && b.changes[k] !== now[k]);
      if (!diff.length) return;
      for (const k of diff) {
        if (!(CHOICES[k].ready as readonly string[]).includes(b.changes[k]!)) fail(400, `"${b.changes[k]}" for ${k.replace('_', ' ')} is not available yet; it comes in a later update`);
      }
      if (diff.some((k) => CHOICES[k].locked)) {
        await checkPin(c, b.pin);
        if (!b.approved_by) fail(400, 'Who approved this change?');
        if (b.reason.length < 5) fail(400, 'Say why this is changing');
      }
      await stamp(c, { by: preparedBy(req), reason: b.reason, approvedBy: b.approved_by, from: (await c.query('SELECT current_date::text AS d')).rows[0].d });
      await c.query(`UPDATE shop_settings SET ${diff.map((k, i) => `${k} = $${i + 1}`).join(', ')}`, diff.map((k) => b.changes[k]));
      // Branches now own their stock: their books take the stock they hold today (owed to the rest of the company).
      if (diff.includes('stock_owner') && b.changes.stock_owner === 'branch') await revalueBranchStock(c, preparedBy(req));
    });
    res.status(204).end();
  });

  // Approval limits (empty: never ask, 0: always, an amount: above it). Changing them always needs the manager PIN,
  // so nobody can switch approvals off on their own.
  app.post('/api/foundation/limits', async (req, res) => {
    const limit = z.union([z.null(), z.coerce.number().min(0).multipleOf(0.01)]);
    const b = z.object({ approve_adjust_over: limit, approve_transfer_over: limit, pin: z.string().optional(),
      approved_by: z.string().trim().max(100).default(''), reason: z.string().trim().max(300).default('') }).parse(req.body);
    await tx(async (c) => {
      await checkPin(c, b.pin);
      await stamp(c, { by: preparedBy(req), reason: b.reason || 'Approval limits changed', approvedBy: b.approved_by });
      await c.query('UPDATE shop_settings SET approve_adjust_over = $1, approve_transfer_over = $2', [b.approve_adjust_over, b.approve_transfer_over]);
    });
    res.status(204).end();
  });

  // Set the PIN the first time (no old PIN), or change it (old PIN needed).
  app.post('/api/foundation/pin', async (req, res) => {
    const b = z.object({ old_pin: z.string().optional(), new_pin: pin }).parse(req.body);
    await tx(async (c) => {
      const has = (await c.query('SELECT manager_pin IS NOT NULL AS h FROM shop_settings FOR UPDATE')).rows[0].h;
      if (has) await checkPin(c, b.old_pin);
      await stamp(c, { by: preparedBy(req), reason: has ? 'PIN changed' : 'PIN set' });
      await c.query('UPDATE shop_settings SET manager_pin = $1', [hash(b.new_pin)]);
    });
    res.status(204).end();
  });

  // First-run questions: choices, extra counters in the main branch, a godown, and the manager PIN.
  app.post('/api/foundation/setup', async (req, res) => {
    const b = z.object({
      counters: z.coerce.number().int().min(1).max(20).default(1),
      godown: z.enum(['none', 'branch', 'central']).default('none'),
      buying: z.enum(['branch', 'central', 'both']).default('branch'),
      returns_at: z.enum(['till', 'branch', 'any']).default('any'),
      pin,
    }).parse(req.body);
    await tx(async (c) => {
      if ((await c.query('SELECT setup_done FROM shop_settings FOR UPDATE')).rows[0].setup_done) fail(409, 'The setup questions were already answered. Change things in Setup → Foundation');
      await stamp(c, { by: preparedBy(req), reason: 'First-run setup' });
      const main = (await c.query(`SELECT b.id AS branch_id, w.id AS warehouse_id FROM branches b JOIN warehouses w ON w.branch_id = b.id
        WHERE b.is_active ORDER BY b.id, w.id LIMIT 1`)).rows[0];
      for (let n = 2; n <= b.counters; n++) {
        // Not ON CONFLICT: the insert trigger would already have made a cash account for the skipped row.
        await c.query(`INSERT INTO tills (branch_id, warehouse_id, code, name) SELECT $1::int, $2::int, $3::text, $4::text
          WHERE NOT EXISTS (SELECT 1 FROM tills WHERE branch_id = $1 AND (code = $3 OR name = $4))`,
          [main.branch_id, main.warehouse_id, String(n), `Counter ${n}`]);
      }
      if (b.godown !== 'none') {
        await c.query(`INSERT INTO warehouses (branch_id, code, name) VALUES ($1, 'GODOWN', $2) ON CONFLICT DO NOTHING`,
          [b.godown === 'branch' ? main.branch_id : null, b.godown === 'branch' ? 'Godown' : 'Central warehouse']);
      }
      await c.query('UPDATE shop_settings SET buying = $1, returns_at = $2, manager_pin = $3, setup_done = TRUE', [b.buying, b.returns_at, hash(b.pin)]);
    });
    res.status(204).end();
  });
}
