import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { app } from './app.js';
import { installAccounting } from './accounting/postings.js';
import { pool } from './core/db.js';
import { makeBackup, scheduleBackups, restoring } from './settings/backup.js';
import { scheduleAutomations } from './core/automations.js';
import { runMigrations } from './core/migrations.js';

// An older database gets the accounting tables (and its history posted) on first start.
// Then any numbered migration not yet applied runs, after a backup (a failed migration saves nothing either way).
{
  const c = await pool.connect();
  try {
    await installAccounting(c);
    await runMigrations(c, () => makeBackup('before-migration').catch((e) => console.warn(`Backup before migration skipped: ${(e as Error).message}`)));
  } finally { c.release(); }
}

// After the client is built, the API also serves the app itself, so one port is enough.
const web = fileURLToPath(new URL('../../frontend/dist', import.meta.url));
if (fs.existsSync(web)) app.use(express.static(web));

const port = Number(process.env.PORT ?? 4000);
if (process.env.AUTO_BACKUP !== 'off') scheduleBackups(); // a backup a day, kept 30 days (BACKUP_DIR, BACKUP_KEEP)
if (process.env.AUTOMATIONS !== 'off') scheduleAutomations(() => restoring); // Setup → Automations, checked every minute
app.listen(port, '0.0.0.0', () => console.log(`SKU POS ready on http://localhost:${port}`));
