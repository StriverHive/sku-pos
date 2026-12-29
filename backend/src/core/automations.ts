// Automation engine (Setup → Automations): "when → check → do" rules the server runs by itself, on the shop's clock.
// A part of the system plugs in a job (registerJob); a rule says when it runs, what it looks at (filter) and what it
// does (action). Every run is recorded. "Try it" runs the same job without doing anything.
// Actions today: tell (a list on the Dashboard and in Automations) and draft (draft orders a person sends).
// Sending by itself (email, WhatsApp, SMS) comes once those are built: see docs/feature-status.md.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, shop, tx } from './db.js';
import { preparedBy, type Db } from '../inventory/stock.js';
import { fail, id } from './util.js';

export type Rule = { id: number; job: string; name: string; is_on: boolean; run_when: 'daily' | 'order_days' | 'running_out'; at_time: string;
  filter: Record<string, unknown>; action: 'tell' | 'draft'; fails: number; last_run_at: string | null };
type Result = { ok: boolean; summary: string; detail?: Record<string, unknown> };
type Job = (c: Db, rule: Rule, dry: boolean) => Promise<Result>;

const jobs = new Map<string, Job>();
export const registerJob = (name: string, fn: Job) => { jobs.set(name, fn); };
const STOP_AFTER = 3;   // failures in a row before a rule turns itself off

