// Due reminders: who should be reminded about their baki, a ready message for each (firmer the later they are),
// and a log of every reminder sent, so nobody is reminded twice in a week. Amounts owed are read from accounting.
import type { Express } from 'express';
import { z } from 'zod';
import { pool } from '../core/db.js';
import { preparedBy, type Db } from '../inventory/stock.js';
import { currency, fail, id } from '../core/util.js';
import { customerDues } from '../accounting/controller.js';

export type Stage = 'soon' | 'overdue' | 'late';
type Lang = 'en' | 'bn';
type Templates = Record<Lang, Record<Stage | 'pay', string>>;
const LATE_DAYS = 60; // unpaid this long: the firm message

// Placeholders: {name} {shop} {amount} {since} {days} {phone} {pay}; {number} only inside "pay".
export const DEFAULT_TEMPLATES: Templates = {
  en: {
    soon: 'Dear {name}, a friendly note: your balance with {shop} is {amount}. Thank you for shopping with us.{pay}',
    overdue: 'Dear {name}, your balance of {amount} with {shop} has been due since {since}. Please pay at your convenience.{pay} Thank you.',
    late: 'Dear {name}, your balance of {amount} with {shop} has been unpaid for {days} days. Please clear it this week or call us at {phone}.{pay}',
    pay: ' You can pay by {number}.',
  },
  bn: {
    soon: 'প্রিয় {name}, {shop}-এ আপনার বাকি {amount}। আমাদের সাথে কেনাকাটার জন্য ধন্যবাদ।{pay}',
    overdue: 'প্রিয় {name}, {shop}-এ আপনার বাকি {amount}, যা {since} থেকে পরিশোধের সময় হয়েছে। সুবিধামতো সময়ে পরিশোধ করার অনুরোধ রইল।{pay} ধন্যবাদ।',
    late: 'প্রিয় {name}, {shop}-এ আপনার বাকি {amount} গত {days} দিন ধরে অপরিশোধিত। অনুগ্রহ করে এই সপ্তাহের মধ্যে পরিশোধ করুন অথবা {phone} নম্বরে যোগাযোগ করুন।{pay}',
    pay: ' {number}-এ পেমেন্ট করতে পারেন।',
  },
};

const money = (n: number, lang: Lang) => {
  const s = n.toLocaleString(currency.locale, { maximumFractionDigits: 2 });
  return lang === 'bn' ? `${s} টাকা` : (currency.after ? `${s} ${currency.symbol}` : `${currency.symbol} ${s}`);
};
const dateText = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const fill = (t: string, v: Record<string, string>) => t.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);

async function settings(c: Db) {
  const s = (await c.query('SELECT name, phone, credit_days, remind_gap_days, remind_lang, pay_number, remind_templates FROM shop_settings')).rows[0];
  const t = s.remind_templates ?? {};
  const templates = { en: { ...DEFAULT_TEMPLATES.en, ...t.en }, bn: { ...DEFAULT_TEMPLATES.bn, ...t.bn } } as Templates;
  return { shop: s.name as string, phone: s.phone as string, creditDays: s.credit_days as number, gap: s.remind_gap_days as number,
    lang: s.remind_lang as Lang, payNumber: s.pay_number as string, templates, custom: !!s.remind_templates };
}

// Everyone who owes money, with their stage, last reminder and ready message.
export async function reminderList(c: Db, lang?: Lang) {
  const st = await settings(c);
  const l = lang ?? st.lang;
  const last = new Map((await c.query(`SELECT DISTINCT ON (customer_id) customer_id, created_at FROM customer_reminders ORDER BY customer_id, created_at DESC`)).rows
    .map((r) => [Number(r.customer_id), r.created_at as Date]));
  const now = Date.now();
  return (await customerDues(c)).filter((cu) => cu.is_active && Number(cu.owes) > 0).map((cu) => {
    const oldest = cu.oldest_unpaid ? new Date(cu.oldest_unpaid) : null;
    const days = oldest ? Math.floor((now - oldest.getTime()) / 86400000) : 0;
    const dueOn = oldest ? new Date(oldest.getTime() + st.creditDays * 86400000) : null;
    const stage: Stage = !cu.overdue ? 'soon' : days >= LATE_DAYS ? 'late' : 'overdue';
    const lr = last.get(Number(cu.id)) ?? null;
    const t = st.templates[l];
    const message = fill(t[stage], {
      name: cu.name, shop: st.shop, amount: money(Number(cu.owes), l), since: dueOn ? dateText(dueOn) : '', days: String(days), phone: st.phone,
      pay: st.payNumber ? fill(t.pay, { number: st.payNumber }) : '',
    });
    return {
      id: Number(cu.id), name: cu.name as string, phone: cu.phone as string, owes: Number(cu.owes), stage, days_unpaid: days,
      due_on: dueOn, last_reminded: lr, recent: !!lr && now - new Date(lr).getTime() < st.gap * 86400000, message,
    };
  }).sort((a, b) => b.days_unpaid - a.days_unpaid || b.owes - a.owes);
}

