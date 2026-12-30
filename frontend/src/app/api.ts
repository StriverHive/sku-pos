import { copyGet, copyPut, markCopy, noteNetworkError } from './offline';
export type Category = { id: number; parent_id: number | null; level: number; name: string; code: string; has_children: boolean; product_count: number; dept_id?: number | null; restrictions?: Restriction };
/** Restricted items (Setup → Features): what an item needs before it is sold. age 0 = the shop's minimum age. */
export type Restriction = { age?: number; rx?: true; buyer?: true; qty?: number; hours?: { from: string; to: string }; note?: string };
export type AttrValue = { id: number; attribute_id: number; value: string; code: string; used?: number };
export type Attribute = { id: number; name: string; position: number; values: AttrValue[] };
export type MeasureKind = 'count' | 'weight' | 'length' | 'volume';
export type Unit = { id: number; name: string; code: string; used?: number; measure: MeasureKind; size: number | string };
/** The unit an item sold by measure is priced in (e.g. kg); its amounts are in the smallest unit (g). */
export type Measure = { unit_id: number; name: string; code: string; measure: MeasureKind; size: number };
export type VUnit = { id: number; unit_id: number; unit: string; unit_code: string; quantity: number; selling_price: number; barcode: string | null; mrp?: number | null; next_price?: number | null };
export type Variant = {
  id: number; sku: string; cost_price: number; stock_quantity: number; reorder_level: number; is_active: boolean; product_active: boolean;
  product_id: number; supplier_id: number | null; category_id: number; product_name: string; category_name: string; options: string; units: VUnit[];
  track_batch?: boolean; expiry_warn_days?: number; expired_qty?: number;
  batches?: { id: number; batch_no: string; expiry_date: string | null; quantity: number; expired: boolean; warehouse_id: number }[] | null;
  stores?: { warehouse_id: number; name: string; quantity: number }[] | null; // stock per store, only where there is some
  restrict?: Restriction | null; own_restrict?: Restriction | null; // in force (own or from category) / the product's own (null = as category)
  measure?: Measure | null; scale_code?: string | null; tare?: number; min_qty?: number; confirm_qty?: number | null; quick_qty?: number[]; shelf_hours?: number | null;
  label_name?: string; net_qty?: number | null; net_unit_id?: number | null; reorder_mode?: 'auto' | 'minmax' | 'off'; max_level?: number | null;
};

/** Setup → Features → Weighing scale, as the till and the Weigh & label counter use them. */
export type ScaleRules = { ways: { hand: boolean; sticker: boolean; live: boolean; station: boolean }; hand_written: 'allow' | 'pin' | 'off';
  prefix: string; code_len: number; carries: 'weight' | 'price'; price_wins: 'today' | 'sticker' | 'ask'; sticker_hours: number; twice: 'warn' | 'block';
  own_barcode: 'code128' | 'ean13'; label_size: '40x30' | '50x30' | '58x40' | '60x40'; label_lines: LabelLine[]; label_note: string; label_big: 'name' | 'total' | 'both';
  rounding: number; baud: number; request: 'none' | 'W' | 'P' | 'ENQ'; stable_ms: number };
export type LabelLine = 'shop' | 'item' | 'weight' | 'price' | 'total' | 'packed' | 'use_by' | 'staff' | 'note';
/** A scale sticker as the server reads it. Amounts in paisa. */
export type Sticker = { code: string; kind: 'ours' | 'scale'; variant_unit_id: number; variant_id: number; quantity: number; amount: number; today: number; printed: number | null; label_id: number | null; text: string };

/** 1235 with kg → "1.235 kg"; plain count when the item is not sold by measure. */
export const qtyText = (n: number, m?: Measure | null) =>
  !m ? String(n) : `${(n / m.size).toLocaleString('en-US', { maximumFractionDigits: 3 })} ${m.code.toLowerCase()}`;
