import { fmtMoney } from '../core/util.js';
// Offers engine: works out every discount on a bill. The till's preview and the saved sale use this same function,
// so the price the cashier sees is the price the sale is saved at.
//
// Order: (1) item offers — each line gets the single best one (personal discount competes here too);
// (2) the best automatic bill offer, on the total after item offers; (3) a promo code: it either adds on top
// ("works with other offers") or competes — the customer gets whichever saves more.
import type { Db } from '../inventory/stock.js';

// line = price × quantity in paisa; base = pieces (or g, mm, ml); per = smallest units in one priced unit (1000 for per kg), 1 for pieces
export type CartLine = { variant_id: number; line: number; base: number; per?: number };
export type Applied = { offer_id: number | null; label: string; code: string | null; amount: number; pieces: number };
export type Priced = {
  lines: { discount: number; label: string }[];   // per line, paisa: item offers plus its share of bill offers
  applied: Applied[];
  total: number;                                    // all offer discounts, paisa
  hints: string[];
  code: { code: string; ok: boolean; message: string; customer_id: number | null } | null;
};

type Offer = { id: number; name: string; kind: string; value: number; bill_pct: boolean; buy_qty: number; get_qty: number; min_bill: number; max_off: number;
  all_items: boolean; per_bill: number; stock_limit: number; code_mode: string; code: string | null; uses_limit: number; per_customer: number; combine: boolean;
  used_pieces: number; used_bills: number; targets: { kind: string; ref_id: number }[] };

const P = (tk: number | string) => Math.round(Number(tk) * 100);

// Offers running right now that this customer may get (code offers are fetched separately).
async function liveOffers(c: Db, customerId: number | null, where: string, params: unknown[]) {
  return (await c.query(`
    SELECT o.*, COALESCE(u.pieces, 0)::int AS used_pieces, COALESCE(u.bills, 0)::int AS used_bills,
      COALESCE((SELECT json_agg(json_build_object('kind', t.kind, 'ref_id', t.ref_id)) FROM offer_targets t WHERE t.offer_id = o.id), '[]') AS targets
    FROM offers o
    LEFT JOIN LATERAL (SELECT sum(so.pieces) AS pieces, count(DISTINCT so.sale_id) AS bills FROM sale_offers so JOIN sales s ON s.id = so.sale_id
      WHERE so.offer_id = o.id AND s.voided_at IS NULL) u ON true
    WHERE o.stopped_at IS NULL AND current_date BETWEEN o.starts_on AND o.ends_on
      AND (o.days IS NULL OR extract(dow FROM now())::int = ANY (o.days))
      AND (o.time_from IS NULL OR localtime >= o.time_from) AND (o.time_to IS NULL OR localtime <= o.time_to)
      AND (o.audience = 'everyone'
        OR (o.audience = 'members' AND $1::bigint IS NOT NULL)
        OR (o.audience = 'customers' AND EXISTS (SELECT 1 FROM offer_audience a WHERE a.offer_id = o.id AND a.kind = 'customer' AND a.ref_id = $1))
        OR (o.audience = 'groups' AND EXISTS (SELECT 1 FROM offer_audience a JOIN customer_group_members m ON m.group_id = a.ref_id
              WHERE a.offer_id = o.id AND a.kind = 'group' AND m.customer_id = $1)))
      AND ${where}`, [customerId, ...params])).rows.map((o) => ({ ...o, id: Number(o.id), value: Number(o.value), min_bill: Number(o.min_bill), max_off: Number(o.max_off),
        targets: o.targets.map((t: { kind: string; ref_id: number }) => ({ kind: t.kind, ref_id: Number(t.ref_id) })) })) as Offer[];
}

