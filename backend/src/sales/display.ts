// Customer display (Setup → Features): the screen facing the customer. Bills reach it straight from the till
// window in the same browser (no server round trip); this only serves what the waiting screen needs.
import type { Express } from 'express';
import { z } from 'zod';
import { pool } from '../core/db.js';
import { mustTill } from '../core/till.js';
import { fail, id } from '../core/util.js';
import { describe } from '../offers/routes.js';
import { featureOn, featureRules } from '../settings/features.js';

// A small picture as a data: URL; the browser shrinks it before sending.
const qrPicture = z.string().max(900_000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Choose a PNG, JPEG or WebP picture').nullable();

export function registerDisplay(app: Express) {
  app.get('/api/customer-display', async (_req, res) => {
    const t = await mustTill(pool);
    if (!(await featureOn(pool, 'customer_display', t.branch_id))) return void res.json({ on: false });
    const rules = await featureRules(pool, 'customer_display');
    const shop = (await pool.query('SELECT name FROM shop_settings')).rows[0];
    const open = Boolean((await pool.query('SELECT 1 FROM drawer_sessions WHERE till_id = $1 AND closed_at IS NULL', [t.id])).rowCount);
    // Offers running now that need no promo code.
    const offers = !rules.offers ? [] : (await pool.query(`SELECT o.* FROM offers o
      WHERE o.stopped_at IS NULL AND current_date BETWEEN o.starts_on AND o.ends_on
        AND (o.days IS NULL OR extract(dow FROM now())::int = ANY (o.days))
        AND (o.time_from IS NULL OR localtime >= o.time_from) AND (o.time_to IS NULL OR localtime <= o.time_to)
        AND o.code IS NULL AND NOT EXISTS (SELECT 1 FROM offer_codes k WHERE k.offer_id = o.id)
      ORDER BY o.starts_on DESC, o.id DESC LIMIT $1`, [rules.offer_count])).rows.map((o) => ({ name: o.name, describe: describe(o) }));
    const qr = (await pool.query("SELECT id, name, qr FROM payment_methods WHERE is_active AND qr IS NOT NULL ORDER BY position")).rows;
    const methods = (await pool.query('SELECT name FROM payment_methods WHERE is_active ORDER BY position, id')).rows.map((m) => m.name);
    res.json({ on: true, rules, shop: shop?.name ?? '', till: t.name, open, offers, qr, methods });
  });

  // A payment method's QR picture: the form preview and the till show it.
  app.get('/api/payment-methods/:id/qr', async (req, res) => {
    const r = (await pool.query('SELECT qr FROM payment_methods WHERE id = $1', [id.parse(req.params.id)])).rows[0] ?? fail(404, 'Payment method not found');
    res.json({ qr: r.qr });
  });

  // Setup → Payment methods: a method's QR picture (null removes it).
  app.post('/api/payment-methods/:id/qr', async (req, res) => {
    const mid = id.parse(req.params.id);
    const qr = qrPicture.parse(req.body?.qr ?? null);
    const r = await pool.query("UPDATE payment_methods SET qr = $2 WHERE id = $1 AND kind <> 'cash' RETURNING id", [mid, qr]);
    if (!r.rowCount) fail(404, 'Payment method not found');
    res.status(204).end();
  });
}
