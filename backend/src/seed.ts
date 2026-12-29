import { rebuildBooks } from './accounting/postings.js';
// Sample shop: a Dhaka superstore with grocery, phones, clothes and shoes, 30 days of deliveries and 14 days of sales.
// Everything goes through the real API, so the sample data obeys the same rules as data typed in by hand.
import type { AddressInfo } from 'node:net';
import { app } from './app.js';
import { pool } from './core/db.js';

let base = '';
let who = 'Owner'; // goes on documents as "prepared by"
async function post<T = any>(path: string, body: unknown): Promise<T> {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-name': who }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${(await r.text())}`);
  return r.status === 204 ? (null as T) : r.json();
}

// Deterministic random numbers so every reset gives the same shop.
let seedN = 20261218;
const rnd = () => ((seedN = (seedN * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
const between = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));

// EAN-13 with the Bangladesh prefix 894 and a correct check digit.
let ean = 100000;
function barcode() {
  const d = `894${String(++ean).padStart(9, '0')}`;
  const sum = [...d].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
  return d + ((10 - (sum % 10)) % 10);
}

const CATS: [string, string, string | null][] = [ // name, code, parent code
  ['Grocery', 'GRC', null], ['Beverages', 'BEV', 'GRC'], ['Soft Drinks', 'SFT', 'BEV'], ['Drinking Water', 'WTR', 'BEV'],
  ['Snacks', 'CHP', 'GRC'], ['Cooking Essentials', 'ESS', 'GRC'], ['Edible Oil', 'OIL', 'ESS'], ['Rice', 'RIC', 'ESS'],
  ['Electronics', 'ELC', null], ['Mobile Phones', 'MOB', 'ELC'], ['Smartphones', 'SPH', 'MOB'],
  ['Accessories', 'ACC', 'ELC'], ['Chargers', 'CHG', 'ACC'], ['Earphones', 'EAR', 'ACC'],
  ['Fashion', 'FSH', null], ['Men', 'MEN', 'FSH'], ['T-Shirts', 'TSH', 'MEN'], ['Panjabi', 'PNJ', 'MEN'],
  ['Women', 'WMN', 'FSH'], ['Kurti', 'KRT', 'WMN'],
  ['Footwear', 'FTW', null], ['Men\'s Shoes', 'MSH', 'FTW'], ['Sneakers', 'SNKR', 'MSH'], ['Formal Shoes', 'FRM', 'MSH'],
  ['Fresh Food', 'FRS', 'GRC'],
];

const ATTRS: [string, string[]][] = [
  ['RAM', ['4 GB', '6 GB', '8 GB']],
  ['Storage', ['128 GB', '256 GB']],
  ['Color', ['Black', 'White', 'Navy', 'Maroon', 'Blue', 'Red', 'Gray', 'Brown', 'Gold']],
  ['Size', ['S', 'M', 'L', 'XL', '40', '41', '42', '43', '44']],
  ['Volume', ['250 ml', '500 ml', '1 L', '1.5 L', '2 L', '5 L']],
  ['Weight', ['150 g', '300 g', '1 kg', '5 kg']],
];
const COLOR_CODES: Record<string, string> = { Black: 'BLK', White: 'WHT', Navy: 'NVY', Maroon: 'MRN', Blue: 'BLU', Red: 'RED', Gray: 'GRY', Brown: 'BRN', Gold: 'GLD' };

const UNITS: [string, string][] = [['Piece', 'PCS'], ['Bottle', 'BTL'], ['Carton', 'CTN'], ['Packet', 'PKT'], ['Box', 'BOX'], ['Bag', 'BAG'], ['Pair', 'PR']];

const SUPPLIERS: [string, string, string][] = [
  ['Rahim Traders', '01711-201455', 'Moulvibazar, Dhaka'],
  ['Karim Enterprise', '01819-334210', 'Kawran Bazar, Dhaka'],
  ['Mobile Zone Wholesale', '01922-781300', 'Bashundhara City, Panthapath'],
  ['Dhaka Fashion House', '01611-450782', 'Islampur, Old Dhaka'],
  ['Step Footwear Supply', '01556-902114', 'Bangshal, Dhaka'],
];

type V = { vals: string[]; cost: number; price: number; packs?: [string, number, number][] };
type P = { cat: string; name: string; model: string; unit: string; supplier: number; reorder: number; stock: [number, number]; variants: V[] };

// Each variant: options, cost per piece, price per piece, packs [unit, pieces, pack price].
const grid = (colors: string[], sizes: string[], cost: number, price: number): V[] =>
  colors.flatMap((c) => sizes.map((s) => ({ vals: [c, s], cost, price })));

const PRODUCTS: P[] = [
  { cat: 'SFT', name: 'Coca-Cola', model: 'COKE', unit: 'Bottle', supplier: 0, reorder: 48, stock: [6, 10], variants: [
    { vals: ['250 ml'], cost: 21, price: 25, packs: [['Carton', 24, 570]] },
    { vals: ['500 ml'], cost: 34, price: 40, packs: [['Carton', 24, 900]] },
    { vals: ['1 L'], cost: 60, price: 70, packs: [['Carton', 12, 800]] },
    { vals: ['2 L'], cost: 105, price: 120, packs: [['Carton', 6, 690]] }] },
  { cat: 'SFT', name: 'Sprite', model: 'SPRITE', unit: 'Bottle', supplier: 0, reorder: 48, stock: [4, 6], variants: [
    { vals: ['250 ml'], cost: 21, price: 25, packs: [['Carton', 24, 570]] },
    { vals: ['500 ml'], cost: 34, price: 40, packs: [['Carton', 24, 900]] }] },
  { cat: 'SFT', name: 'Mojo', model: 'MOJO', unit: 'Bottle', supplier: 0, reorder: 48, stock: [2, 4], variants: [
    { vals: ['250 ml'], cost: 17, price: 20, packs: [['Carton', 24, 450]] },
    { vals: ['500 ml'], cost: 29, price: 35, packs: [['Carton', 24, 800]] }] },
  { cat: 'WTR', name: 'Mum Drinking Water', model: 'MUM', unit: 'Bottle', supplier: 0, reorder: 24, stock: [5, 8], variants: [
    { vals: ['500 ml'], cost: 13, price: 18, packs: [['Carton', 24, 400]] },
    { vals: ['1.5 L'], cost: 24, price: 30, packs: [['Carton', 12, 340]] }] },
  { cat: 'WTR', name: 'Fresh Drinking Water', model: 'FRESH', unit: 'Bottle', supplier: 0, reorder: 24, stock: [3, 5], variants: [
    { vals: ['500 ml'], cost: 12, price: 15, packs: [['Carton', 24, 340]] }] },
  { cat: 'CHP', name: 'Ruchi Chanachur', model: 'RUCHI', unit: 'Packet', supplier: 1, reorder: 10, stock: [30, 50], variants: [
    { vals: ['150 g'], cost: 32, price: 40 }, { vals: ['300 g'], cost: 60, price: 75 }] },
  { cat: 'CHP', name: 'Bombay Potato Chips', model: 'BPC', unit: 'Packet', supplier: 1, reorder: 24, stock: [4, 6], variants: [
    { vals: [], cost: 17, price: 20, packs: [['Box', 12, 230]] }] },
  { cat: 'OIL', name: 'Teer Soybean Oil', model: 'TEER', unit: 'Bottle', supplier: 1, reorder: 12, stock: [2, 3], variants: [
    { vals: ['1 L'], cost: 170, price: 185, packs: [['Carton', 12, 2190]] },
    { vals: ['2 L'], cost: 335, price: 365, packs: [['Carton', 6, 2160]] },
    { vals: ['5 L'], cost: 820, price: 890 }] },
  { cat: 'OIL', name: 'Rupchanda Soybean Oil', model: 'RUPCH', unit: 'Bottle', supplier: 1, reorder: 6, stock: [10, 20], variants: [
    { vals: ['1 L'], cost: 172, price: 187 }, { vals: ['5 L'], cost: 825, price: 895 }] },
  { cat: 'RIC', name: 'Chashi Chinigura Rice', model: 'CHASHI', unit: 'Packet', supplier: 1, reorder: 10, stock: [25, 40], variants: [
    { vals: ['1 kg'], cost: 140, price: 160 }] },
  { cat: 'RIC', name: 'Miniket Rice', model: 'MINIKET', unit: 'Bag', supplier: 1, reorder: 5, stock: [15, 25], variants: [
    { vals: ['5 kg'], cost: 380, price: 420 }] },
  { cat: 'SPH', name: 'Samsung Galaxy A16', model: 'A16', unit: 'Piece', supplier: 2, reorder: 2, stock: [3, 6], variants: [
    { vals: ['6 GB', '128 GB', 'Black'], cost: 20500, price: 22999 }, { vals: ['6 GB', '128 GB', 'Gray'], cost: 20500, price: 22999 },
    { vals: ['8 GB', '256 GB', 'Black'], cost: 24500, price: 26999 }] },
  { cat: 'SPH', name: 'Xiaomi Redmi 14C', model: 'R14C', unit: 'Piece', supplier: 2, reorder: 2, stock: [2, 6], variants: [
    { vals: ['4 GB', '128 GB', 'Black'], cost: 13200, price: 14999 }, { vals: ['4 GB', '128 GB', 'Blue'], cost: 13200, price: 14999 },
    { vals: ['6 GB', '128 GB', 'Black'], cost: 14600, price: 16499 }] },
  { cat: 'SPH', name: 'realme C75', model: 'C75', unit: 'Piece', supplier: 2, reorder: 2, stock: [2, 4], variants: [
    { vals: ['8 GB', '128 GB', 'Black'], cost: 18200, price: 19999 }, { vals: ['8 GB', '128 GB', 'Gold'], cost: 18200, price: 19999 }] },
  { cat: 'CHG', name: 'Anker 20W USB-C Charger', model: 'ANK20W', unit: 'Piece', supplier: 2, reorder: 5, stock: [10, 15], variants: [
    { vals: [], cost: 1150, price: 1450 }] },
  { cat: 'CHG', name: 'Xiaomi 33W Charger', model: 'MI33W', unit: 'Piece', supplier: 2, reorder: 5, stock: [6, 12], variants: [
    { vals: [], cost: 1250, price: 1590 }] },
  { cat: 'EAR', name: 'QCY T13 ANC Earbuds', model: 'QCYT13', unit: 'Piece', supplier: 2, reorder: 3, stock: [5, 10], variants: [
    { vals: ['Black'], cost: 1350, price: 1690 }, { vals: ['White'], cost: 1350, price: 1690 }] },
  { cat: 'EAR', name: 'Oraimo FreePods 4', model: 'OFP4', unit: 'Piece', supplier: 2, reorder: 3, stock: [3, 6], variants: [
    { vals: ['Black'], cost: 2350, price: 2790 }] },
  { cat: 'TSH', name: 'Basic Crew T-Shirt', model: 'CREW', unit: 'Piece', supplier: 3, reorder: 3, stock: [6, 12],
    variants: grid(['Black', 'White', 'Navy'], ['M', 'L', 'XL'], 280, 450) },
  { cat: 'TSH', name: 'Pique Polo Shirt', model: 'POLO', unit: 'Piece', supplier: 3, reorder: 3, stock: [4, 8],
    variants: grid(['Navy', 'Maroon'], ['M', 'L', 'XL'], 480, 850) },
  { cat: 'PNJ', name: 'Cotton Panjabi', model: 'CPNJ', unit: 'Piece', supplier: 3, reorder: 2, stock: [3, 6],
    variants: grid(['White', 'Maroon'], ['40', '42', '44'], 1450, 2450) },
  { cat: 'KRT', name: 'Printed Kurti', model: 'PKURTI', unit: 'Piece', supplier: 3, reorder: 2, stock: [1, 6],
    variants: grid(['Blue', 'Red'], ['S', 'M', 'L'], 720, 1250) },
  { cat: 'SNKR', name: 'Apex Runner Sneaker', model: 'AR01', unit: 'Pair', supplier: 4, reorder: 2, stock: [2, 5],
    variants: grid(['White', 'Black'], ['40', '41', '42', '43'], 2300, 3490) },
  { cat: 'FRM', name: 'Leather Loafer', model: 'LF02', unit: 'Pair', supplier: 4, reorder: 2, stock: [2, 4],
    variants: grid(['Brown', 'Black'], ['40', '41', '42', '43'], 1900, 2999) },
];

const atDay = (daysAgo: number, hour: number) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, between(0, 59), between(0, 59), 0);
  return d > new Date() ? new Date(Date.now() - between(1, 60) * 60000) : d;
};

