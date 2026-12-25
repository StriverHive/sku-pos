// Settings engine routes: shop details, currency and shop-wide rules.
import type { Express } from 'express';
import { z } from 'zod';
import { pool, shop, validTz } from '../core/db.js';
import { money, setCurrency } from '../core/util.js';

// The manager PIN (a hash) never leaves the server.
const hidePin = ({ manager_pin: _, ...s }: Record<string, unknown>) => s;

export function registerSettings(app: Express) {
  app.get('/api/settings', async (_req, res) => {
    res.json(hidePin((await pool.query('SELECT * FROM shop_settings')).rows[0]));
  });

  app.post('/api/settings', async (req, res) => {
    const b = z.object({
      name: z.string().trim().min(1).max(100), address: z.string().trim().max(200), phone: z.string().trim().max(30),
      vat_percent: z.coerce.number().min(0).max(100), receipt_footer: z.string().trim().max(200),
      over_receipt_rule: z.enum(['block', 'warn', 'limit']).default('warn'), over_receipt_limit_pct: z.coerce.number().min(0).max(100).default(10),
      expired_sale_rule: z.enum(['block', 'warn']).default('block'), min_margin_pct: z.coerce.number().min(0).max(100).default(10),
      drawer_required: z.boolean().default(true), cash_short_flag: money.default(100),
      credit_limit_rule: z.enum(['block', 'warn']).default('block'), credit_days: z.coerce.number().int().min(1).max(365).default(30),
      currency_symbol: z.string().trim().min(1, 'Enter the currency symbol').max(8).default('Tk'), currency_after: z.boolean().default(false),
      number_format: z.enum(['en-US', 'en-IN', 'de-DE', 'fr-FR']).default('en-US'),
      time_zone: z.string().trim().default(shop.tz).refine(validTz, 'Choose a time zone from the list'),
      drawer_float: money.default(2000),
      cash_notes: z.string().trim().max(200).default('').refine((s) => !s || s.split(',').every((x) => /^\d+(\.\d{1,2})?$/.test(x.trim()) && Number(x) > 0),
        'Notes and coins: numbers separated by commas, e.g. 1000, 500, 100, 50'),
    }).parse(req.body);
    const saved = (await pool.query(`UPDATE shop_settings SET name = $1, address = $2, phone = $3, vat_percent = $4, receipt_footer = $5,
      over_receipt_rule = $6, over_receipt_limit_pct = $7, expired_sale_rule = $8, min_margin_pct = $9,
      drawer_required = $10, cash_short_flag = $11, credit_limit_rule = $12, credit_days = $13,
      currency_symbol = $14, currency_after = $15, number_format = $16, time_zone = $17, drawer_float = $18, cash_notes = $19 RETURNING *`,
      [b.name, b.address, b.phone, b.vat_percent, b.receipt_footer, b.over_receipt_rule, b.over_receipt_limit_pct, b.expired_sale_rule, b.min_margin_pct,
        b.drawer_required, b.cash_short_flag, b.credit_limit_rule, b.credit_days, b.currency_symbol, b.currency_after, b.number_format, b.time_zone, b.drawer_float, b.cash_notes])).rows[0];
    setCurrency(saved);
    shop.tz = saved.time_zone;
    res.json(hidePin(saved));
  });
}
