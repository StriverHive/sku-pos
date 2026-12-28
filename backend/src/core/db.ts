import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';

pg.types.setTypeParser(20, Number); // BIGINT ids stay far below 2^53
pg.types.setTypeParser(1700, Number); // NUMERIC prices; money math is done in whole cents
pg.types.setTypeParser(1082, (s) => s); // DATE stays "2027-03-31": as a JS Date it would shift a day in UTC+6

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// The clock for "today", "now" and the year: the branch of the counter the request comes from (branches.tz),
// else the shop's (Setup → Shop details). Every connection is switched to it before use, so SQL current_date and
// localtime agree with the code. Work outside a request (timers, backups) runs on the shop's clock.
export const shop = { tz: 'Asia/Dhaka' };
export const request = new AsyncLocalStorage<{ id: number | null; tz?: string | null }>();
export const zone = () => request.getStore()?.tz || shop.tz;
export const validTz = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const zoneOf = new WeakMap<pg.PoolClient, string>();
// Every client the pool hands out (pool.connect and pool.query alike) is switched to the shop's zone first, waiting for it.
const plainConnect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
const zoned = async () => {
  const c = await plainConnect();
  const tz = zone();
  if (zoneOf.get(c) === tz) return c;
  try { await c.query("SELECT set_config('TimeZone', $1, false)", [tz]); } catch (e) { c.release(e as Error); throw e; }
  zoneOf.set(c, tz);
  return c;
};
(pool as unknown as { connect: unknown }).connect = (cb?: (e: Error | undefined, c?: pg.PoolClient, done?: (e?: Error) => void) => void) => {
  if (!cb) return zoned();
  zoned().then((c) => cb(undefined, c, (e?: Error) => c.release(e)), (e: Error) => cb(e));
};
/** "2026-12-22" on this request's clock (the counter's branch, else the shop). */
export const shopToday = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: zone() });

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