/** The base unit of an item sold by measure (price per kg, quantity in g). */
export const measured = (v: Pick<Variant, 'measure'>, unitQty: number) => !!v.measure && unitQty === 1;
/** Line price in taka: per kg × g ÷ 1000 for a measured base unit, else price × quantity. */
export const lineTk = (price: number, qty: number, per = 1) => Math.round(Math.round(price * 100) * qty / per) / 100;
export type Settings = { name: string; address: string; phone: string; vat_percent: number; receipt_footer: string; over_receipt_rule: 'block' | 'warn' | 'limit'; over_receipt_limit_pct: number;
  expired_sale_rule: 'block' | 'warn'; min_margin_pct: number;
  hold_enabled: boolean; hold_limit: number; hold_hours: number | null; hold_recall: 'till' | 'branch'; hold_slip: boolean; hold_on_close: 'ask' | 'delete';
  drawer_required: boolean; cash_short_flag: number; credit_limit_rule: 'block' | 'warn'; credit_days: number;
  currency_symbol: string; currency_after: boolean; number_format: 'en-US' | 'en-IN' | 'de-DE' | 'fr-FR'; time_zone: string;
  drawer_float: number; cash_notes: string };
export type Supplier = { id: number; name: string; phone: string; address: string; last_delivery: string | null };
export type Sale = {
  id: number; subtotal: number; discount: number; vat: number; total: number; payment_method: string;
  invoice_no: string; prepared_by: string;
  payments?: { method: string; kind: string; amount: number; reference: string }[] | null;
  checks?: { type: string; rx_no?: string; seen?: boolean; doctor?: string; patient?: string; name?: string; phone?: string; age?: number }[];
  credit: number; returned_amount: number; exchange_of: string | null;
  cash_received: number | null; change_due: number | null;
  created_at: string; voided_at: string | null;
  till?: string | null; branch?: { name: string; receipt_name: string; address: string; phone: string; receipt_footer: string; vat_reg: string; tz: string | null } | null;
  on_credit: number; customer?: { id: number; name: string; phone: string } | null;
  kisti_charge?: number; kisti?: { plan_no: string; months: number; charge: number; imei: string; parts: { n: number; due_date: string; amount: number }[] } | null;
  points_earned?: number; points_used?: number; points_paid?: number; points_balance?: number | null;
  offer_discount?: number; offers?: { label: string; code: string | null; amount: number }[] | null;
  lines: { id: number; returned: number; sku: string; name: string; options: string; unit: string; quantity: number; unit_price: number; line_total: number; discount?: number; offer_label?: string | null;
    hand_written?: boolean; measure?: { code: string; size: number } | null }[];
};

// Name typed in the sidebar; the server writes it on every document as "prepared by".
export const userName = { get: () => localStorage.getItem('pos-user') ?? '', set: (n: string) => localStorage.setItem('pos-user', n) };
// "This computer is Counter 2": remembered by this browser and sent on every request. Empty = the first counter.
export const tillId = { get: () => localStorage.getItem('pos-till') ?? '', set: (id: string) => localStorage.setItem('pos-till', id) };
const who = () => ({ 'x-user-name': encodeURIComponent(userName.get()), ...(tillId.get() ? { 'x-till-id': tillId.get() } : {}) });

// Keeps the server's extra fields (confirm, over, price_check, expired) so a page can ask the user and resend.
export class ApiError extends Error {
  constructor(message: string, public status: number, public data: Record<string, any>) { super(message); }
}

// What the till needs to keep selling without the server (offline till): kept on this computer at every load.
const TILL_COPY = ['/categories', '/till', '/payment-methods', '/settings', '/kisti/settings', '/offers-settings'];
const unreachable = () => { noteNetworkError(); return new ApiError("Can't reach the SKU POS server. Check that it is running and this device is on the shop network.", 0, {}); };

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const headers = who();
  const keep = body === undefined && TILL_COPY.includes(path);
  const r = await fetch('/api' + path, body === undefined ? { headers }
    : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .catch(async () => { const c = keep ? await copyGet<T>(path) : undefined; if (c !== undefined) return c; throw unreachable(); });
  if (!(r instanceof Response)) return r;
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && data?.device) location.reload(); // this device was locked out (Setup → Devices): show the code screen
    throw new ApiError(data?.error ?? `Request failed (${r.status})`, r.status, data);
  }
  if (r.status === 204) return null as T;
  const data = await r.json();
  if (keep) void copyPut(path, data);
  return data;
}

/** Sends a file as it is (spreadsheet upload); the answer is JSON like api(). */
export async function upload<T = unknown>(path: string, file: Blob): Promise<T> {
  const r = await fetch('/api' + path, { method: 'POST', headers: { ...who(), 'content-type': 'application/octet-stream' }, body: file })
    .catch(() => { throw new ApiError("Can't reach the SKU POS server. Check that it is running and this device is on the shop network.", 0, {}); });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data?.error ?? `Request failed (${r.status})`, r.status, data);
  return data as T;
}

