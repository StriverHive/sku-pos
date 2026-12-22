import pg from 'pg';

pg.types.setTypeParser(20, Number); // BIGINT ids stay far below 2^53
pg.types.setTypeParser(1700, Number); // NUMERIC prices; money math is done in whole cents
pg.types.setTypeParser(1082, (s) => s); // DATE stays "2027-03-31": as a JS Date it would shift a day in UTC+6

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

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
