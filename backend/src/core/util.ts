import { z } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); }
}
export const fail = (status: number, msg: string, extra?: Record<string, unknown>): never => { throw new HttpError(status, msg, extra); };

export const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9]+$/, 'Use letters and numbers only');
export const money = z.coerce.number().min(0).multipleOf(0.01);
export const id = z.coerce.number().int().positive();
export const cents = (n: number) => Math.round(n * 100);

// Long lists come a page at a time: ?limit=&offset=. The query adds `count(*) OVER () AS total_rows`;
// sendPage moves that count to the X-Total-Count header, so screens can say "showing 50 of 4,210".
export const pageOf = (q: unknown, size = 100) => z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(size), offset: z.coerce.number().int().min(0).default(0),
}).parse(q ?? {});
export const sendPage = (res: { set: (k: string, v: string) => unknown; json: (b: unknown) => unknown }, rows: Record<string, unknown>[]) => {
  res.set('X-Total-Count', String(rows[0]?.total_rows ?? 0));
  res.json(rows.map(({ total_rows: _t, ...r }) => r));
};

// Shop currency for messages; kept in step with shop_settings by setCurrency (startup and every settings save).
export const currency = { symbol: 'Tk', after: false, locale: 'en-US' };
export const setCurrency = (r: { currency_symbol?: string; currency_after?: boolean; number_format?: string } | undefined) => {
  if (r?.currency_symbol) Object.assign(currency, { symbol: r.currency_symbol, after: !!r.currency_after, locale: r.number_format || 'en-US' });
};
/** An amount in whole currency units (not paisa), e.g. fmtMoney(1250.5) → "Tk 1,250.50". */
export const fmtMoney = (n: number) => {
  const s = n.toLocaleString(currency.locale, { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
  return currency.after ? `${s} ${currency.symbol}` : `${currency.symbol} ${s}`;
};
