import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { installAccounting } from './accounting/postings.js';
import { runMigrations } from './core/migrations.js';

const sql = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

// Creates the database if needed, then the tables if they are missing.
export async function migrate(url: string, opts: { fresh?: boolean; seed?: boolean } = {}) {
  const target = new URL(url);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`Unsupported database name: ${name}`);

  const admin = new URL(url);
  admin.pathname = '/postgres';
  const a = new pg.Client({ connectionString: admin.toString() });
  await a.connect();
  if (!(await a.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount) {
    await a.query(`CREATE DATABASE "${name}"`);
  }
  await a.end();

  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (opts.fresh) await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const exists = (await c.query("SELECT to_regclass('public.categories') AS t")).rows[0].t;
    if (!exists) {
      // Each engine's base tables; the order matters because later tables point at earlier ones.
      for (const engine of ['catalog', 'settings', 'purchasing', 'sales', 'inventory']) await c.query(sql(`../../database/schema/${engine}.sql`));
      console.log(`Created tables in ${name}`);
    } else if (opts.seed) {
      throw new Error(`Tables already exist in ${name}. Run "npm run db:reset" to wipe and reseed`);
    } else {
      console.log(`Tables already exist in ${name}; nothing changed`);
    }
    await installAccounting(c); // adds the books to a new or an existing shop
    await runMigrations(c);     // numbered changes in database/migrations, each once
  } finally {
    await c.end();
  }
  if (opts.seed) await (await import('./seed.js')).seed();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL in backend/.env');
  await migrate(url, { seed: process.argv.includes('--seed'), fresh: process.argv.includes('--fresh') });
  (await import('./core/db.js')).pool.end();
}