/** The shop's local date, time ("07:00") and weekday. */
function local(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: shop.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** Whether a rule should run now: once a day at (or after) its time, or every hour for "running out". */
export function isDue(r: Pick<Rule, 'run_when' | 'at_time' | 'last_run_at'>, now = new Date()) {
  const last = r.last_run_at ? new Date(r.last_run_at) : null;
  if (r.run_when === 'running_out') return !last || now.getTime() - last.getTime() >= 60 * 60_000;
  const n = local(now);
  return n.time >= r.at_time.slice(0, 5) && (!last || local(last).day < n.day);
}

/** Runs one rule (dry = "Try it") and records the run. A rule that fails 3 times in a row turns itself off. */
export async function runRule(ruleId: number, o: { dry: boolean; by: string }) {
  return tx(async (c) => {
    const rule = (await c.query('SELECT *, at_time::text AS at_time FROM automations WHERE id = $1 FOR UPDATE', [ruleId])).rows[0] as Rule | undefined ?? fail(404, 'Automation not found');
    const job = jobs.get(rule.job) ?? fail(500, `No job ${rule.job}`);
    let out: Result;
    await c.query('SAVEPOINT job');
    try { out = await job(c, rule, o.dry); await c.query('RELEASE SAVEPOINT job'); }
    catch (e) { await c.query('ROLLBACK TO SAVEPOINT job'); out = { ok: false, summary: (e as Error).message.slice(0, 280) }; }
    if (!o.dry) {
      const fails = out.ok ? 0 : rule.fails + 1;
      const stop = fails >= STOP_AFTER;
      await c.query('UPDATE automations SET last_run_at = now(), fails = $2, is_on = is_on AND NOT $3 WHERE id = $1', [rule.id, fails, stop]);
      if (stop) out.summary = `${out.summary}. Turned off after ${STOP_AFTER} failures in a row`;
    }
    const run = (await c.query('INSERT INTO automation_runs (automation_id, ok, dry, summary, detail, run_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [rule.id, out.ok, o.dry, out.summary.slice(0, 300), JSON.stringify(out.detail ?? {}), o.by])).rows[0];
    return run;
  });
}

let busy = false;
/** Checks every minute which rules are due. A missed time (the computer was off) runs once at start-up. */
export function scheduleAutomations(paused: () => boolean = () => false) {
  const tick = async () => {
    if (busy || paused()) return;
    busy = true;
    try {
      const due = (await pool.query("SELECT id, run_when, at_time::text AS at_time, last_run_at FROM automations WHERE is_on")).rows.filter((r) => isDue(r));
      for (const r of due) await runRule(Number(r.id), { dry: false, by: 'automatic' }).catch((e) => console.error(`Automation ${r.id}: ${(e as Error).message}`));
    } catch (e) { console.error(`Automations: ${(e as Error).message}`); } finally { busy = false; }
  };
  setTimeout(tick, 20_000).unref();
  setInterval(tick, 60_000).unref();
}

const ruleBody = z.object({
  name: z.string().trim().min(2).max(80),
  is_on: z.boolean(),
  run_when: z.enum(['daily', 'order_days', 'running_out']),
  at_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time like 07:00'),
  action: z.enum(['tell', 'draft']),
  filter: z.object({ supplier_ids: z.array(id).max(200).optional(), category_ids: z.array(id).max(200).optional(), warehouse_id: id.nullish(), only_urgent: z.boolean().optional() }).default({}),
}).refine((r) => r.run_when !== 'running_out' || r.action === 'tell', 'A running-out rule only tells; use "on order days" or "every day" to make orders');

export function registerAutomations(app: Express) {
  app.get('/api/automations', async (_req, res) => {
    const rules = (await pool.query(`SELECT a.*, a.at_time::text AS at_time, (SELECT row_to_json(r) FROM automation_runs r WHERE r.automation_id = a.id AND NOT r.dry ORDER BY r.id DESC LIMIT 1) AS last
      FROM automations a ORDER BY a.id`)).rows;
    const runs = (await pool.query(`SELECT r.id, r.automation_id, r.started_at, r.ok, r.dry, r.summary, r.run_by, a.name FROM automation_runs r JOIN automations a ON a.id = r.automation_id
      ORDER BY r.id DESC LIMIT 50`)).rows;
    res.json({ rules, runs, jobs: [...jobs.keys()] });
  });

  app.post('/api/automations', async (req, res) => {
    const b = ruleBody.parse(req.body);
    const r = (await pool.query(`INSERT INTO automations (job, name, is_on, run_when, at_time, action, filter) VALUES ('reorder', $1, $2, $3, $4, $5, $6) RETURNING id`,
      [b.name, b.is_on, b.run_when, b.at_time, b.action, JSON.stringify(b.filter)])).rows[0];
    res.status(201).json({ id: Number(r.id) });
  });

  app.post('/api/automations/:id', async (req, res) => {
    const b = ruleBody.parse(req.body);
    const r = await pool.query(`UPDATE automations SET name = $2, is_on = $3, run_when = $4, at_time = $5, action = $6, filter = $7,
      fails = CASE WHEN $3 AND NOT is_on THEN 0 ELSE fails END WHERE id = $1`, [id.parse(req.params.id), b.name, b.is_on, b.run_when, b.at_time, b.action, JSON.stringify(b.filter)]);
    if (!r.rowCount) fail(404, 'Automation not found');
    res.status(204).end();
  });

  app.post('/api/automations/:id/delete', async (req, res) => {
    const rid = id.parse(req.params.id);
    // Rules that already ran are kept (their record and orders point at them); they are turned off instead.
    const ran = (await pool.query('SELECT 1 FROM automation_runs WHERE automation_id = $1 LIMIT 1', [rid])).rowCount;
    if (ran) await pool.query('UPDATE automations SET is_on = FALSE WHERE id = $1', [rid]);
    else await pool.query('DELETE FROM automations WHERE id = $1', [rid]);
    res.json({ deleted: !ran });
  });

  // "Try it" shows what the rule would do now; "Run now" does it.
  app.post('/api/automations/:id/try', async (req, res) => { res.json(await runRule(id.parse(req.params.id), { dry: true, by: preparedBy(req) })); });
  app.post('/api/automations/:id/run', async (req, res) => { res.json(await runRule(id.parse(req.params.id), { dry: false, by: preparedBy(req) })); });
  app.get('/api/automation-runs/:id', async (req, res) => {
    res.json((await pool.query('SELECT * FROM automation_runs WHERE id = $1', [id.parse(req.params.id)])).rows[0] ?? fail(404, 'Not found'));
  });
}