export function registerReminders(app: Express) {
  app.get('/api/reminders', async (req, res) => {
    const lang = z.enum(['en', 'bn']).optional().parse(req.query.lang || undefined);
    const st = await settings(pool);
    // Did reminding bring money in? Customers reminded this month, and what they paid after their first reminder.
    const month = (await pool.query(`
      WITH r AS (SELECT customer_id, min(created_at) AS first, max(owes) AS owes FROM customer_reminders
                 WHERE created_at >= date_trunc('month', now()) GROUP BY customer_id)
      SELECT count(*)::int AS customers, COALESCE(sum(r.owes), 0) AS owed,
             count(*) FILTER (WHERE p.paid > 0)::int AS paid_customers, COALESCE(sum(p.paid), 0) AS paid
      FROM r LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM customer_receipts x
        WHERE x.customer_id = r.customer_id AND x.voided_at IS NULL AND x.created_at > r.first) p ON true`)).rows[0];
    res.json({ list: await reminderList(pool, lang), lang: lang ?? st.lang, gap: st.gap, credit_days: st.creditDays,
      month: { customers: month.customers, owed: Number(month.owed), paid_customers: month.paid_customers, paid: Number(month.paid) } });
  });

  // The cashier opened WhatsApp with this message: log it.
  app.post('/api/reminders', async (req, res) => {
    const b = z.object({ customer_id: id, message: z.string().trim().min(5, 'Write the message').max(1000), lang: z.enum(['en', 'bn']).optional() }).parse(req.body);
    const row = (await reminderList(pool, b.lang)).find((x) => x.id === b.customer_id) ?? fail(409, 'This customer owes nothing now');
    const r = (await pool.query(`INSERT INTO customer_reminders (customer_id, owes, stage, message, prepared_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [b.customer_id, row.owes, row.stage, b.message, preparedBy(req)])).rows[0];
    res.status(201).json(r);
  });

  app.get('/api/customers/:id/reminders', async (req, res) => {
    res.json((await pool.query('SELECT * FROM customer_reminders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 50', [id.parse(req.params.id)])).rows);
  });

  app.get('/api/reminders/settings', async (_req, res) => {
    const st = await settings(pool);
    res.json({ gap: st.gap, lang: st.lang, pay_number: st.payNumber, templates: st.templates, defaults: DEFAULT_TEMPLATES });
  });

  app.post('/api/reminders/settings', async (req, res) => {
    const tpl = z.object({ soon: z.string().trim().min(5).max(500), overdue: z.string().trim().min(5).max(500), late: z.string().trim().min(5).max(500), pay: z.string().max(200) });
    const b = z.object({ gap: z.coerce.number().int().min(1).max(90), lang: z.enum(['en', 'bn']), pay_number: z.string().trim().max(80).default(''),
      templates: z.object({ en: tpl, bn: tpl }) }).parse(req.body);
    // Wording equal to the built-in messages is stored as NULL, so later improvements to them still reach the shop.
    const same = JSON.stringify(b.templates) === JSON.stringify(DEFAULT_TEMPLATES);
    await pool.query('UPDATE shop_settings SET remind_gap_days = $1, remind_lang = $2, pay_number = $3, remind_templates = $4',
      [b.gap, b.lang, b.pay_number, same ? null : JSON.stringify(b.templates)]);
    res.status(204).end();
  });
}