export async function seed() {
  const server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}/api`;
  try {
    await post('/settings', { name: 'Nobo Bazar Superstore', address: '12 Satmasjid Road, Dhanmondi, Dhaka-1209', phone: '01700-112233',
      vat_percent: 0, receipt_footer: 'Prices include VAT. Exchange within 7 days with this receipt.' });

    const cat: Record<string, number> = {};
    for (const [name, code, parent] of CATS) cat[code] = (await post('/categories', { name, code, parent_id: parent ? cat[parent] : null })).id;

    const val: Record<string, number> = {};
    for (const [i, [name, values]] of ATTRS.entries()) {
      const a = await post('/attributes', { name, position: i + 1 });
      for (const v of values) val[v] = (await post(`/attributes/${a.id}/values`, { value: v, code: COLOR_CODES[v] ?? v.replace(/[^A-Za-z0-9]/g, '') })).id;
    }
    const unit: Record<string, number> = {};
    for (const [name, code] of UNITS) unit[name] = (await post('/units', { name, code })).id;
    const sup: number[] = [];
    for (const [name, phone, address] of SUPPLIERS) sup.push((await post('/suppliers', { name, phone, address })).id);

    // Food and drinks track batches and expiry (shelf life in days, warning days). Ruchi Chanachur is switched on
    // at the end, to show what happens to stock already on the shelf ("expiry unknown").
    const SHELF: Record<string, [number, number]> = { SFT: [180, 30], WTR: [365, 30], CHP: [75, 15], OIL: [365, 60], RIC: [300, 60] };
    for (const p of PRODUCTS) {
      const life = p.model !== 'RUCHI' ? SHELF[p.cat] : undefined;
      await post('/products', { category_id: cat[p.cat], name: p.name, model_code: p.model, supplier_id: sup[p.supplier],
        track_batch: !!life, expiry_warn_days: life?.[1] ?? 30, variants: p.variants.map((v) => ({
        value_ids: v.vals.map((x) => val[x]), cost_price: v.cost,
        units: [{ unit_id: unit[p.unit], quantity: 1, selling_price: v.price, barcode: p.unit !== 'Piece' && p.unit !== 'Pair' ? barcode() : undefined },
          ...(v.packs ?? []).map(([u, q, price]) => ({ unit_id: unit[u], quantity: q, selling_price: price, barcode: barcode() }))],
      })) });
    }

    // All variants with their units, keyed by product name for the delivery step.
    const all = (await (await fetch(`${base}/variants?all=1`)).json()) as any[];
    const setReorder = (sku: string, n: number) => post(`/variants/${all.find((v) => v.sku === sku).id}`, { reorder_level: n });

    // Order from a supplier two days before `day`, receive on `day`. Now and then a carton is missing or arrives crushed.
    let challan = 4100;
    const orderAndReceive = async (si: number, lines: { variant_unit_id: number; quantity: number; unit_price: number }[], day: number, last: boolean) => {
      const po = await post('/purchase-orders', { supplier_id: sup[si], lines, send: true, expected_date: atDay(day, 9).toISOString().slice(0, 10) });
      let short = false;
      const got: any[] = po.lines.map((l: any) => {
        const r = rnd();
        if (l.quantity > 2 && r < 0.08) { short = true; return { po_line_id: l.id, accepted: l.quantity - 1, rejected: 0 }; }
        if (l.quantity > 2 && r < 0.14) { short = true; return { po_line_id: l.id, accepted: l.quantity - 1, rejected: 1, reject_reason: 'Crushed / broken' }; }
        return { po_line_id: l.id, accepted: l.quantity };
      });
      // Expiry printed on each tracked item; a bigger delivery sometimes holds two batches with different dates.
      for (const g of got) {
        const v = all.find((x) => x.id === po.lines.find((l: any) => l.id === g.po_line_id).variant_id);
        const life = v.track_batch && SHELF[PRODUCTS.find((p) => p.name === v.product_name)!.cat]?.[0];
        if (!life || !g.accepted) continue;
        const exp = (d: number) => new Date(Date.now() + (life - day + d) * 86400000).toLocaleDateString('en-CA');
        const lot = () => `L${between(10000, 99999)}`;
        g.batches = g.accepted >= 4 && rnd() < 0.3
          ? [{ batch_no: lot(), expiry: exp(-between(20, 40)), quantity: 1 }, { batch_no: lot(), expiry: exp(-between(0, 10)), quantity: g.accepted - 1 }]
          : [{ batch_no: lot(), expiry: exp(-between(0, 15)), quantity: g.accepted }];
      }
      const g = await post(`/purchase-orders/${po.id}/receive`, { challan_no: `CH-${challan += between(3, 40)}`, lines: got });
      if (short && !last) await post(`/purchase-orders/${po.id}/close`, { reason: 'Supplier was out of stock; rest not coming' });
      await pool.query(`UPDATE purchase_orders SET created_at = $2, sent_at = $2 WHERE id = $1`, [po.id, atDay(day + 2, 11)]);
      await pool.query(`UPDATE purchase_orders SET closed_at = $2 WHERE id = $1 AND closed_at IS NOT NULL`, [po.id, atDay(day, 12)]);
      await pool.query('UPDATE receipts SET created_at = $2 WHERE id = $1', [g.receipt.id, atDay(day, 9)]);
    };
    const bigUnit = (v: any) => v.units[v.units.length - 1];
    const orderLine = (v: any, qty: number) => ({ variant_unit_id: bigUnit(v).id, quantity: qty, unit_price: +(v.cost_price * bigUnit(v).quantity).toFixed(2) });

    // The owner's money that started the shop, and the cash drawer opened for business.
    const accounts = (await (await fetch(`${base}/accounts?kind=money`)).json()) as any[];
    const acc = (name: string) => accounts.find((a) => a.name === name).id;
    const capital = await post('/owner', { kind: 'in', account_id: acc('Bank account'), amount: 2500000, note: 'Capital to start the shop' });
    await pool.query('UPDATE owner_entries SET created_at = $2 WHERE id = $1', [capital.id, atDay(31, 10)]);
    const firstDrawer = await post('/drawer/open', { counted: 0 });
    // Loyalty points on: Tk 150 = 1 point, half points on thin-margin grocery.
    const depts = (await (await fetch(`${base}/departments`)).json()) as { id: number; name: string }[];
    await post('/points/settings', { on: true, spend: 150, value: 1, min: 100, months: 12,
      departments: depts.map((d) => ({ id: d.id, points_rate: /grocer/i.test(d.name) ? 0.5 : 1 })) });
    // Kisti on for phones and gadgets: 30% down, 3–12 months.
    await post('/kisti/settings', { on: true, min_down_pct: 30, plans: [{ months: 3, charge: 0 }, { months: 6, charge: 5 }, { months: 9, charge: 8 }, { months: 12, charge: 10 }],
      guarantor_months: 6, nid_required: true, departments: depts.map((d) => ({ id: d.id, kisti_allowed: /electronic/i.test(d.name) })) });
    const customers = [] as any[];
    for (const [name, phone, grp, limit] of [['Rahim Store', '01711-223344', 'Wholesale', 50000], ['Hotel Shapla', '01819-556677', 'Wholesale', 30000],
      ['Karim Uddin', '01912-345678', 'Regular', 8000], ['Nasrin Akter', '01556-789012', 'Regular', 5000], ['Babul Mia', '01620-111222', 'Regular', 2000]] as const)
      customers.push({ ...(await post('/customers', { name, phone, grp, credit_limit: limit, address: 'Dhanmondi, Dhaka' })), owes: 0 });

    // Opening stock 30 days ago: big items by the carton, the rest by the piece.
    for (const [si] of SUPPLIERS.entries())
      await orderAndReceive(si, PRODUCTS.filter((p) => p.supplier === si)
        .flatMap((p) => all.filter((v) => v.product_name === p.name).map((v) => orderLine(v, between(...p.stock)))), 30, false);
    for (const p of PRODUCTS) for (const v of all.filter((x) => x.product_name === p.name)) await setReorder(v.sku, p.reorder);

    // 14 days of sales; grocery sells most, phones rarely.
    // Grocery (has a barcode) sells daily; clothes, shoes and accessories now and then; phones a few a week.
    const weighted = all.flatMap((v) => Array(v.units[0].barcode ? 6 : v.units[0].selling_price < 5000 ? 1 : 0).fill(v));
    const phones = all.filter((v) => v.units[0].selling_price >= 5000);
    const stock = new Map(all.map((v) => [v.id, 0]));
    const live = async () => { for (const v of (await (await fetch(`${base}/variants?all=1`)).json()) as any[]) stock.set(v.id, v.stock_quantity); };
    await live();

    for (let day = 13; day >= 0; day--) {
      who = 'Owner';
      if (day === 11 || day === 7 || day === 3) { // twice-a-week restock: each supplier refills what is at or below its reorder level
        await live();
        for (const [si] of SUPPLIERS.entries()) {
          const lines = PRODUCTS.filter((p) => p.supplier === si).flatMap((p) => all
            .filter((v) => v.product_name === p.name && stock.get(v.id)! <= p.reorder && rnd() < 0.8)
            .map((v) => orderLine(v, between(...p.stock))));
          if (lines.length) await orderAndReceive(si, lines, day, day === 3);
        }
        await live();
      }
      const count = day === 0 ? between(10, 16) : between(18, 30);
      for (let i = 0; i < count; i++) {
        who = pick(['Sumi', 'Sumi', 'Rakib']);
        const lines: { variant_unit_id: number; quantity: number }[] = [];
        for (let n = between(1, 4); n > 0; n--) {
          const v = rnd() < 0.015 ? pick(phones) : pick(weighted);
          const u = v.units.length > 1 && rnd() < 0.12 ? v.units[1] : v.units[0];
          const qty = u.quantity === 1 && u.selling_price < 200 ? between(1, 4) : 1;
          if (lines.some((l) => l.variant_unit_id === u.id) || stock.get(v.id)! < qty * u.quantity) continue;
          stock.set(v.id, stock.get(v.id)! - qty * u.quantity);
          lines.push({ variant_unit_id: u.id, quantity: qty });
        }
        if (!lines.length) continue;
        const subtotal = lines.reduce((s, l) => s + l.quantity * all.flatMap((v) => v.units).find((u) => u.id === l.variant_unit_id).selling_price, 0);
        const discount = subtotal > 10000 ? 500 : subtotal > 2000 && rnd() < 0.3 ? Math.round(subtotal * 0.05) : 0;
        const r = rnd();
        const method = subtotal > 10000 ? (r < 0.5 ? 'Card' : 'Mobile') : r < 0.65 ? 'Cash' : r < 0.9 ? 'Mobile' : 'Card';
        const due = subtotal - discount;
        const cash = method === 'Cash' ? pick([due, Math.ceil(due / 100) * 100, Math.ceil(due / 500) * 500, Math.ceil(due / 1000) * 1000]) : undefined;
        // Now and then a regular customer buys on credit (baki), within their limit.
        const cu = day > 0 && subtotal < 6000 && rnd() < 0.07 ? pick(customers.slice(0, 4)) : null;
        const credit = cu && cu.owes + due <= cu.credit_limit ? cu : null;
        if (credit) credit.owes += due;
        const sale = credit
          ? await post('/sales', { lines, discount, payment_method: 'Cash', cash_received: 0, customer_id: credit.id, on_credit: due })
          : await post('/sales', { lines, discount, payment_method: method, cash_received: cash });
        await pool.query('UPDATE sales SET created_at = $2 WHERE id = $1', [sale.id, atDay(day, between(9, 21))]);
        if (rnd() < 0.02) { await post(`/sales/${sale.id}/void`, {}); await live(); }
      }
    }
    // Sale numbers follow time order, like a real till.
    await pool.query(`UPDATE sales SET created_at = x.t FROM (SELECT id, created_at AS t, row_number() OVER (ORDER BY id) AS rn FROM sales) a
      JOIN (SELECT created_at AS t, row_number() OVER (ORDER BY created_at) AS rn FROM sales) x ON x.rn = a.rn WHERE sales.id = a.id`);
    // Orders still waiting: drinks ordered yesterday (due tomorrow), and a draft for clothes not sent yet.
    who = 'Owner';
    const sugg = (await (await fetch(`${base}/purchase-orders/suggest`)).json()) as any[];
    for (const [si, send] of [[0, true], [3, false]] as const) {
      const lines = sugg.filter((x) => x.supplier_id === sup[si]).map((x) => ({ variant_unit_id: x.variant_unit_id, quantity: x.quantity, unit_price: x.unit_price }));
      if (!lines.length) continue;
      const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const po = await post('/purchase-orders', { supplier_id: sup[si], lines, send, expected_date: tomorrow, note: send ? 'Please deliver before 10 am' : '' });
      if (send) await post('/supplier-payments', { supplier_id: sup[si], amount: 3000, method: 'mobile', reference: `bKash ${between(10000000, 99999999)}`,
        po_id: po.id, note: 'Advance asked for before delivery' });
      await pool.query('UPDATE purchase_orders SET created_at = now() - interval \'20 hours\', sent_at = CASE WHEN sent_at IS NULL THEN NULL ELSE now() - interval \'20 hours\' END WHERE id = $1', [po.id]);
    }

    who = 'Sumi';
    await live();
    // A few returns, brought back today: wrong sizes swapped for another size, and refunds.
    const cands = (await pool.query(`SELECT l.id, l.sale_id, l.variant_id, v.product_id, s.created_at FROM sale_lines l
      JOIN sales s ON s.id = l.sale_id JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
      JOIN categories c ON c.id = p.category_id
      WHERE c.code IN ('TSH', 'PNJ', 'KRT', 'SNKR', 'FRM') AND s.voided_at IS NULL AND s.created_at < now() - interval '1 day' ORDER BY s.id DESC`)).rows;
    for (const [i, l] of cands.filter((_, k) => k % 6 === 2).slice(0, 5).entries()) {
      const swap = all.find((v) => v.product_id === l.product_id && v.id !== l.variant_id && stock.get(v.id)! > 0);
      if (i % 2 === 0 && swap) stock.set(swap.id, stock.get(swap.id)! - 1);
      const exchange = i % 2 === 0 && swap ? { payment_method: 'Mobile', lines: [{ variant_unit_id: swap.units[0].id, quantity: 1 }] } : undefined;
      const r = await post('/returns', { sale_id: l.sale_id, lines: [{ sale_line_id: l.id, quantity: 1 }],
        reason: exchange ? 'Wrong size' : pick(['Did not fit', 'Changed mind', 'Colour not as expected']), refund_method: 'Cash', exchange });
    }
    await pool.query(`UPDATE sales SET voided_at = created_at + interval '3 minutes' WHERE voided_at IS NOT NULL`);

    // Supplier bills arrive the day after each delivery (except the newest ones); older ones are paid,
    // recent ones part paid or still open. One bill has a transport charge the order did not show.
    who = 'Owner';
    const iso = (d: Date) => d.toLocaleDateString('en-CA');
    const recs = (await pool.query('SELECT id, supplier_id, created_at FROM receipts WHERE voided_at IS NULL AND supplier_id IS NOT NULL ORDER BY id')).rows;
    let ref = 7700;
    for (const [k, r] of recs.entries()) {
      const age = Math.round((Date.now() - new Date(r.created_at).getTime()) / 86400000);
      if (age < 5) continue; // the latest deliveries: their bills have not come yet
      const value = ((await (await fetch(`${base}/suppliers/${r.supplier_id}/unbilled`)).json()) as any[]).find((x) => x.id === r.id).value;
      const extra = k === 7 ? 120 : 0;
      const billDay = new Date(r.created_at.getTime() + 86400000);
      const due = new Date(billDay.getTime() + (age > 20 ? 15 : 5) * 86400000);
      const bill = await post('/supplier-bills', { supplier_id: r.supplier_id, supplier_ref: `INV-${ref += between(5, 60)}`, bill_date: iso(billDay), due_date: iso(due),
        amount: +(value + extra).toFixed(2), receipt_ids: [r.id], confirm_diff: extra > 0, note: extra ? 'Transport charge added, agreed by phone' : '' });
      await pool.query('UPDATE supplier_bills SET created_at = $2 WHERE id = $1', [bill.id, billDay]);
      const share = age > 9 ? 1 : age > 4 && rnd() < 0.6 ? 0.5 : 0;
      if (!share) continue;
      // The owner's capital is in the bank. Pay stock bills from there throughout the sample month.
      const pay = await post('/supplier-payments', { supplier_id: r.supplier_id, amount: Math.round((value + extra) * share), method: 'bank',
        account_id: acc('Bank account'), reference: `City Bank TT ${bill.bill_no}` });
      await pool.query('UPDATE supplier_payments SET created_at = $2 WHERE id = $1', [pay.id, new Date(Math.min(Date.now(), billDay.getTime() + 3 * 86400000))]);
    }
    // Two bottles of soybean oil found leaking on the shelf go back to the supplier.
    await live();
    const oil = all.find((v) => v.product_name === 'Teer Soybean Oil' && stock.get(v.id)! >= 2) ?? all.find((v) => v.units[0].barcode && stock.get(v.id)! >= 2);
    if (oil) await post('/supplier-returns', { supplier_id: oil.supplier_id, reason: 'Damaged / leaking', note: 'Found on the shelf',
      lines: [{ variant_unit_id: oil.units[0].id, quantity: 2, unit_price: +oil.cost_price.toFixed(2) }] });

    // Sold by weight (weighing scale): loose rice by the kg, fish with a tray, sweets by the kg or by the piece.
    const unitList = (await (await fetch(`${base}/units`)).json()) as any[];
    const U = (code: string) => unitList.find((u) => u.code === code)!.id;
    const loose = [
      { name: 'Loose Chinigura Rice', model: 'LCHINI', code: '101', cost: 0.13, price: 160, extra: { min_qty: 50, quick_qty: [250, 500, 1000], confirm_qty: 25000 }, sack: [25000, 3300] },
      { name: 'Rui Fish', model: 'RUI', code: '201', cost: 0.30, price: 380, extra: { tare: 20, min_qty: 200, confirm_qty: 8000, shelf_hours: 12 }, sack: [10000, 3000] },
      { name: 'Rasgulla', model: 'RASG', code: '301', cost: 0.2, price: 320, extra: { min_qty: 100, quick_qty: [500, 1000], shelf_hours: 48 }, sack: [5000, 1000], piece: [40, 15] },
    ];
    for (const l of loose) {
      const p = await post('/products', { category_id: cat.FRS, name: l.name, model_code: l.model, supplier_id: sup[0], measure_unit_id: U('KG'), ...l.extra,
        variants: [{ cost_price: l.cost, scale_code: l.code, units: [{ unit_id: U('G'), quantity: 1, selling_price: l.price },
          { unit_id: unit.Bag, quantity: l.sack[0], selling_price: l.price * l.sack[0] / 1000 },
          ...(l.piece ? [{ unit_id: unit.Piece, quantity: l.piece[0], selling_price: l.piece[1] }] : [])] }] });
      const v = ((await (await fetch(`${base}/variants?all=1&q=${encodeURIComponent(l.name)}`)).json()) as any[]).find((x) => x.product_id === p.id);
      all.push(v);
      await orderAndReceive(0, [{ variant_unit_id: v.units.find((u: any) => u.quantity === l.sack[0]).id, quantity: 2, unit_price: l.sack[1] }], 3, true);
    }

    // Expiry examples. Chanachur switches tracking on today: its shelf stock becomes "expiry unknown".
    const ruchi = all.find((v) => v.product_name === 'Ruchi Chanachur');
    await post(`/products/${ruchi.product_id}`, { track_batch: true, expiry_warn_days: 15 });
    // One small batch already past its date and one close to it (sample data only: dates are set directly).
    await pool.query(`UPDATE batches SET expiry_date = current_date - 3 WHERE id = (
      SELECT b.id FROM batches b JOIN variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id
      WHERE b.quantity > 0 AND p.model_code = 'BPC' AND b.expiry_date IS NOT NULL ORDER BY b.quantity, b.expiry_date LIMIT 1)`);
    await pool.query(`UPDATE batches SET expiry_date = current_date + 9 WHERE id = (
      SELECT b.id FROM batches b JOIN variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id
      WHERE b.quantity > 0 AND p.model_code = 'MUM' AND b.expiry_date IS NOT NULL ORDER BY b.expiry_date LIMIT 1)`);
    // Chips cost went up from the market: bought 2 boxes at the new price and raised the selling price.
    const chips = all.find((v) => v.product_name === 'Bombay Potato Chips');
    const box = chips.units[chips.units.length - 1];
    const newEach = Math.round(chips.cost_price * 1.25);
    await post('/quick-purchases', { supplier_id: sup[1], bill_no: 'Cash memo 118', confirm_price: true,
      prices: [{ variant_unit_id: chips.units[0].id, selling_price: Math.ceil(newEach / 0.85) }, { variant_unit_id: box.id, selling_price: Math.ceil(newEach * box.quantity / 0.9) }],
      lines: [{ variant_unit_id: box.id, quantity: 2, unit_cost: newEach * box.quantity,
        batches: [{ batch_no: 'L77310', expiry: new Date(Date.now() + 80 * 86400000).toLocaleDateString('en-CA'), quantity: 2 }] }] });
    // ---------- money side: expenses, customer payments, transfers, the owner, closing the drawer ----------
    who = 'Owner';
    const cats = (await (await fetch(`${base}/accounts?kind=category`)).json()) as any[];
    const catId = (name: string) => cats.find((a) => a.name === name).id;
    const dated = async (table: string, idv: number, at: Date, col = 'created_at') => pool.query(`UPDATE ${table} SET ${col} = $2 WHERE id = $1`, [idv, at]);
    const safe = await post('/transfers', { from_id: acc('Cash drawer'), to_id: acc('Safe'), amount: 60000, note: 'Evening cash to the safe' });
    await dated('transfers', safe.id, atDay(7, 21));
    const spend = async (name: string, amount: number, from: string | null, daysAgo: number, payee = '', note = '') => {
      const e = await post('/expenses', { category_id: catId(name), amount, paid_from_id: from ? acc(from) : null, payee, note });
      await pool.query('UPDATE expenses SET expense_date = $2, paid_at = CASE WHEN paid_at IS NULL THEN NULL ELSE $3::timestamptz END WHERE id = $1',
        [e.id, atDay(daysAgo, 12).toLocaleDateString('en-CA'), atDay(daysAgo, 12)]);
      return e;
    };
    await spend('Rent', 45000, 'Bank account', 13, 'Landlord: Mr. Hossain', 'December rent');
    await spend('Staff advance', 2000, 'Cash drawer', 9, 'Rakib', 'Advance against salary');
    await spend('Staff salary', 12000, 'Safe', 5, 'Sumi', 'November salary');
    const rakib = await post('/expenses', { category_id: catId('Staff salary'), amount: 12000, advance: 2000, paid_from_id: acc('Safe'), payee: 'Rakib', note: 'November salary, less advance' });
    await pool.query('UPDATE expenses SET expense_date = $2, paid_at = $3 WHERE id = $1', [rakib.id, atDay(5, 12).toLocaleDateString('en-CA'), atDay(5, 12)]);
    await spend('Electricity', 9500, null, 4, 'DESCO', 'November bill, due on the 25th');
    await spend('Internet / phone', 1500, 'bKash', 6, 'Link3');
    for (const d of [12, 9, 6, 3, 1]) await spend('Cleaning / tea / snacks', between(80, 180), 'Cash drawer', d, 'Tea stall');
    for (const d of [11, 4]) await spend('Transport / delivery', between(400, 900), 'Cash drawer', d, 'Van rent');
    await spend('Shop supplies', 850, 'Cash drawer', 8, 'Bag supplier', 'Shopping bags, receipt rolls');
    await post('/recurring-expenses', { category_id: catId('Rent'), amount: 45000, payee: 'Landlord: Mr. Hossain', day_of_month: 1 });
    // Settle today, since this balance includes today's card sales.
    const cardHeld = (((await (await fetch(`${base}/accounts?kind=money`)).json()) as any[]).find((a) => a.name === 'Card machine').balance);
    if (cardHeld > 1000) {
      await post('/transfers', { from_id: acc('Card machine'), to_id: acc('Bank account'), amount: Math.floor(cardHeld * 0.8), fee: Math.round(cardHeld * 0.8 * 0.015), note: 'Card settlement' });
    }
    const take = await post('/owner', { kind: 'out', account_id: acc('Safe'), amount: 10000, note: 'For home' });
    await dated('owner_entries', take.id, atDay(3, 20));
    // Customers pay part of their dues.
    for (const cu of customers.filter((x) => x.owes > 0).slice(0, 3)) {
      const r = await post('/customer-receipts', { customer_id: cu.id, amount: Math.round(cu.owes / 2), account_id: acc(cu.grp === 'Wholesale' ? 'bKash' : 'Cash drawer'),
        reference: cu.grp === 'Wholesale' ? `bKash ${between(10000000, 99999999)}` : '' });
      await dated('customer_receipts', r.id, atDay(2, 18));
    }
    // Close after today's transactions, then reopen for the live sample shop.
    const drawer = await (await fetch(`${base}/drawer`)).json() as any;
    await post('/drawer/close', { counted: drawer.expected - 150, left_float: 2000, reason: 'Gave too much change on a 1000 note' });
    await pool.query('UPDATE drawer_sessions SET opened_at = $2 WHERE id = $1', [firstDrawer.id, atDay(13, 8)]);
    await post('/drawer/open', { counted: 2000 });

    // Stock history rows take the (back-dated) time of their document. The history is normally permanent,
    // so the guard is switched off just for this one-time fix-up of sample data.
    await pool.query(`ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_permanent;
      UPDATE stock_movements m SET created_at = d.created_at FROM sales d WHERE m.doc_type = 'sale' AND m.doc_id = d.id AND m.reason = 'sale';
      UPDATE stock_movements m SET created_at = d.voided_at FROM sales d WHERE m.doc_type = 'sale' AND m.doc_id = d.id AND m.reason = 'sale_void';
      UPDATE stock_movements m SET created_at = d.created_at FROM receipts d WHERE m.doc_type = 'receipt' AND m.doc_id = d.id;
      ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_permanent;`);
    // The books follow the documents' (back-dated) times: rebuilt once from the documents.
    const c = await pool.connect();
    try { await c.query('BEGIN'); await rebuildBooks(c); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    // B5: cheques and a bank statement already matched up to three days ago.
    const money = (await (await fetch(`${base}/accounts?kind=money`)).json()) as { id: number; code: string }[];
    const bankId = money.find((a) => a.code === '1100')!.id;
    const custs = (await (await fetch(`${base}/customers`)).json()) as { id: number; name: string }[];
    const cust = (name: string) => custs.find((x) => x.name === name)!.id;
    await post('/customer-receipts', { customer_id: cust('Rahim Store'), amount: 5000, account_id: bankId, reference: 'City Bank chq 448812', is_cheque: true });
    const bad = await post('/customer-receipts', { customer_id: cust('Karim Uddin'), amount: 1000, account_id: bankId, reference: 'Sonali Bank chq 102937', is_cheque: true });
    await post('/cheques/bounce', { doc_type: 'customer_receipt', doc_id: bad.id, note: 'Insufficient funds' });
    const firstSupplier = (await pool.query('SELECT id FROM suppliers ORDER BY id LIMIT 1')).rows[0].id;
    await post('/supplier-payments', { supplier_id: firstSupplier, amount: 10000, method: 'cheque', reference: 'Chq 000231', account_id: bankId });
    const upTo = (await pool.query(`SELECT (current_date - 3)::text AS d`)).rows[0].d;
    const st = (await (await fetch(`${base}/reconcile/${bankId}?to=${upTo}`)).json()) as { cleared: number; lines: { doc_type: string; doc_id: number; reversal: boolean; amount: number }[] };
    await post('/reconciliations', { account_id: bankId, statement_date: upTo,
      statement_balance: Math.round((st.cleared + st.lines.reduce((t, l) => t + l.amount, 0)) * 100) / 100,
      keys: st.lines.map(({ doc_type, doc_id, reversal }) => ({ doc_type, doc_id, reversal })) });
    await pool.query(`UPDATE shop_settings SET setup_done = true`); // the sample shop is already trading, so no first-run questions
    console.log(`Sample shop ready: ${PRODUCTS.length} products, ${all.length} variants`);
  } finally {
    server.close();
  }
}
