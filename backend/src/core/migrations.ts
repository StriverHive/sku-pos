// Numbered migrations: database/migrations/001_name.sql, 002_name.sql, … each runs exactly once, in order,
// inside its own transaction (all of it or none of it). schema_migrations remembers which ones ran.
// The engine files in database/schema stay the base; every change from now on is a new numbered file.
import fs from 'node:fs';
import type pg from 'pg';

const dir = new URL('../../../database/migrations/', import.meta.url);

export const migrationFiles = () =>
  fs.readdirSync(dir).filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort();

export async function pendingMigrations(c: pg.ClientBase) {
  await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       VARCHAR(100) NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const done = new Set((await c.query('SELECT version FROM schema_migrations')).rows.map((r) => Number(r.version)));
  return migrationFiles().filter((f) => !done.has(Number(f.slice(0, 3))));
}

// beforeFirst runs once when there is something to apply (the server uses it to take a backup first).
export async function runMigrations(c: pg.ClientBase, beforeFirst?: () => Promise<unknown>) {
  await c.query("SELECT pg_advisory_lock(hashtext('sku-pos:migrations'))"); // two starts at once: the second waits
  try {
    const todo = await pendingMigrations(c);
    if (todo.length && beforeFirst) await beforeFirst();
    for (const f of todo) {
      await c.query('BEGIN');
      try {
        await c.query(fs.readFileSync(new URL(f, dir), 'utf8'));
        await c.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [Number(f.slice(0, 3)), f.slice(4, -4)]);
        await c.query('COMMIT');
        console.log(`Migration ${f} applied`);
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`Migration ${f} failed, nothing from it was saved: ${(e as Error).message}`);
      }
    }
    return todo;
  } finally {
    await c.query("SELECT pg_advisory_unlock(hashtext('sku-pos:migrations'))");
  }
}
