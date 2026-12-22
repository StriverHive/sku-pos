// Customer engine: the customer list, adding and editing customers, and each customer's profile
// (what they buy, how often, how much). Money they owe stays in accounting/ (statement, payments, write-offs).
import type { Express } from 'express';
import { z } from 'zod';
import { pool } from '../core/db.js';
import { fail, id, money } from '../core/util.js';
import { customerDues } from '../accounting/controller.js';
import { pointBalance, registerPoints } from './points.js';
import { registerCustomerReport } from './report.js';
import { registerReminders } from './reminders.js';
import { registerKisti } from './kisti.js';

const text = (max: number) => z.string().trim().max(max).default('');
const customerBody = z.object({
  name: z.string().trim().min(1, 'Enter the name').max(100), phone: z.string().trim().regex(/^[0-9+\-\s]{6,30}$/, 'Enter a phone number'),
  address: text(200), grp: z.enum(['Walk-in', 'Regular', 'Wholesale']).default('Regular'), credit_limit: money.default(0), note: text(200),
  nid: text(30), // national ID, needed for kisti
});
const phoneTaken = async (phone: string, except = 0) => (await pool.query(
  `SELECT name FROM customers WHERE regexp_replace(phone, '\\D', '', 'g') = regexp_replace($1, '\\D', '', 'g') AND id <> $2`, [phone, except])).rows[0];

// What one customer is worth: spending net of returns, visits, favourite items. Cancelled bills don't count.
export async function customerProfile(cid: number) {
  const customer = (await customerDues(pool, [cid]))[0] ?? fail(404, 'Customer not found');
  const s = (await pool.query(`
    SELECT count(*)::int AS visits, COALESCE(sum(s.total), 0) AS bought,
           COALESCE((SELECT sum(r.amount) FROM returns r JOIN sales x ON x.id = r.sale_id WHERE x.customer_id = $1 AND x.voided_at IS NULL), 0) AS returned,
           min(s.created_at) AS first_visit, max(s.created_at) AS last_visit,
           count(*) FILTER (WHERE s.created_at > now() - interval '90 days')::int AS visits_90d
    FROM sales s WHERE s.customer_id = $1 AND s.voided_at IS NULL`, [cid])).rows[0];
  const favourites = (await pool.query(`
    SELECT p.name, COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv
             JOIN attribute_values av ON av.id = vv.attribute_value_id JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options,
           count(DISTINCT l.sale_id)::int AS times, sum(l.base_quantity)::int AS quantity, sum(l.line_total) AS spent
    FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
    WHERE s.customer_id = $1 AND s.voided_at IS NULL
    GROUP BY v.id, p.name ORDER BY times DESC, spent DESC LIMIT 5`, [cid])).rows;
  const spent = Math.round((Number(s.bought) - Number(s.returned)) * 100) / 100;
  return {
    customer, favourites, points: await pointBalance(pool, cid),
    last_reminded: (await pool.query('SELECT max(created_at) AS t FROM customer_reminders WHERE customer_id = $1', [cid])).rows[0].t,
    visits: s.visits, visits_90d: s.visits_90d, spent, returned: Number(s.returned),
    average_bill: s.visits ? Math.round(Number(s.bought) / s.visits * 100) / 100 : 0,
    first_visit: s.first_visit, last_visit: s.last_visit,
  };
}

export function registerCustomers(app: Express) {
  registerPoints(app);
  registerCustomerReport(app);
  registerReminders(app);
  registerKisti(app);
  app.get('/api/customers', async (req, res) => {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const all = await customerDues(pool);
    res.json(q ? all.filter((c) => `${c.name} ${c.phone}`.toLowerCase().includes(q) || c.phone.replace(/\D/g, '').includes(q.replace(/\D/g, '') || '§')) : all);
  });

  app.post('/api/customers', async (req, res) => {
    const b = customerBody.parse(req.body);
    const dup = await phoneTaken(b.phone);
    if (dup) fail(409, `${dup.name} already has this phone number`);
    const cu = (await pool.query(`INSERT INTO customers (name, phone, address, grp, credit_limit, note, nid) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [b.name, b.phone, b.address, b.grp, b.credit_limit, b.note, b.nid])).rows[0];
    res.status(201).json((await customerDues(pool, [cu.id]))[0]);
  });

  app.post('/api/customers/:id', async (req, res) => {
    const cid = id.parse(req.params.id);
    const b = customerBody.partial().extend({ is_active: z.boolean().optional() }).parse(req.body);
    if (b.phone) { const dup = await phoneTaken(b.phone, cid); if (dup) fail(409, `${dup.name} already has this phone number`); }
    const r = (await pool.query(`UPDATE customers SET name = COALESCE($2, name), phone = COALESCE($3, phone), address = COALESCE($4, address), grp = COALESCE($5, grp),
      credit_limit = COALESCE($6, credit_limit), note = COALESCE($7, note), is_active = COALESCE($8, is_active), nid = COALESCE($9, nid) WHERE id = $1 RETURNING id`,
      [cid, b.name ?? null, b.phone ?? null, b.address ?? null, b.grp ?? null, b.credit_limit ?? null, b.note ?? null, b.is_active ?? null, b.nid ?? null])).rows[0] ?? fail(404, 'Customer not found');
    res.json((await customerDues(pool, [r.id]))[0]);
  });

  app.get('/api/customers/:id/profile', async (req, res) => {
    res.json(await customerProfile(id.parse(req.params.id)));
  });
}
