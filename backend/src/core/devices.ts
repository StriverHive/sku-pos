// Approved devices (Setup → Features → Approved devices): only browsers the shop approved can open the staff system.
// Each browser holds a secret cookie; the table keeps its hash (database/migrations/018_scan_shop.sql). A new device
// shows a 6-digit code; someone on an approved device types it in Setup → Devices. Shop scanners (kind 'scanner')
// and customers' phones open only the shopper page (/api/shop/*). Lost every device: npm run devices:reset.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { pool, tx } from './db.js';
import { fail, id } from './util.js';
import { featureOn } from '../settings/features.js';
import { preparedBy, type Db } from '../inventory/stock.js';

const COOKIE = 'skupos_device';
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const tokenOf = (req: Request) => /(?:^|;\s*)skupos_device=([A-Za-z0-9_-]{20,64})/.exec(req.headers.cookie ?? '')?.[1] ?? null;
const give = (res: Response, token: string) =>
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 10 * 365 * 24 * 3600 * 1000 });

export type Device = { id: number; name: string; kind: 'staff' | 'scanner'; branch_id: number | null; approved_at: string | null; code: string | null; asked_at: string };
export async function deviceOf(c: Db, req: Request): Promise<Device | null> {
  const t = tokenOf(req);
  if (!t) return null;
  return (await c.query('SELECT * FROM devices WHERE token_hash = $1 AND revoked_at IS NULL', [hash(t)])).rows[0] ?? null;
}

const newCode = async (c: Db) => {
  for (;;) {
    const code = String(randomInt(0, 1e6)).padStart(6, '0');
    if (!(await c.query('SELECT 1 FROM devices WHERE code = $1 AND approved_at IS NULL AND revoked_at IS NULL', [code])).rowCount) return code;
  }
};
const agentOf = (req: Request) => String(req.get('user-agent') ?? '').slice(0, 200);

/** This request's device becomes an approved staff device (used when Approved devices is turned on). */
export async function approveHere(c: Db, req: Request, res: Response) {
  const d = await deviceOf(c, req);
  if (d?.approved_at && d.kind === 'staff') return;
  if (d) { await c.query("UPDATE devices SET approved_at = now(), approved_by = $2, code = NULL, kind = 'staff', name = COALESCE(NULLIF(name, ''), 'Main computer') WHERE id = $1", [d.id, preparedBy(req)]); return; }
  const token = randomBytes(24).toString('base64url');
  await c.query("INSERT INTO devices (token_hash, name, approved_at, approved_by, agent) VALUES ($1, 'Main computer', now(), $2, $3)", [hash(token), preparedBy(req), agentOf(req)]);
  give(res, token);
}

// Open without approval: the shopper page's own API and the "who am I" call.
const OPEN = /^\/api\/(shop\/|devices\/hello$)/;
export async function deviceGate(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith('/api/') || OPEN.test(req.path)) return next();
  // ponytail: two small queries per request; cache the switch if the server gets busy.
  if (!(await featureOn(pool, 'device_lock'))) return next();
  const d = await deviceOf(pool, req);
  if (d?.approved_at && d.kind === 'staff') {
    pool.query("UPDATE devices SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '5 minutes'", [d.id]).catch(() => {});
    return next();
  }
  res.status(401).json({ device: true, error: d?.approved_at ? 'This device is a shop scanner: it opens only the shopping page' : 'This device is not approved yet. Approve it in Setup → Devices' });
}

export function registerDevices(app: Express) {
  // Who this device is. A new device under the lock gets its cookie and a code to be approved with (new code each hour).
  app.get('/api/devices/hello', async (req, res) => {
    const lock = await featureOn(pool, 'device_lock');
    let d = await deviceOf(pool, req);
    if (lock && !d) {
      const token = randomBytes(24).toString('base64url');
      d = (await pool.query('INSERT INTO devices (token_hash, code, agent) VALUES ($1, $2, $3) RETURNING *', [hash(token), await newCode(pool), agentOf(req)])).rows[0];
      give(res, token);
    } else if (lock && d && !d.approved_at && Date.now() - new Date(d.asked_at).getTime() > 3600_000) {
      d = (await pool.query('UPDATE devices SET code = $2, asked_at = now() WHERE id = $1 RETURNING *', [d.id, await newCode(pool)])).rows[0];
    }
    res.json({ lock, approved: !lock || Boolean(d?.approved_at), kind: d?.approved_at ? d.kind : null, name: d?.name ?? '', branch_id: d?.branch_id ?? null,
      code: lock && d && !d.approved_at ? d.code : null });
  });

  app.get('/api/devices', async (req, res) => {
    const me = await deviceOf(pool, req);
    res.json((await pool.query(`SELECT d.id, d.name, d.kind, d.branch_id, b.name AS branch, d.agent, d.approved_at, d.approved_by, d.last_seen_at, d.revoked_at, d.revoked_by,
      d.id = $1 AS me FROM devices d LEFT JOIN branches b ON b.id = d.branch_id WHERE d.approved_at IS NOT NULL ORDER BY d.revoked_at IS NOT NULL, d.id`, [me?.id ?? 0])).rows);
  });

  const body = z.object({ name: z.string().trim().min(1, 'Give the device a name').max(60), kind: z.enum(['staff', 'scanner']).default('staff'), branch_id: id.nullish() });
  const branchOk = async (c: Db, b: { kind: string; branch_id?: number | null }) => {
    if (b.kind === 'scanner' && !b.branch_id) fail(400, 'Choose the branch this scanner belongs to');
    if (b.branch_id && !(await c.query('SELECT 1 FROM branches WHERE id = $1 AND is_active', [b.branch_id])).rowCount) fail(404, 'Branch not found');
  };

  app.post('/api/devices/approve', async (req, res) => {
    const b = body.extend({ code: z.string().trim().regex(/^\d{6}$/, 'The code has 6 digits') }).parse(req.body);
    const out = await tx(async (c) => {
      await branchOk(c, b);
      const r = await c.query(`UPDATE devices SET approved_at = now(), approved_by = $2, name = $3, kind = $4, branch_id = $5, code = NULL
        WHERE code = $1 AND approved_at IS NULL AND revoked_at IS NULL AND asked_at > now() - interval '1 hour' RETURNING id, name`, [b.code, preparedBy(req), b.name, b.kind, b.branch_id ?? null]);
      return r.rows[0] ?? fail(404, 'No device is waiting with that code. Reload the page on the new device to see its code');
    });
    res.json(out);
  });

  app.post('/api/devices/:id', async (req, res) => {
    const did = id.parse(req.params.id), b = body.parse(req.body);
    await tx(async (c) => {
      await branchOk(c, b);
      const me = await deviceOf(c, req);
      if (me?.id === did && b.kind !== 'staff') fail(409, "This is the device you are using: it can't become a scanner here");
      const r = await c.query('UPDATE devices SET name = $2, kind = $3, branch_id = $4 WHERE id = $1 AND approved_at IS NOT NULL AND revoked_at IS NULL', [did, b.name, b.kind, b.branch_id ?? null]);
      if (!r.rowCount) fail(404, 'Device not found');
    });
    res.status(204).end();
  });

  app.post('/api/devices/:id/revoke', async (req, res) => {
    const did = id.parse(req.params.id);
    await tx(async (c) => {
      const me = await deviceOf(c, req);
      if (me?.id === did) fail(409, "This is the device you are using. Revoke it from another approved device");
      const r = await c.query('UPDATE devices SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL', [did, preparedBy(req)]);
      if (!r.rowCount) fail(404, 'Device not found');
    });
    res.status(204).end();
  });
}