// Product, categories (with their parents) and department of each variant, to match offer targets.
async function variantInfo(c: Db, ids: number[]) {
  const rows = (await c.query(`
    WITH RECURSIVE up AS (
      SELECT v.id AS vid, p.category_id AS cat FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1)
      UNION SELECT up.vid, c.parent_id FROM up JOIN categories c ON c.id = up.cat WHERE c.parent_id IS NOT NULL)
    SELECT v.id, v.product_id, dept_of_variant(v.id) AS dept, (SELECT array_agg(cat) FROM up WHERE up.vid = v.id) AS cats
    FROM variants v WHERE v.id = ANY($1)`, [ids])).rows;
  return new Map(rows.map((r) => [Number(r.id), { product: Number(r.product_id), dept: r.dept === null ? null : Number(r.dept), cats: (r.cats ?? []).map(Number) as number[] }]));
}

const matches = (o: { all_items: boolean; targets: Offer['targets'] }, vid: number, info: Map<number, { product: number; dept: number | null; cats: number[] }>) => {
  if (o.all_items) return true;
  const i = info.get(vid);
  return !!i && o.targets.some((t) => (t.kind === 'variant' && t.ref_id === vid) || (t.kind === 'product' && t.ref_id === i.product)
    || (t.kind === 'category' && i.cats.includes(t.ref_id)) || (t.kind === 'department' && t.ref_id === i.dept));
};

// Split `total` over lines in proportion to weights; parts add up exactly (the biggest takes the rounding).
function spread(total: number, weights: number[]) {
  const sum = weights.reduce((t, w) => t + w, 0);
  if (!sum || !total) return weights.map(() => 0);
  const parts = weights.map((w) => Math.floor(total * w / sum));
  const left = total - parts.reduce((t, p) => t + p, 0);
  parts[weights.indexOf(Math.max(...weights))] += left;
  return parts;
}

// Pieces of an offer still allowed: on this bill (per_bill) and in all (stock_limit).
const piecesLeft = (o: Offer) => Math.min(o.per_bill || Infinity, o.stock_limit ? Math.max(0, o.stock_limit - o.used_pieces) : Infinity);

// One item offer → discount per line (paisa) and pieces used.
function itemOffer(o: Offer, cart: CartLine[], hit: boolean[]) {
  const out = cart.map(() => 0);
  let left = piecesLeft(o);
  if (o.kind === 'bxgy') {
    // Pieces of all matching lines count together; the cheapest pieces are the free (or cheaper) ones.
    // The saving is then spread over those lines by value, so a return refunds what each piece really cost.
    const idx = cart.map((_, i) => i).filter((i) => hit[i] && (cart[i].per ?? 1) === 1); // "buy 2 get 1" never counts grams
    const pieces = idx.reduce((t, i) => t + cart[i].base, 0);
    const group = o.buy_qty + o.get_qty;
    if (!group || !o.get_qty) return { out, pieces: 0 };
    let free = Math.min(Math.floor(pieces / group) * o.get_qty, left);
    let saving = 0;
    for (const i of [...idx].sort((a, b) => cart[a].line / cart[a].base - cart[b].line / cart[b].base)) {
      const n = Math.min(free, cart[i].base);
      saving += Math.round(cart[i].line / cart[i].base * n * o.value / 100);
      free -= n;
    }
    const parts = spread(saving, idx.map((i) => cart[i].line));
    idx.forEach((i, k) => { out[i] = parts[k]; });
    return { out, pieces: saving ? Math.min(Math.floor(pieces / group) * o.get_qty, piecesLeft(o)) : 0 };
  }
  let used = 0;
  cart.forEach((l, i) => {
    if (!hit[i] || left <= 0) return;
    const q = l.base / (l.per ?? 1); // pieces, or kg (m, L) of an item sold by measure
    const n = Math.min(q, left);
    const each = l.line / q;
    const d = o.kind === 'pct' ? each * n * o.value / 100 : o.kind === 'amount' ? P(o.value) * n : Math.max(0, each - P(o.value)) * n;
    out[i] = Math.min(l.line, Math.round(d));
    if (out[i] > 0) { left -= n; used += n; }
  });
  return { out, pieces: used };
}

