import pg from 'pg';

pg.types.setTypeParser(20, Number); // BIGINT ids stay far below 2^53
pg.types.setTypeParser(1700, Number); // NUMERIC prices; money math is done in whole cents
pg.types.setTypeParser(1082, (s) => s); // DATE stays "2027-03-31": as a JS Date it would shift a day in UTC+6

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// The shop's time zone (Setup → Shop details) is the one clock for "today", "now" and the year.
// Every connection is switched to it before its first query, so SQL current_date / localtime agree with the code.
export const shop = { tz: 'Asia/Dhaka' };
export const validTz = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const zoneOf = new WeakMap<pg.PoolClient, string>();
// Every client the pool hands out (pool.connect and pool.query alike) is switched to the shop's zone first, waiting for it.
const plainConnect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
const zoned = async () => {
  const c = await plainConnect();
  if (zoneOf.get(c) === shop.tz) return c;
  try { await c.query("SELECT set_config('TimeZone', $1, false)", [shop.tz]); } catch (e) { c.release(e as Error); throw e; }
  zoneOf.set(c, shop.tz);
  return c;
};
(pool as unknown as { connect: unknown }).connect = (cb?: (e: Error | undefined, c?: pg.PoolClient, done?: (e?: Error) => void) => void) => {
  if (!cb) return zoned();
  zoned().then((c) => cb(undefined, c, (e?: Error) => c.release(e)), (e: Error) => cb(e));
};
/** "2026-12-22" in the shop's time zone. */
export const shopToday = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: shop.tz });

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