/** Downloads a file the server makes (spreadsheet export), with the name the server gives it. */
export async function download(path: string) {
  const r = await fetch('/api' + path, { headers: who() })
    .catch(() => { throw new ApiError("Can't reach the SKU POS server.", 0, {}); });
  if (!r.ok) { const data = await r.json().catch(() => ({})); throw new ApiError(data?.error ?? `Download failed (${r.status})`, r.status, data); }
  const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? 'download.xlsx';
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One page of a long list, with the full count from the server (X-Total-Count). */
export async function apiPage<T>(path: string, offset = 0, limit = 100): Promise<{ rows: T[]; total: number }> {
  const sep = path.includes('?') ? '&' : '?';
  const r = await fetch(`/api${path}${sep}limit=${limit}&offset=${offset}`, { headers: who() })
    .catch(() => { throw new ApiError("Can't reach the SKU POS server. Check that it is running and this device is on the shop network.", 0, {}); });
  if (!r.ok) throw new ApiError((await r.json().catch(() => ({})))?.error ?? `Request failed (${r.status})`, r.status, {});
  return { rows: await r.json(), total: Number(r.headers.get('X-Total-Count') ?? 0) };
}
/** Every row of a paged list (for screens that need them all, like a stock count), 1,000 at a time. */
export async function apiAll<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  try {
    for (;;) {
      const { rows, total } = await apiPage<T>(path, out.length, 1000);
      out.push(...rows);
      if (!rows.length || out.length >= total) break;
    }
  } catch (e) {
    const c = path === '/variants?q=' && e instanceof ApiError && e.status === 0 ? await copyGet<T[]>(path) : undefined;
    if (c) return c;
    if (e instanceof ApiError && e.status === 0) noteNetworkError();
    throw e;
  }
  if (path === '/variants?q=') { void copyPut(path, out); markCopy(); }
  return out;
}

export const del = (path: string) => fetch('/api' + path, { method: 'DELETE' }).then(async (r) => {
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'Delete failed');
});

