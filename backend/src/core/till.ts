// Which counter (till) a request comes from. Each computer remembers "This computer is Counter 2" and sends
// x-till-id; no header means the first open counter. Kept per request so deep code (stock, books) can ask.
import type { NextFunction, Request, Response } from 'express';
import type { Db } from '../inventory/stock.js';
import { fail } from './util.js';
import { pool, request } from './db.js';

const store = request;
// Time zone per counter (its branch's, if set). Forgotten whenever branches or counters change.
let zones: Map<number, string | null> | null = null;
const zoneOfTill = async (id: number | null) => {
  if (!zones) {
    const rows = (await pool.query('SELECT t.id, b.tz FROM tills t JOIN branches b ON b.id = t.branch_id WHERE t.is_active ORDER BY t.id')).rows;
    zones = new Map(rows.map((r) => [r.id, r.tz]));
    zones.set(0, rows[0]?.tz ?? null); // no header: the first open counter, as currentTill does
  }
  return zones.get(id ?? 0) ?? null;
};

export function tillMiddleware(req: Request, res: Response, next: NextFunction) {
  const n = Number(req.get('x-till-id'));
  const id = Number.isInteger(n) && n > 0 ? n : null;
  if (req.method !== 'GET' && /^\/api\/(branches|tills|foundation|backups)/.test(req.path)) res.on('finish', () => { zones = null; });
  zoneOfTill(id).catch(() => null).then((tz) => store.run({ id, tz }, next));
}

export type Till = { id: number; code: string; name: string; branch_id: number; branch_code: string; warehouse_id: number; cash_account_id: number; cash_code: string };

// null only when the shop has no open counter at all.
export async function currentTill(c: Db): Promise<Till | null> {
  const id = store.getStore()?.id ?? null;
  const t = (await c.query(`SELECT t.id, t.code, t.name, t.branch_id, b.code AS branch_code, t.warehouse_id, t.cash_account_id, a.code AS cash_code
    FROM tills t JOIN branches b ON b.id = t.branch_id JOIN ledger_accounts a ON a.id = t.cash_account_id WHERE t.is_active AND ($1::int IS NULL OR t.id = $1) ORDER BY t.id LIMIT 1`, [id])).rows[0];
  if (!t && id) fail(409, 'This computer is set to a counter that is closed. Choose the counter again (top bar)');
  return t ?? null;
}

export const mustTill = async (c: Db) => (await currentTill(c)) ?? fail(409, 'Open a counter first (Setup → Branches & counters)');

// Bill number series by the bill_numbers choice: INV-M1 (per counter), INV-M (per branch) or INV (one for the company).
export async function series(c: Db, prefix: string, t: Till) {
  const { bill_numbers: by } = (await c.query('SELECT bill_numbers FROM shop_settings')).rows[0];
  return by === 'till' ? `${prefix}-${t.branch_code}${t.code}` : by === 'branch' ? `${prefix}-${t.branch_code}` : prefix;
}
