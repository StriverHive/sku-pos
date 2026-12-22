// npm run db:restore -- sku-pos-2026-12-22_0910.dump
// Puts the database back to a backup. Stop SKU POS first. Today's data is saved as a "before-restore" backup, so this can be undone.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { backupDir, listBackups, makeBackup, pgTool } from './settings/backup.js';
import { pool } from './core/db.js';

const arg = process.argv[2];
if (!arg) {
  console.log(`Which backup? npm run db:restore -- <file>\nIn ${backupDir}:`);
  for (const b of listBackups().slice(0, 10)) console.log(`  ${b.name}  (${(b.size / 1e6).toFixed(1)} MB)`);
  process.exit(1);
}
const file = fs.existsSync(arg) ? path.resolve(arg) : path.join(backupDir, arg);
if (!fs.existsSync(file)) { console.error(`Not found: ${file}`); process.exit(1); }

console.log('Saving the current data first…');
console.log(`  saved as ${await makeBackup('before-restore')}`);
console.log(`Restoring ${path.basename(file)}…`);
try {
  await promisify(execFile)(pgTool('pg_restore'), ['--clean', '--if-exists', '--no-owner', '--single-transaction', `--dbname=${process.env.DATABASE_URL}`, file],
    { timeout: 30 * 60_000 });
  console.log('Done. Start SKU POS again.');
} catch (e) {
  console.error(`Restore failed, nothing was changed: ${(e as { stderr?: string }).stderr?.trim() || (e as Error).message}`);
  process.exitCode = 1;
}
await pool.end();