// Shop currency (Setup → Shop details), set once at startup and after saving.
export const currency = { symbol: 'Tk', after: false, locale: 'en-US', tz: 'Asia/Dhaka' };
export const setCurrency = (s: Partial<Settings>) => {
  if (s.currency_symbol) Object.assign(currency, { symbol: s.currency_symbol, after: !!s.currency_after, locale: s.number_format || 'en-US' });
  if (s.time_zone) currency.tz = s.time_zone;
};
export const cur = () => currency.symbol;
export const tk = (n: number) => {
  const s = n.toLocaleString(currency.locale, { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
  return currency.after ? `${s} ${currency.symbol}` : `${currency.symbol} ${s}`;
};

// "2 Carton + 5 Bottle" for a stock count in smallest units.
export function packs(stock: number, units: VUnit[]) {
  const parts: string[] = [];
  let left = stock;
  for (const u of [...units].sort((a, b) => b.quantity - a.quantity)) {
    const n = Math.floor(left / u.quantity);
    if (n > 0 || (u.quantity === 1 && parts.length === 0)) parts.push(`${n} ${u.unit}`);
    left -= n * u.quantity;
  }
  return parts.join(' + ');
}

// Full path, e.g. "Men › Casual › Sneaker"
export function pathOf(c: Category, all: Category[]): string {
  const p = all.find((x) => x.id === c.parent_id);
  return p ? `${pathOf(p, all)} › ${c.name}` : c.name;
}

export const payLabel = (m: string) => (m === 'Mobile' ? 'Mobile wallet' : m);
// Setup → Payment methods. Cash lands in the counter's drawer, the rest in their own accounts.
export type PayMethod = { id: number; name: string; kind: 'cash' | 'mobile' | 'card' | 'bank'; account_id: number | null; ref_rule: 'off' | 'optional' | 'required'; is_active: boolean; position: number; has_qr?: boolean };

// Top-level category of any category, for the Sell screen's filter.
export function rootOf(id: number, all: Category[]): number {
  const c = all.find((x) => x.id === id);
  return c?.parent_id ? rootOf(c.parent_id, all) : id;
}

export type Return = {
  id: number; return_no: string; sale_no: string; exchange_sale_no: string | null; prepared_by: string;
  sale_id: number; exchange_sale_id: number | null; amount: number; refund_amount: number; customer_credit: number; refund_method: string;
  reason: string; created_at: string; lines: { name: string; sku: string; quantity: number; unit: string; amount: number; restock: boolean }[];
};

// What one returned piece of a sale line is worth: its share of the bill after discount and VAT (same rule as the server).
export const returnValue = (sale: Sale, lineTotal: number, qty: number, of: number) =>
  sale.subtotal > 0 ? Math.round(lineTotal * 100 * (sale.total / sale.subtotal) * qty / of) / 100 : 0;

// An exchange started on the Returns page and finished on the Sell screen.
export type PendingExchange = { sale: Sale; lines: { sale_line_id: number; quantity: number; restock: boolean }[]; reason: string; credit: number };
export const exchange: { pending: PendingExchange | null } = { pending: null };

export type POStatus = 'draft' | 'sent' | 'partial' | 'received' | 'closed' | 'cancelled';
export type POLine = {
  id: number; variant_unit_id: number; variant_id: number; quantity: number; unit_price: number; received_qty: number; rejected_qty: number; track_batch?: boolean;
  sku: string; product_name: string; options: string; unit: string; pack: number; base_unit: string; stock_quantity: number; cost_price: number;
};
export type PO = {
  advance?: number; // paid to the supplier in advance for this order
  id: number; po_no: string; supplier_id: number | null; supplier: string | null; supplier_phone: string | null; supplier_address: string | null;
  status: POStatus; is_quick: boolean; expected_date: string | null; note: string; close_reason: string; prepared_by: string;
  created_at: string; sent_at: string | null; closed_at: string | null;
  lines: POLine[]; receipts: { id: number; grn_no: string; bill_no: string | null; created_at: string; voided_at: string | null; prepared_by: string }[];
};
export type POSummary = Omit<PO, 'lines' | 'receipts'> & { items: number; total: number; ordered_qty: number; received_qty: number };
export type Grn = {
  id: number; grn_no: string; po_id: number | null; po_no: string | null; is_quick: boolean | null; supplier: string | null; supplier_phone: string | null;
  bill_no: string | null; total: number; prepared_by: string; created_at: string; voided_at: string | null;
  lines: { name: string; options: string; sku: string; quantity: number; rejected: number; reason: string; unit: string; unit_cost: number | null; ordered_price: number | null; ordered: number | null }[];
};

export const STATUS: Record<POStatus, { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: '' }, sent: { label: 'Sent', cls: 'blue' }, partial: { label: 'Partly received', cls: 'low' },
  received: { label: 'Received', cls: 'green' }, closed: { label: 'Closed short', cls: '' }, cancelled: { label: 'Cancelled', cls: 'out' },
};
// A plain date ("2026-12-22") is shown as written; a moment (timestamp) in the shop's time zone.
export const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric',
  timeZone: /^\d{4}-\d{2}-\d{2}$/.test(d) ? 'UTC' : currency.tz }) : '—');

// Money (Phase A)
export type Account = { id: number; code: string; name: string; type: string; money_type: 'cash' | 'bank' | 'mobile' | 'card' | null;
  pay_method: string | null; is_category: boolean; system: boolean; is_active: boolean; balance: number; methods?: string | null; unused?: boolean };
export type Customer = { id: number; name: string; phone: string; address: string; grp: 'Walk-in' | 'Regular' | 'Wholesale'; credit_limit: number; note: string;
  is_active: boolean; owes: number; oldest_unpaid: string | null; overdue: boolean; over_limit: boolean; nid?: string };
// Dates by the shop's clock (Setup → Shop details → Time zone), not the browser's or UTC.
export const iso = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: currency.tz });
export const today = () => iso(new Date());
/** Today plus/minus whole days or months, as "2026-12-22". */
export const shift = (o: { days?: number; months?: number }) => {
  const [y, m, d] = today().split('-').map(Number);
  const last = new Date(Date.UTC(y, m + (o.months ?? 0), 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + (o.months ?? 0), Math.min(d, last) + (o.days ?? 0))).toISOString().slice(0, 10);
};
