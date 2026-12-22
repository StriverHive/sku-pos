// Backups: a full copy of the database (pg_dump), made every day by itself and on demand from Setup → Backups.
// Restore is a command on the shop PC (npm run db:restore -- <file>), never a button: it replaces everything.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Express, Request } from 'express';
import { shop } from '../core/db.js';
import { fail } from '../core/util.js';

const run = promisify(execFile);
export const backupDir = path.resolve(process.env.BACKUP_DIR ?? fileURLToPath(new URL('../../backups', import.meta.url)));
const KEEP = Number(process.env.BACKUP_KEEP ?? 30); // newest files kept; older ones are deleted
const NAME = /^sku-pos-\d{4}-\d{2}-\d{2}_\d{4}(-\w+)?\.dump$/;

// pg_dump / pg_restore: PG_BIN, then PATH, then the newest PostgreSQL install on Windows.
export function pgTool(tool: 'pg_dump' | 'pg_restore') {
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  if (process.env.PG_BIN) return path.join(process.env.PG_BIN, exe);
  const root = 'C:\\Program Files\\PostgreSQL';
  if (process.platform === 'win32' && fs.existsSync(root)) {
    const v = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'bin', exe))).sort((a, b) => Number(b) - Number(a))[0];
    if (v) return path.join(root, v, 'bin', exe);
  }
  return exe;
}

const stamp = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: shop.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}${p.minute}` };
};

export function listBackups() {
  if (!fs.existsSync(backupDir)) return [];
  return fs.readdirSync(backupDir).filter((f) => NAME.test(f)).map((name) => {
    const st = fs.statSync(path.join(backupDir, name));
    return { name, size: st.size, created_at: st.mtime.toISOString() };
  }).sort((a, b) => b.name.localeCompare(a.name));
}

let running: Promise<string> | null = null;
export function makeBackup(tag = '') {
  running ??= (async () => {
    fs.mkdirSync(backupDir, { recursive: true });
    const { day, time } = stamp();
    const file = path.join(backupDir, `sku-pos-${day}_${time}${tag ? `-${tag}` : ''}.dump`);
    try {
      await run(pgTool('pg_dump'), ['--format=custom', '--no-owner', `--file=${file}`, `--dbname=${process.env.DATABASE_URL}`], { timeout: 10 * 60_000 });
    } catch (e) {
      fs.rmSync(file, { force: true });
      throw new Error(`Backup failed: ${(e as { stderr?: string }).stderr?.trim() || (e as Error).message}`);
    }
    for (const old of listBackups().slice(KEEP)) fs.rmSync(path.join(backupDir, old.name), { force: true });
    return path.basename(file);
  })().finally(() => { running = null; });
  return running;
}

/** Makes today's backup if there isn't one yet; checked at start and every hour after. */
export function scheduleBackups() {
  const check = () => {
    if (listBackups().some((b) => b.name.startsWith(`sku-pos-${stamp().day}`))) return;
    makeBackup().then((f) => console.log(`Backup saved: ${f}`)).catch((e) => console.error((e as Error).message));
  };
  setTimeout(check, 30_000);
  setInterval(check, 60 * 60_000).unref();
}

// A backup holds every number in the shop, so it is only handed out to the shop PC itself, not to other devices on the Wi-Fi.
const fromThisPc = (req: Request) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

export function registerBackups(app: Express) {
  app.get('/api/backups', (_req, res) => {
    res.json({ folder: backupDir, keep: KEEP, files: listBackups() });
  });
  app.post('/api/backups', async (_req, res) => {
    res.status(201).json({ name: await makeBackup().catch((e) => fail(500, (e as Error).message)) });
  });
  app.get('/api/backups/:name', (req, res) => {
    if (!fromThisPc(req)) fail(403, 'Backups can only be downloaded on the shop PC that runs SKU POS');
    const name = String(req.params.name);
    if (!NAME.test(name) || !fs.existsSync(path.join(backupDir, name))) fail(404, 'No such backup');
    res.download(path.join(backupDir, name));
  });
}