// A bill offer (or promo code) on the lines it covers, after the discounts already given on them.
function billOffer(o: Offer, cart: CartLine[], hit: boolean[], already: number[]) {
  const base = cart.reduce((t, l, i) => t + (hit[i] ? l.line - already[i] : 0), 0);
  if (base <= 0 || base < P(o.min_bill)) return { amount: 0, base };
  let amount = o.bill_pct ? Math.round(base * o.value / 100) : P(o.value);
  if (o.max_off > 0) amount = Math.min(amount, P(o.max_off));
  return { amount: Math.min(amount, base), base };
}

export async function priceCart(c: Db, cart: CartLine[], o: { customerId: number | null; code?: string | null }): Promise<Priced> {
  const hints: string[] = [];
  let customerId = o.customerId;
  const info = await variantInfo(c, [...new Set(cart.map((l) => l.variant_id))]);

  // Promo code first: a personal code tells us who the customer is.
  let codeOffer: Offer | null = null;
  let codeState: Priced['code'] = null;
  const code = o.code?.trim().toUpperCase() || '';
  if (code) {
    const bad = (message: string) => { codeState = { code, ok: false, message, customer_id: null }; };
    const personal = (await c.query('SELECT * FROM offer_codes WHERE code = $1', [code])).rows[0];
    const raw = personal ? (await c.query('SELECT * FROM offers WHERE id = $1', [personal.offer_id])).rows[0]
      : (await c.query(`SELECT * FROM offers WHERE code = $1 AND code_mode = 'shared'`, [code])).rows[0];
    const today = (await c.query('SELECT current_date::text AS d')).rows[0].d as string;
    if (!raw) bad(`No offer has the code ${code}`);
    else if (raw.stopped_at) bad(`${code} was stopped`);
    else if (personal && customerId && Number(personal.customer_id) !== customerId) bad(`${code} belongs to another customer`);
    else if (today < String(raw.starts_on.toISOString?.() ?? raw.starts_on).slice(0, 10)) bad(`${code} starts later`);
    else if (personal && today > new Date(personal.expires_on).toLocaleDateString('en-CA')) bad(`${code} expired on ${new Date(personal.expires_on).toLocaleDateString('en-GB')}`);
    else {
      if (personal) customerId = Number(personal.customer_id);
      const live = (await liveOffers(c, customerId, 'o.id = $2', [raw.id]))[0];
      if (!live) bad(customerId || raw.audience === 'everyone' ? `${code} is not valid now (dates, days or hours) or not for this customer` : `${code} needs the customer: pick them first`);
      else if (live.uses_limit && live.used_bills >= live.uses_limit) bad(`${code} has been used the most times allowed`);
      else if (personal && Number((await c.query(`SELECT count(*) AS n FROM sale_offers so JOIN sales s ON s.id = so.sale_id WHERE so.code = $1 AND s.voided_at IS NULL`, [code])).rows[0].n)) bad(`${code} was already used`);
      else if (live.per_customer && !customerId) bad(`${code} needs the customer's phone number: pick the customer first`);
      else if (live.per_customer && Number((await c.query(`SELECT count(DISTINCT so.sale_id) AS n FROM sale_offers so JOIN sales s ON s.id = so.sale_id
          WHERE so.offer_id = $1 AND s.customer_id = $2 AND s.voided_at IS NULL`, [live.id, customerId])).rows[0].n) >= live.per_customer) bad(`This customer has already used ${code}`);
      else { codeOffer = live; codeState = { code, ok: true, message: live.name, customer_id: personal ? customerId : null }; }
    }
  }

  // (1) Item offers, personal discount included: best single one per line.
  const offers = await liveOffers(c, customerId, `o.code_mode = 'none'`, []);
  const cands: { label: string; offer: Offer | null; out: number[]; pieces: number }[] = [];
  for (const of of offers.filter((x) => x.kind !== 'bill')) {
    const hit = cart.map((l) => matches(of, l.variant_id, info));
    if (!hit.some(Boolean)) continue;
    const r = itemOffer(of, cart, hit);
    if (r.out.some((x) => x > 0)) cands.push({ label: of.name, offer: of, ...r });
    if (of.kind === 'bxgy') { // "add one more" hint
      const pieces = cart.reduce((t, l, i) => t + (hit[i] ? l.base : 0), 0);
      if (pieces % (of.buy_qty + of.get_qty) === of.buy_qty) hints.push(`${of.name}: add ${of.get_qty} more to get ${of.get_qty} ${of.value >= 100 ? 'free' : `at ${of.value}% off`}`);
    }
  }
  const me = customerId ? (await c.query('SELECT personal_pct, personal_depts, personal_cap FROM customers WHERE id = $1', [customerId])).rows[0] : null;
  if (me && Number(me.personal_pct) > 0) {
    const depts = me.personal_depts?.map(Number) as number[] | null;
    let out = cart.map((l) => (depts && !depts.includes(info.get(l.variant_id)?.dept ?? -1) ? 0 : Math.round(l.line * Number(me.personal_pct) / 100)));
    if (Number(me.personal_cap) > 0) {
      const usedMonth = P((await c.query(`SELECT COALESCE(sum(so.amount), 0) AS a FROM sale_offers so JOIN sales s ON s.id = so.sale_id
        WHERE so.offer_id IS NULL AND s.customer_id = $1 AND s.voided_at IS NULL AND s.created_at >= date_trunc('month', now())`, [customerId])).rows[0].a);
      const room = Math.max(0, P(me.personal_cap) - usedMonth);
      const sum = out.reduce((t, x) => t + x, 0);
      if (sum > room) out = spread(room, out);
      if (!room) hints.push('Personal discount: this month\'s limit is used up');
    }
    if (out.some((x) => x > 0)) cands.push({ label: `Personal discount ${Number(me.personal_pct)}%`, offer: null, out, pieces: 0 });
  }
  // ponytail: best offer chosen line by line; a buy-X-get-Y that loses some lines keeps its saving on the lines it wins.
  const pick = cart.map((_, i) => cands.reduce<number>((b, x, k) => (x.out[i] > (b < 0 ? 0 : cands[b].out[i]) ? k : b), -1));
  const itemDisc = cart.map((_, i) => (pick[i] < 0 ? 0 : cands[pick[i]].out[i]));
  const labels = cart.map((_, i) => (pick[i] < 0 ? '' : cands[pick[i]].label));
  const itemApplied: Applied[] = cands.map((x, k) => {
    const amount = cart.reduce((t, _, i) => t + (pick[i] === k ? x.out[i] : 0), 0);
    const pieces = x.offer?.kind === 'bxgy' ? (amount ? x.pieces : 0) : cart.reduce((t, l, i) => t + (pick[i] === k ? l.base : 0), 0);
    return { offer_id: x.offer?.id ?? null, label: x.label, code: null, amount, pieces };
  }).filter((a) => a.amount > 0);

  // (2) Best automatic bill offer.
  let best: { o: Offer; amount: number; hit: boolean[] } | null = null;
  for (const of of offers.filter((x) => x.kind === 'bill')) {
    const hit = cart.map((l) => matches(of, l.variant_id, info));
    const r = billOffer(of, cart, hit, itemDisc);
    if (r.amount > (best?.amount ?? 0)) best = { o: of, amount: r.amount, hit };
    else if (!r.amount && r.base > 0 && P(of.min_bill) - r.base <= P(of.min_bill) * 0.3) hints.push(`${of.name}: buy ${fmtMoney((P(of.min_bill) - r.base) / 100)} more`);
  }

  const result = (item: number[], itemLabels: string[], applied: Applied[], bills: { o: Offer; amount: number; hit: boolean[]; code: string | null }[]): Priced => {
    const lines = cart.map((_, i) => ({ discount: item[i], label: itemLabels[i] }));
    for (const b of bills) {
      const parts = spread(b.amount, cart.map((l, i) => (b.hit[i] ? l.line - lines[i].discount : 0)));
      parts.forEach((p, i) => { lines[i].discount += p; if (p && !lines[i].label) lines[i].label = b.o.name; });
      applied.push({ offer_id: b.o.id, label: b.o.name, code: b.code, amount: b.amount, pieces: 0 });
    }
    return { lines, applied, total: applied.reduce((t, a) => t + a.amount, 0), hints, code: codeState };
  };
  const auto = () => result(itemDisc, labels, [...itemApplied], best ? [{ ...best, code: null }] : []);
  if (!codeOffer) return auto();

  // (3) The promo code.
  const co: Offer = codeOffer;
  const chit = cart.map((l) => matches(co, l.variant_id, info));
  const withCode = (item: number[]) => {
    if (co.kind !== 'bill') { const r = itemOffer(co, cart, chit); return { amount: r.out.reduce((t, x) => t + x, 0), out: r.out }; }
    return { amount: billOffer(co, cart, chit, item).amount, out: null as number[] | null };
  };
  const setCode = (ok: boolean, message: string) => { codeState = { ...(codeState as NonNullable<Priced['code']>), ok, message }; };
  if (co.combine) {
    const r = withCode(itemDisc);
    if (!r.amount) { setCode(false, `${code}: the bill does not qualify (minimum ${fmtMoney(Number(co.min_bill))} on the items it covers)`); return auto(); }
    if (r.out) { // an item-type code on top: added per line
      const item = itemDisc.map((d, i) => Math.min(cart[i].line, d + r.out![i]));
      return result(item, labels.map((l, i) => (r.out![i] ? co.name : l)), [...itemApplied, { offer_id: co.id, label: co.name, code, amount: r.amount, pieces: 0 }], best ? [{ ...best, code: null }] : []);
    }
    return result(itemDisc, labels, [...itemApplied], [...(best ? [{ ...best, code: null }] : []), { o: co, amount: r.amount, hit: chit, code }]);
  }
  const plain = cart.map(() => 0);
  const r = withCode(plain);
  const autoTotal = itemDisc.reduce((t, x) => t + x, 0) + (best?.amount ?? 0);
  if (!r.amount) { setCode(false, `${code}: the bill does not qualify (minimum ${fmtMoney(Number(co.min_bill))} on the items it covers)`); return auto(); }
  if (r.amount <= autoTotal) { setCode(false, `${code} saves less than the offers already on this bill, so it is not used`); return auto(); }
  if (r.out) return result(r.out, r.out.map((x) => (x ? co.name : '')), [{ offer_id: co.id, label: co.name, code, amount: r.amount, pieces: 0 }], []);
  return result(plain, cart.map(() => ''), [], [{ o: co, amount: r.amount, hit: chit, code }]);
}


/** Shelf price of each line for labels: the best item offer anyone gets all day today (no codes, members, days or hours).
 *  Returns the discount in paisa and the last day of that offer. */
export async function shelfOffers(c: Db, cart: CartLine[]) {
  if (!cart.length) return [];
  const offers = await liveOffers(c, null, `o.code_mode = 'none' AND o.kind IN ('pct', 'amount', 'price') AND o.days IS NULL AND o.time_from IS NULL AND o.time_to IS NULL`, []);
  const info = offers.length ? await variantInfo(c, [...new Set(cart.map((l) => l.variant_id))]) : new Map();
  return cart.map((l) => {
    let best = { discount: 0, until: null as string | null };
    for (const o of offers) {
      if (!matches(o, l.variant_id, info)) continue;
      const d = itemOffer(o, [l], [true]).out[0];
      if (d > best.discount) best = { discount: d, until: String((o as unknown as { ends_on: string }).ends_on) };
    }
    return best;
  });
}
