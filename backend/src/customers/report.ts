// Reports → Customers: who brings in the money, who stopped coming, who is new. Read-only; numbers come from bills and returns.
import type { Express } from 'express';
import { z } from 'zod';
import { pool } from '../core/db.js';
import { customerDues } from '../accounting/controller.js';
import { pointBalance } from './points.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31');
const r2 = (n: number) => Math.round(n * 100) / 100;

// Per customer for bills dated in the period: spent and profit after returns (VAT is not the shop's money, so profit leaves it out;
// damaged returns thrown away don't give the cost back).
const PER_CUSTOMER = `
  WITH s AS (
    SELECT s.*, CASE WHEN s.total > 0 THEN (s.total - s.vat) / s.total ELSE 0 END AS exvat
    FROM sales s WHERE s.voided_at IS NULL AND branch_day(s.created_at, s.branch_id) BETWEEN $1 AND $2),
  bill AS (
    SELECT s.id, s.customer_id, s.total, s.created_at,
           (s.subtotal - s.discount) - COALESCE((SELECT sum(l.base_quantity * l.cost_price) FROM sale_lines l WHERE l.sale_id = s.id), 0) AS profit,
           COALESCE((SELECT sum(r.amount) FROM returns r WHERE r.sale_id = s.id), 0) AS returned,
           COALESCE((SELECT sum(r.amount) FROM returns r WHERE r.sale_id = s.id), 0) * s.exvat
             - COALESCE((SELECT sum(rl.base_quantity * l.cost_price) FROM returns r JOIN return_lines rl ON rl.return_id = r.id
                 JOIN sale_lines l ON l.id = rl.sale_line_id WHERE r.sale_id = s.id AND rl.restock), 0) AS returned_profit
    FROM s)
  SELECT customer_id, count(*)::int AS visits, sum(total - returned) AS spent, sum(profit - returned_profit) AS profit, max(created_at) AS last_in_period
  FROM bill GROUP BY customer_id`;

export function registerCustomerReport(app: Express) {
  app.get('/api/reports/customers', async (req, res) => {
    const q = z.object({ from: date, to: date, away: z.coerce.number().int().min(7).max(365).default(60) }).parse(req.query);
    const rows = (await pool.query(PER_CUSTOMER, [q.from, q.to])).rows.map((r) => ({
      customer_id: r.customer_id === null ? null : Number(r.customer_id), visits: r.visits, spent: r2(Number(r.spent)), profit: r2(Number(r.profit)), last_in_period: r.last_in_period }));
    const walk = rows.find((r) => r.customer_id === null) ?? { visits: 0, spent: 0, profit: 0 };
    const named = rows.filter((r) => r.customer_id !== null);
    const sum = (k: 'visits' | 'spent' | 'profit') => named.reduce((t, r) => t + r[k], 0);

    // Everyone's all-time visits and last visit, for lost and new customers.
    const life = new Map<number, { visits: number; first: string; last: string; spent: number }>((await pool.query(`
      SELECT customer_id, count(*)::int AS visits, min(created_at) AS first, max(created_at) AS last, sum(total) AS spent
      FROM sales WHERE voided_at IS NULL AND customer_id IS NOT NULL GROUP BY customer_id`)).rows
      .map((r) => [Number(r.customer_id), { visits: r.visits, first: r.first, last: r.last, spent: Number(r.spent) }]));
    const people = new Map((await customerDues(pool)).map((c) => [Number(c.id), c]));
    const who = (id: number) => { const c = people.get(id)!; return { id, name: c.name, phone: c.phone, owes: Number(c.owes) }; };

    const top = await Promise.all(named.map(async (r) => ({ ...who(r.customer_id!), visits: r.visits, spent: r.spent, profit: r.profit,
      average: r.visits ? r2(r.spent / r.visits) : 0, last_visit: life.get(r.customer_id!)?.last ?? null, points: await pointBalance(pool, r.customer_id!) })));

    const cutoff = Date.now() - q.away * 86400000;
    const lost = await Promise.all([...life].filter(([id, l]) => l.visits >= 3 && new Date(l.last).getTime() < cutoff && people.get(id)?.is_active)
      .sort((a, b) => b[1].spent - a[1].spent).slice(0, 100)
      .map(async ([id, l]) => ({ ...who(id), visits: l.visits, last_visit: l.last, average: r2(l.spent / l.visits),
        days_away: Math.floor((Date.now() - new Date(l.last).getTime()) / 86400000), points: await pointBalance(pool, id) })));

    const fresh = [...life].filter(([, l]) => { const d = new Date(l.first).toLocaleDateString('en-CA'); return d >= q.from && d <= q.to; })
      .map(([id, l]) => ({ ...who(id), first_visit: l.first, visits: l.visits, came_back: l.visits > 1 }))
      .sort((a, b) => String(b.first_visit).localeCompare(String(a.first_visit)));

    const pts = (await pool.query(`SELECT COALESCE(sum(points_earned * point_value), 0) AS given, COALESCE(sum(points_paid), 0) AS used
      FROM sales WHERE voided_at IS NULL AND branch_day(created_at, branch_id) BETWEEN $1 AND $2`, [q.from, q.to])).rows[0];
    const total = sum('spent') + walk.spent;
    res.json({
      summary: {
        total: r2(total), named: r2(sum('spent')), named_share: total ? Math.round(sum('spent') / total * 1000) / 10 : 0,
        active: named.length, new_customers: fresh.length,
        member_average: sum('visits') ? r2(sum('spent') / sum('visits')) : 0, walkin_average: walk.visits ? r2(walk.spent / walk.visits) : 0,
        points_given: r2(Number(pts.given)), points_used: r2(Number(pts.used)),
      },
      top, lost, new: fresh, away: q.away,
    });
  });
}
