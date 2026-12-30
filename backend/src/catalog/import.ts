// Product import and export (Stock → Products): one spreadsheet format for both.
// The server reads the file, checks every row against the catalog, and saves only what was checked.
// Check and save run the same code, so the preview is exactly what gets saved.
import express, { type Express, type Request } from 'express';
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { fail } from '../core/util.js';
import { expiryDate, moveStock, nextNo, preparedBy, type Db } from '../inventory/stock.js';
import { postDoc } from '../accounting/postings.js';
import { featureOn } from '../settings/features.js';
import { drawerLock, setPrice } from './prices.js';
import { barcodesOnSave } from './labels.js';

const SHOP = process.env.SHOP_CODE ?? 'XS';
const MAX_ROWS = 5000;
const EXAMPLE = 'EXAMPLE';

type Cat = { id: number; parent_id: number | null; name: string; code: string; level: number; leaf: boolean; path: string };
type Ctx = {
  cats: Cat[]; attrs: { id: number; name: string; position: number }[];
  values: { id: number; attribute_id: number; value: string; code: string }[];
  units: { id: number; name: string; code: string; measure: string; size: number }[];
  suppliers: { id: number; name: string }[]; stores: { id: number; name: string }[];
};

async function loadCtx(c: Db): Promise<Ctx> {
  const raw = (await c.query(`SELECT c.id, c.parent_id, c.name, c.code, c.level,
    NOT EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) AS leaf FROM categories c ORDER BY c.level, c.name`)).rows;
  const byId = new Map<number, Cat>();
  for (const r of raw) {
    const parent = r.parent_id ? byId.get(Number(r.parent_id)) : undefined;
    byId.set(Number(r.id), { ...r, id: Number(r.id), parent_id: r.parent_id ? Number(r.parent_id) : null, path: parent ? `${parent.path} > ${r.name}` : r.name });
  }
  return {
    cats: [...byId.values()],
    attrs: (await c.query('SELECT id::int, name, position FROM attributes ORDER BY position')).rows,
    values: (await c.query('SELECT id::int, attribute_id::int, value, code FROM attribute_values ORDER BY attribute_id, value')).rows,
    units: (await c.query('SELECT id::int, name, code, measure, size::float FROM units ORDER BY name')).rows,
    suppliers: (await c.query('SELECT id::int, name FROM suppliers ORDER BY name')).rows,
    stores: (await c.query('SELECT id::int, name FROM warehouses WHERE is_active AND NOT is_system ORDER BY branch_id NULLS LAST, id')).rows,
  };
}

// ---------- The format ----------
const FIRST = ['SKU', 'Product name', 'Category', 'Model code'];
const AFTER = ['Base unit', 'Cost price', 'Selling price', 'MRP', 'Barcode', 'Pack unit', 'Pack qty', 'Pack price', 'Pack barcode', 'Supplier', 'Track expiry', 'Min stock'];
const READ_ONLY = ['Total stock', 'Stock value', 'Margin %', 'Status', 'Next price'];
const REQUIRED = ['Product name', 'Category', 'Base unit', 'Cost price', 'Selling price'];
const stockCol = (name: string) => `Stock: ${name}`;
const columns = (x: Ctx) => [...FIRST, ...x.attrs.map((a) => a.name), ...AFTER, ...x.stores.map((s) => stockCol(s.name)), 'Expiry date'];
const NOTES: Record<string, string> = {
  'SKU': 'Leave empty for a new item. Filled in by Export: a row with a SKU updates that item.',
  'Product name': 'Rows with the same name and category are one product; each row is one size, colour or other option.',
  'Category': 'The deepest category, with its parents: Shoes > Sneakers.',
  'Model code': 'Letters and numbers, part of the SKU. Leave empty to make one from the name.',
  'Base unit': 'The smallest unit you sell: Piece, Pair, Bottle. For items sold by weight, the unit the price is for: Kg.',
  'Cost price': 'What you pay for one base unit, in Tk.',
  'Selling price': 'The price of one base unit, in Tk.',
  'MRP': 'Maximum retail price printed on the pack, if any.',
  'Barcode': 'Leave empty and the system makes one.',
  'Pack unit': 'A bigger unit sold or bought: Carton, Box. Leave empty if none.',
  'Pack qty': 'How many base units are in one pack: 12.',
  'Pack price': 'Selling price of one pack, in Tk.',
  'Supplier': 'Who you usually buy it from.',
  'Track expiry': 'Yes for food, drinks and medicine: stock is kept by expiry date.',
  'Min stock': 'Low-stock level, in base units.',
  'Expiry date': 'For Track expiry items: expiry of the opening stock, like 2027-06-30 or 2027-06.',
};
const norm = (s: string) => s.replace(/\*/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
const same = (a: string, b: string) => norm(a) === norm(b);

function cellText(cell: ExcelJS.Cell): string {
  const v = cell.value as unknown;
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: unknown };
    if (o.richText) return o.richText.map((t) => t.text).join('').trim();
    if ('result' in o) return o.result instanceof Date ? o.result.toISOString().slice(0, 10) : String(o.result ?? '').trim();
    if ('text' in o) return String(o.text ?? '').trim();
  }
  return String(v).trim();
}

type RowIn = { n: number; get: (col: string) => string; stock: Map<number, string> };

async function readFile(buf: Buffer, x: Ctx): Promise<RowIn[]> {
  if (!buf.length) fail(400, 'The file is empty');
  const wb = new ExcelJS.Workbook();
  let ws: ExcelJS.Worksheet | undefined;
  try {
    if (buf[0] === 0x50 && buf[1] === 0x4b) { await wb.xlsx.load(buf as unknown as ArrayBuffer); ws = wb.getWorksheet('Products') ?? wb.worksheets[0]; }
    else ws = await wb.csv.read(Readable.from([buf.toString('utf8').replace(/^\uFEFF/, '')]), { parserOptions: {}, map: (v: string) => v } as never);
  } catch { fail(400, "This file can't be read. Save it as Excel (.xlsx) or CSV and try again"); }
  if (!ws) return fail(400, 'The file has no sheet');
  const head = new Map<string, number>();
  ws.getRow(1).eachCell((cell, col) => { const h = norm(cellText(cell)); if (h && !head.has(h)) head.set(h, col); });
  for (const r of REQUIRED) if (!head.has(norm(r))) fail(400, `Column "${r}" not found. Download the template again and copy your rows into it`);
  const storeCols = x.stores.map((s) => [s.id, head.get(norm(stockCol(s.name)))] as const).filter(([, col]) => col);
  const rows: RowIn[] = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const get = (col: string) => { const i = head.get(norm(col)); return i ? cellText(row.getCell(i)) : ''; };
    const stock = new Map(storeCols.map(([id, col]) => [id, cellText(row.getCell(col!))]));
    if (get('SKU').toUpperCase() === EXAMPLE) return;
    if ([...head.values()].every((i) => !cellText(row.getCell(i)))) return;
    rows.push({ n, get, stock });
  });
  if (!rows.length) fail(400, 'No rows to import. Fill in rows under the headings, below the grey examples');
  if (rows.length > MAX_ROWS) fail(400, `This file has ${rows.length} rows; the most is ${MAX_ROWS}. Split it into smaller files`);
  return rows;
}

// ---------- Checking ----------
export type Decision = 'add' | 'update' | 'skip';
type Msg = { level: 'error' | 'warn' | 'note'; text: string };
export type RowOut = { row: number; status: 'new' | 'update' | 'warn' | 'error' | 'skip'; sku: string; name: string; options: string;
  messages: Msg[]; changes: string[]; choices: Decision[]; decision: Decision | null };
type Plan = {
  row: RowOut; kind: 'new' | 'update' | null;
  // new
  key?: string; productId?: number | null; categoryId?: number; modelCode?: string; name?: string; supplierId?: number | null; track?: boolean;
  measureUnitId?: number | null; valueIds?: number[]; cost?: number; units?: { unit_id: number; quantity: number; selling_price: number; barcode: string | null; mrp: number | null }[];
  stock?: Map<number, number>; expiry?: string | null; min?: number;
  // update
  variantId?: number; prices?: { unitId: number; price: number }[]; sets?: { mrp?: number | null; barcode?: string | null; packBarcode?: { unitId: number; barcode: string | null }; min?: number; supplierId?: number | null; productId?: number };
};
type Missing = { categories: string[]; values: { attribute: string; value: string }[]; suppliers: string[] };

const num = (s: string) => { const t = s.replace(/,/g, '').replace(/^tk\s*/i, '').trim(); if (!t) return null; const v = Number(t); return Number.isFinite(v) ? v : NaN; };
const money = (v: number) => Math.round(v * 100) / 100;
const yes = (s: string) => /^(y|yes|true|1)$/i.test(s.trim());
const tk = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** A short code from a name: initials, or the first letters; a number is added when taken. */
function makeCode(name: string, taken: Set<string>, max: number) {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  let b = (words.length > 1 ? words.map((w) => w[0]).join('') : words[0] ?? 'X').slice(0, Math.min(max, 6));
  if (b.length < 2 && words[0]) b = words[0].slice(0, Math.min(max, 4));
  if (!b) b = 'X';
  let code = b, i = 2;
  while (taken.has(code)) code = `${b.slice(0, max - String(i).length)}${i++}`;
  taken.add(code);
  return code;
}

async function check(c: Db, x: Ctx, rows: RowIn[], o: { mode: 'new' | 'update'; create: boolean; decide: Map<number, Decision> }) {
  const missing: Missing = { categories: [], values: [], suppliers: [] };
  const miss = <T>(list: T[], v: T, eq: (a: T) => boolean) => { if (!list.some(eq)) list.push(v); };
  const catByPath = new Map(x.cats.map((k) => [norm(k.path), k]));
  const catCodes = new Set(x.cats.map((k) => k.code));
  // Categories made by this import get their codes here, the same way when saving.
  const newCatCode = new Map<string, string>();
  const catCodeFor = (path: string) => {
    const k = catByPath.get(norm(path)); if (k) return k.code;
    if (!newCatCode.has(norm(path))) newCatCode.set(norm(path), makeCode(path.split('>').pop()!.trim(), catCodes, 10));
    return newCatCode.get(norm(path))!;
  };
  const valCodes = new Map(x.attrs.map((a) => [a.id, new Set(x.values.filter((v) => v.attribute_id === a.id).map((v) => v.code))]));
  const newValCode = new Map<string, string>();

  // What is in the system, to find the same item, SKU or barcode.
  const vars = (await c.query(`SELECT v.id::int, v.sku, v.cost_price::float, v.reorder_level, v.product_id::int, p.name, p.category_id::int, p.model_code, p.supplier_id::int,
      p.measure_unit_id::int, (SELECT size::float FROM units WHERE id = p.measure_unit_id) AS msize,
      COALESCE((SELECT array_agg(vv.attribute_value_id::int ORDER BY vv.attribute_value_id) FROM variant_values vv WHERE vv.variant_id = v.id), '{}') AS vals,
      COALESCE((SELECT array_agg(vv.attribute_id::int ORDER BY vv.attribute_id) FROM variant_values vv WHERE vv.variant_id = v.id), '{}') AS attrs,
      (SELECT json_agg(json_build_object('id', vu.id, 'unit_id', vu.unit_id, 'quantity', vu.quantity, 'price', vu.selling_price::float, 'barcode', vu.barcode, 'mrp', vu.mrp::float) ORDER BY vu.quantity)
        FROM variant_units vu WHERE vu.variant_id = v.id) AS units,
      COALESCE((SELECT string_agg(av.value, ' / ' ORDER BY a.position) FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id
        JOIN attributes a ON a.id = vv.attribute_id WHERE vv.variant_id = v.id), '') AS options, c.path_name
    FROM variants v JOIN products p ON p.id = v.product_id JOIN LATERAL (SELECT name AS path_name FROM categories WHERE id = p.category_id) c ON true`)).rows as {
      id: number; sku: string; cost_price: number; reorder_level: number; product_id: number; name: string; category_id: number; model_code: string; supplier_id: number | null;
      measure_unit_id: number | null; msize: number | null; vals: number[]; attrs: number[]; units: { id: number; unit_id: number; quantity: number; price: number; barcode: string | null; mrp: number | null }[];
      options: string; path_name: string }[];
  const bySku = new Map(vars.map((v) => [v.sku.toUpperCase(), v]));
  const barcodes = new Map<string, string>();
  for (const v of vars) for (const u of v.units) if (u.barcode) barcodes.set(u.barcode, `${v.name}${v.options ? ' ' + v.options : ''}`);
  const models = new Map<string, string>(); // category|model → product name
  for (const v of vars) models.set(`${v.category_id}|${v.model_code}`, v.name);

  const fileSku = new Map<string, number>(), fileBarcode = new Map<string, number>(), fileCombo = new Map<string, number>();
  const groups = new Map<string, { attrs: string; model: string; productId: number | null; categoryId: number | null }>();
  const plans: Plan[] = [];

  for (const r of rows) {
    const g = r.get;
    const msgs: Msg[] = [];
    const err = (text: string) => msgs.push({ level: 'error', text });
    const note = (text: string) => msgs.push({ level: 'note', text });
    const name = g('Product name'), catPath = g('Category').replace(/\s*>\s*/g, ' > ').trim();
    const optVals = x.attrs.map((a) => [a, g(a.name)] as const).filter(([, v]) => v);
    const options = optVals.map(([, v]) => v).join(' / ');
    const out: RowOut = { row: r.n, status: 'new', sku: g('SKU').toUpperCase(), name, options, messages: msgs, changes: [], choices: [], decision: null };
    const plan: Plan = { row: out, kind: null };
    plans.push(plan);
    const finish = () => { if (msgs.some((m) => m.level === 'error')) { out.status = 'error'; plan.kind = null; } };

    const cost = num(g('Cost price')), price = num(g('Selling price')), mrp = num(g('MRP'));
    const packQty = num(g('Pack qty')), packPrice = num(g('Pack price')), min = num(g('Min stock'));
    if (cost !== null && (Number.isNaN(cost) || cost < 0)) err('Cost price must be a number, 0 or more');
    if (price !== null && (Number.isNaN(price) || price < 0)) err('Selling price must be a number, 0 or more');
    if (mrp !== null && (Number.isNaN(mrp) || mrp < 0)) err('MRP must be a number');
    if (min !== null && (Number.isNaN(min) || min < 0 || !Number.isInteger(min))) err('Min stock must be a whole number');
    const barcode = g('Barcode') || null, packBarcode = g('Pack barcode') || null;
    for (const b of [barcode, packBarcode]) if (b && b.length > 50) err(`Barcode ${b} is longer than 50 characters`);

    // ---- An item already in the system, by SKU ----
    if (out.sku) {
      const v = bySku.get(out.sku);
      if (!v) { err(`SKU ${out.sku} is not in the system. Leave SKU empty for a new item`); finish(); continue; }
      out.name = v.name; out.options = v.options;
      if (fileSku.has(out.sku)) { err(`Same SKU as row ${fileSku.get(out.sku)}`); finish(); continue; }
      fileSku.set(out.sku, r.n);
      if (o.mode === 'new') { out.status = 'skip'; note('Already in the system. Choose "Add new and update existing" to update it'); continue; }
      updateRow(plan, v, { price, mrp, barcode, packBarcode, packQty, packPrice, packUnit: g('Pack unit'), min, cost, supplier: g('Supplier'), stock: r.stock }, x, barcodes, fileBarcode, missing, o.create, err, note);
      finish(); continue;
    }

    // ---- A new item ----
    if (!name) err('Product name is empty');
    if (name.length > 150) err('Product name is longer than 150 characters');
    if (!catPath) err('Category is empty');
    if (cost === null) err('Cost price is empty');
    if (price === null) err('Selling price is empty');

    let categoryId: number | null = null;
    if (catPath) {
      const k = catByPath.get(norm(catPath));
      if (k) { if (!k.leaf) err(`Pick the deepest category: ${k.path} has sub-categories`); else categoryId = k.id; }
      else {
        const parts = catPath.split(' > ');
        // A new category can't go under one that already holds products.
        const parentPath = parts.slice(0, -1).join(' > ');
        const parent = parentPath ? catByPath.get(norm(parentPath)) : undefined;
        if (parent && parent.leaf && vars.some((v) => v.category_id === parent.id)) err(`${parent.path} already has products, so it can't get sub-categories`);
        else if (parts.some((p) => !p || p.length > 100)) err(`Category "${catPath}" is not a valid name`);
        else {
          for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join(' > '); if (!catByPath.has(norm(p))) { miss(missing.categories, p, (a) => same(a, p)); catCodeFor(p); } }
          if (!o.create) err(`Category "${catPath}" is not in the system. Tick "Create missing" or fix the name`);
        }
      }
    }

    const baseName = g('Base unit');
    const base = x.units.find((u) => same(u.name, baseName) || same(u.code, baseName));
    if (!baseName) err('Base unit is empty');
    else if (!base) err(`Unit "${baseName}" is not in the system. Add it in Setup → Units`);
    const measured = base && base.measure !== 'count' ? base : null;
    const smallest = measured ? x.units.find((u) => u.measure === measured.measure && u.size === 1) : null;
    if (measured && !smallest) err(`No smallest ${measured.measure} unit (size 1) in Setup → Units`);
    const per = measured ? measured.size : 1;

    const valueIds: number[] = [], codes: string[] = [];
    for (const [a, val] of optVals) {
      const v = x.values.find((y) => y.attribute_id === a.id && (same(y.value, val) || same(y.code, val)));
      if (v) { valueIds.push(v.id); codes.push(v.code); continue; }
      if (val.length > 50) { err(`${a.name} "${val}" is longer than 50 characters`); continue; }
      miss(missing.values, { attribute: a.name, value: val }, (m) => m.attribute === a.name && same(m.value, val));
      const key = `${a.id}|${norm(val)}`;
      if (!newValCode.has(key)) newValCode.set(key, makeCode(val, valCodes.get(a.id)!, 10));
      codes.push(newValCode.get(key)!);
      if (!o.create) err(`${a.name} "${val}" is not in the system. Tick "Create missing" or fix it`);
    }

    const supName = g('Supplier');
    let supplierId: number | null = null;
    if (supName) {
      const s = x.suppliers.find((y) => same(y.name, supName));
      if (s) supplierId = s.id;
      else if (supName.length > 100) err('Supplier name is longer than 100 characters');
      else { miss(missing.suppliers, supName, (a) => same(a, supName)); if (!o.create) err(`Supplier "${supName}" is not in the system. Tick "Create missing" or fix the name`); }
    }

    const units: NonNullable<Plan['units']> = [];
    if (base && price !== null && !Number.isNaN(price)) units.push({ unit_id: measured ? smallest?.id ?? 0 : base.id, quantity: 1, selling_price: money(price), barcode, mrp: mrp !== null && !Number.isNaN(mrp) ? money(mrp) : null });
    const packName = g('Pack unit');
    if (packName) {
      const pu = x.units.find((u) => same(u.name, packName) || same(u.code, packName));
      if (measured) err('Items sold by weight or length have no packs here; leave Pack unit empty');
      else if (!pu) err(`Unit "${packName}" is not in the system. Add it in Setup → Units`);
      else if (base && pu.id === base.id) err('Pack unit must differ from the base unit');
      else if (packQty === null || Number.isNaN(packQty) || !Number.isInteger(packQty) || packQty < 2) err('Pack qty must be a whole number, 2 or more');
      else if (packPrice === null || Number.isNaN(packPrice) || packPrice < 0) err('Pack price is empty');
      else units.push({ unit_id: pu.id, quantity: packQty, selling_price: money(packPrice), barcode: packBarcode, mrp: null });
    } else if (packQty !== null || packPrice !== null || packBarcode) err('Pack qty, price or barcode given without a Pack unit');

    // Stock in each store, in base units (grams for items sold by weight).
    const stock = new Map<number, number>();
    for (const [wh, s] of r.stock) {
      const q = num(s);
      if (q === null || q === 0) continue;
      if (Number.isNaN(q) || q < 0) { err(`Stock in ${x.stores.find((w) => w.id === wh)?.name} must be a number, 0 or more`); continue; }
      const base_q = Math.round(q * per);
      if (!measured && !Number.isInteger(q)) { err(`Stock in ${x.stores.find((w) => w.id === wh)?.name} must be a whole number`); continue; }
      if (base_q > 0) stock.set(wh, base_q);
    }
    const track = yes(g('Track expiry'));
    let expiry: string | null = null;
    if (g('Expiry date')) {
      if (!track) note('Expiry date ignored: Track expiry is not Yes');
      else { try { expiry = expiryDate(g('Expiry date')); } catch (e) { err((e as Error).message); } }
    }

    // ---- Same product, same item, look-alikes ----
    const key = `${norm(catPath)}|${norm(name)}`;
    const attrKey = optVals.map(([a]) => a.id).join(',');
    const existing = categoryId ? vars.filter((v) => v.category_id === categoryId && same(v.name, name)) : [];
    let grp = groups.get(key);
    if (!grp) {
      let model = g('Model code').toUpperCase();
      const productId = existing[0]?.product_id ?? null;
      if (productId) {
        if (model && model !== existing[0].model_code) note(`Model code ${model} ignored: this product already has ${existing[0].model_code}`);
        model = existing[0].model_code;
        const had = existing[0].attrs.join(',');
        if (had !== [...optVals.map(([a]) => a.id)].sort((p, q) => p - q).join(',')) {
          const names = existing[0].attrs.map((id) => x.attrs.find((a) => a.id === id)?.name).join(', ') || 'no options';
          err(`${name} already exists with ${names}; fill in the same option columns`);
        }
      } else if (model) {
        if (!/^[A-Z0-9]{1,20}$/.test(model)) err('Model code: letters and numbers only, up to 20');
        else if (categoryId && models.has(`${categoryId}|${model}`)) err(`Model code ${model} is already used by ${models.get(`${categoryId}|${model}`)} in this category`);
      } else {
        const taken = new Set([...models.keys()].filter((k) => k.startsWith(`${categoryId ?? catPath}|`)).map((k) => k.split('|')[1]));
        model = makeCode(name, taken, 20);
      }
      if (categoryId || !catByPath.has(norm(catPath))) models.set(`${categoryId ?? catPath}|${model}`, name);
      grp = { attrs: attrKey, model, productId, categoryId };
      groups.set(key, grp);
    } else if (grp.attrs !== attrKey) err('Every row of one product must fill the same option columns (like Colour and Size)');

    const combo = `${key}|${[...codes].sort().join(',')}`;
    if (fileCombo.has(combo)) err(`Same as row ${fileCombo.get(combo)}`);
    else fileCombo.set(combo, r.n);

    const sku = [SHOP, catPath ? catCodeFor(catPath) : '', grp.model, ...optVals.map(([a], i) => ({ p: a.position, c: codes[i] })).sort((p, q) => p.p - q.p).map((y) => y.c)].join('-');
    out.sku = sku;
    if (sku.length > 60) err('The SKU would be longer than 60 characters; use a shorter model code');

    const sorted = [...valueIds].sort((p, q) => p - q).join(',');
    const twin = existing.find((v) => v.vals.join(',') === sorted && valueIds.length === codes.length);
    const lookAlike = !twin && vars.find((v) => same(v.name, name) && v.options.toLowerCase() === options.toLowerCase() && v.category_id !== categoryId);
    if (!twin && (bySku.has(sku) || fileSku.has(sku))) err(`SKU ${sku} is already ${bySku.has(sku) ? 'in the system' : `on row ${fileSku.get(sku)}`}; give a different model code`);
    fileSku.set(sku, r.n);
    if (!twin) for (const b of [barcode, packBarcode]) {
      if (!b) continue;
      if (barcodes.has(b)) err(`Barcode ${b} is already used by ${barcodes.get(b)}`);
      else if (fileBarcode.has(b)) err(`Barcode ${b} is also on row ${fileBarcode.get(b)}`);
      else fileBarcode.set(b, r.n);
    }

    Object.assign(plan, { key, productId: grp.productId, categoryId: categoryId ?? undefined, modelCode: grp.model, name, supplierId, track,
      measureUnitId: measured?.id ?? null, valueIds, cost: cost === null || Number.isNaN(cost) ? 0 : cost / per, units, stock, expiry, min: min ?? 0 });
    if (cost !== null && price !== null && price < cost) note('Selling price is below cost');
    if (stock.size && cost === 0) note('Opening stock at cost 0 adds no stock value');
    if (track && stock.size && !expiry) note('No expiry date: opening stock goes in as "expiry unknown"');

    if (twin) {
      // The same product with the same options is already in the system.
      out.sku = twin.sku;
      out.status = 'warn'; out.choices = ['skip', 'update'];
      msgs.push({ level: 'warn', text: `Already in the system as ${twin.sku}${twin.options ? ` (${twin.options})` : ''}` });
      const d = o.decide.get(r.n) ?? 'skip';
      out.decision = d;
      if (d === 'update') {
        msgs.length = 0;
        updateRow(plan, twin, { price, mrp, barcode, packBarcode, packQty, packPrice, packUnit: packName, min, cost, supplier: supName, stock: r.stock, sameBarcodeOk: true }, x, barcodes, fileBarcode, missing, o.create, err, note);
        out.decision = 'update'; out.choices = ['skip', 'update'];
      } else plan.kind = null;
      finish(); continue;
    }
    if (grp.productId) note(`New ${options || 'variant'} of ${name}, which is already in the system`);
    if (lookAlike) {
      out.status = 'warn'; out.choices = ['skip', 'add'];
      msgs.push({ level: 'warn', text: `Same name, different SKU: ${lookAlike.name}${lookAlike.options ? ` (${lookAlike.options})` : ''} already exists as ${lookAlike.sku} in ${lookAlike.path_name}. This row makes a new item ${sku}` });
      const d = o.decide.get(r.n) === 'add' ? 'add' : 'skip';
      out.decision = d;
      plan.kind = d === 'add' ? 'new' : null;
      finish(); continue;
    }
    plan.kind = 'new';
    finish();
  }

  // Counts and stock value per store (what the opening stock adds to the books).
  const value = new Map<number, number>();
  for (const p of plans) if (p.kind === 'new') for (const [wh, q] of p.stock ?? []) value.set(wh, (value.get(wh) ?? 0) + q * (p.cost ?? 0));
  const count = (f: (p: Plan) => boolean) => plans.filter(f).length;
  return {
    plans, missing,
    rows: plans.map((p) => p.row),
    counts: { rows: plans.length, add: count((p) => p.kind === 'new'), update: count((p) => p.kind === 'update'),
      skip: count((p) => !p.kind && p.row.status !== 'error'), error: count((p) => p.row.status === 'error'), warn: count((p) => p.row.status === 'warn') },
    value: x.stores.filter((s) => value.has(s.id)).map((s) => ({ store: s.name, amount: money(value.get(s.id)!) })),
  };
}

type Upd = { price: number | null; mrp: number | null; barcode: string | null; packBarcode: string | null; packQty: number | null; packPrice: number | null; packUnit: string;
  min: number | null; cost: number | null; supplier: string; stock: Map<number, string>; sameBarcodeOk?: boolean };
type Var = { id: number; product_id: number; reorder_level: number; cost_price: number; supplier_id: number | null; msize: number | null; measure_unit_id: number | null;
  units: { id: number; unit_id: number; quantity: number; price: number; barcode: string | null; mrp: number | null }[] };

/** What changes on an item already in the system. Stock and cost never change here. */
function updateRow(plan: Plan, v: Var, u: Upd, x: Ctx, barcodes: Map<string, string>, fileBarcode: Map<string, number>, missing: Missing, create: boolean,
  err: (t: string) => void, note: (t: string) => void) {
  const out = plan.row;
  const base = v.units.find((y) => y.quantity === 1)!;
  const per = v.msize ?? 1;
  const prices: { unitId: number; price: number }[] = [];
  const sets: NonNullable<Plan['sets']> = {};
  if (u.price !== null && !Number.isNaN(u.price) && money(u.price) !== base.price) { prices.push({ unitId: base.id, price: money(u.price) }); out.changes.push(`Price ${tk(base.price)} → ${tk(u.price)}`); }
  if (u.mrp !== null && !Number.isNaN(u.mrp) && money(u.mrp) !== (base.mrp ?? null)) { sets.mrp = money(u.mrp); out.changes.push(`MRP ${base.mrp == null ? 'none' : tk(base.mrp)} → ${tk(u.mrp)}`); }
  const takeBarcode = (b: string, mine: string | null) => {
    if (b === mine) return false;
    if (barcodes.has(b)) { err(`Barcode ${b} is already used by ${barcodes.get(b)}`); return false; }
    if (fileBarcode.has(b)) { err(`Barcode ${b} is also on row ${fileBarcode.get(b)}`); return false; }
    fileBarcode.set(b, out.row); return true;
  };
  if (u.barcode && takeBarcode(u.barcode, base.barcode)) { sets.barcode = u.barcode; out.changes.push(`Barcode ${base.barcode ?? 'none'} → ${u.barcode}`); }
  if (u.packUnit) {
    const pu = x.units.find((y) => same(y.name, u.packUnit) || same(y.code, u.packUnit));
    const pack = pu && v.units.find((y) => y.unit_id === pu.id);
    if (!pack) note(`${u.packUnit} is not a pack of this item: packs are added in the product, not by import`);
    else {
      if (u.packQty !== null && u.packQty !== pack.quantity) note(`Pack qty stays ${pack.quantity}: pack sizes never change once saved`);
      if (u.packPrice !== null && !Number.isNaN(u.packPrice) && money(u.packPrice) !== pack.price) { prices.push({ unitId: pack.id, price: money(u.packPrice) }); out.changes.push(`${u.packUnit} price ${tk(pack.price)} → ${tk(u.packPrice)}`); }
      if (u.packBarcode && takeBarcode(u.packBarcode, pack.barcode)) { sets.packBarcode = { unitId: pack.id, barcode: u.packBarcode }; out.changes.push(`${u.packUnit} barcode → ${u.packBarcode}`); }
    }
  }
  if (u.min !== null && !Number.isNaN(u.min) && u.min !== v.reorder_level) { sets.min = u.min; out.changes.push(`Min stock ${v.reorder_level} → ${u.min}`); }
  if (u.supplier) {
    const s = x.suppliers.find((y) => same(y.name, u.supplier));
    if (!s) { if (!missing.suppliers.some((a) => same(a, u.supplier))) missing.suppliers.push(u.supplier); if (!create) err(`Supplier "${u.supplier}" is not in the system. Tick "Create missing" or fix the name`); }
    if (!s || s.id !== v.supplier_id) { sets.supplierId = s?.id ?? -1; sets.productId = v.product_id; out.changes.push(`Supplier → ${u.supplier}`); }
  }
  if (u.cost !== null && !Number.isNaN(u.cost) && Math.abs(u.cost - v.cost_price * per) > 0.005) note(`Cost stays ${tk(Math.round(v.cost_price * per * 100) / 100)}: cost changes only through receiving`);
  if ([...u.stock.values()].some((s) => s !== '')) note('Stock columns are not used for items already in the system: use Stock count');
  plan.variantId = v.id; plan.prices = prices; plan.sets = sets;
  if (out.changes.length) { out.status = 'update'; plan.kind = 'update'; }
  else { out.status = out.status === 'warn' ? 'warn' : 'skip'; plan.kind = null; if (!out.messages.some((m) => m.level !== 'note')) note('No changes'); }
}

// ---------- Saving ----------
async function createMissing(c: Db, x: Ctx, m: Missing) {
  const codes = new Set(x.cats.map((k) => k.code));
  const byPath = new Map(x.cats.map((k) => [norm(k.path), k]));
  for (const path of [...m.categories].sort((a, b) => a.split(' > ').length - b.split(' > ').length)) {
    if (byPath.has(norm(path))) continue;
    const parts = path.split(' > ');
    const parent = parts.length > 1 ? byPath.get(norm(parts.slice(0, -1).join(' > '))) : undefined;
    const r = (await c.query('INSERT INTO categories (parent_id, level, name, code) VALUES ($1, $2, $3, $4) RETURNING id',
      [parent?.id ?? null, parts.length, parts[parts.length - 1], makeCode(parts[parts.length - 1], codes, 10)])).rows[0];
    const k: Cat = { id: Number(r.id), parent_id: parent?.id ?? null, name: parts[parts.length - 1], code: '', level: parts.length, leaf: true, path };
    byPath.set(norm(path), k);
  }
  for (const v of m.values) {
    const a = x.attrs.find((y) => y.name === v.attribute)!;
    const taken = new Set(x.values.filter((y) => y.attribute_id === a.id).map((y) => y.code));
    const code = makeCode(v.value, taken, 10);
    x.values.push({ id: 0, attribute_id: a.id, value: v.value, code });
    await c.query('INSERT INTO attribute_values (attribute_id, value, code) VALUES ($1, $2, $3)', [a.id, v.value, code]);
  }
  for (const s of m.suppliers) await c.query('INSERT INTO suppliers (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [s]);
}

async function save(c: Db, rows: RowIn[], o: { mode: 'new' | 'update'; create: boolean; decide: Map<number, Decision> }, by: string, fileName: string) {
  let x = await loadCtx(c);
  let r = await check(c, x, rows, o);
  const nothing = !r.plans.some((p) => p.kind);
  if (nothing) fail(400, 'Nothing to import: every row is skipped or has a mistake');
  const anyMissing = r.missing.categories.length + r.missing.values.length + r.missing.suppliers.length > 0;
  if (anyMissing && o.create) {
    await createMissing(c, x, r.missing);
    x = await loadCtx(c);
    r = await check(c, x, rows, o);
  }

  // New products and variants, one product per name and category.
  const products = new Map<string, number>();
  const unitIds: number[] = [];
  const stockRows: { variantId: number; wh: number; q: number; cost: number; track: boolean; expiry: string | null }[] = [];
  for (const p of r.plans.filter((y) => y.kind === 'new')) {
    let pid = p.productId ?? products.get(p.key!);
    if (!pid) {
      pid = Number((await c.query(`INSERT INTO products (category_id, name, model_code, supplier_id, track_batch, measure_unit_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [p.categoryId, p.name, p.modelCode, p.supplierId, p.track, p.measureUnitId])).rows[0].id);
      products.set(p.key!, pid);
    }
    const vid = Number((await c.query('INSERT INTO variants (product_id, sku, cost_price, reorder_level) VALUES ($1, $2, $3, $4) RETURNING id',
      [pid, p.row.sku, Math.round(p.cost! * 10000) / 10000, p.min])).rows[0].id);
    for (const valueId of p.valueIds!) await c.query('INSERT INTO variant_values (variant_id, attribute_id, attribute_value_id) SELECT $1, attribute_id, id FROM attribute_values WHERE id = $2', [vid, valueId]);
    for (const u of p.units!)
      unitIds.push(Number((await c.query('INSERT INTO variant_units (variant_id, unit_id, quantity, selling_price, barcode, mrp) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [vid, u.unit_id, u.quantity, u.selling_price, u.barcode, u.mrp])).rows[0].id));
    const track = (await c.query('SELECT track_batch FROM products WHERE id = $1', [pid])).rows[0].track_batch as boolean;
    for (const [wh, q] of p.stock!) stockRows.push({ variantId: vid, wh, q, cost: p.cost!, track, expiry: p.expiry ?? null });
  }

  // Changes to items already in the system.
  const updates = r.plans.filter((y) => y.kind === 'update');
  if (updates.some((p) => p.prices!.length)) await drawerLock(c);
  const suppliers = new Map((await c.query('SELECT id::int, name FROM suppliers')).rows.map((s) => [norm(s.name), s.id as number]));
  for (const p of updates) {
    const s = p.sets!;
    const base = (await c.query('SELECT id FROM variant_units WHERE variant_id = $1 AND quantity = 1', [p.variantId])).rows[0].id;
    if (s.mrp !== undefined) await c.query('UPDATE variant_units SET mrp = $2 WHERE id = $1', [base, s.mrp]);
    if (s.barcode !== undefined) await c.query('UPDATE variant_units SET barcode = $2 WHERE id = $1', [base, s.barcode]);
    if (s.packBarcode) await c.query('UPDATE variant_units SET barcode = $2 WHERE id = $1', [s.packBarcode.unitId, s.packBarcode.barcode]);
    if (s.min !== undefined) await c.query('UPDATE variants SET reorder_level = $2 WHERE id = $1', [p.variantId, s.min]);
    if (s.productId) {
      const sup = rows.find((y) => y.n === p.row.row)!.get('Supplier');
      await c.query('UPDATE products SET supplier_id = $2 WHERE id = $1', [s.productId, suppliers.get(norm(sup)) ?? null]);
    }
    for (const pr of p.prices!) await setPrice(c, { unitId: pr.unitId, price: pr.price, reason: 'Product import', by });
  }

  // Opening stock: one adjustment per store, posted against the owner's capital.
  const docs: string[] = [];
  for (const wh of [...new Set(stockRows.map((s) => s.wh))]) {
    const no = await nextNo(c, 'ADJ');
    const a = (await c.query("INSERT INTO adjustments (adj_no, reason, note, prepared_by, warehouse_id) VALUES ($1, 'Opening stock', $2, $3, $4) RETURNING id",
      [no, `Product import ${fileName}`.slice(0, 200), by, wh])).rows[0];
    for (const s of stockRows.filter((y) => y.wh === wh)) {
      const m = await moveStock(c, { variantId: s.variantId, change: s.q, reason: 'adjustment', doc: { type: 'adjustment', id: a.id, no }, by, warehouseId: wh, unitCost: s.cost,
        batches: s.track ? [{ batch_no: 'OPENING', expiry: s.expiry, quantity: s.q }] : undefined });
      await c.query('INSERT INTO adjustment_lines (adjustment_id, variant_id, before_qty, change, batch_id) VALUES ($1, $2, 0, $3, $4)', [a.id, s.variantId, s.q, m.parts[0]?.batch_id ?? null]);
    }
    await postDoc(c, 'adjustment', a.id, { by });
    docs.push(no);
  }
  await barcodesOnSave(c, unitIds);

  const problems = r.rows.filter((y) => y.status === 'error' || (y.status === 'warn' && y.decision === 'skip'))
    .map((y) => ({ row: y.row, text: y.messages.filter((m) => m.level !== 'note').map((m) => m.text).join('; ') }));
  const no = await nextNo(c, 'IMP');
  await c.query(`INSERT INTO product_imports (imp_no, file_name, mode, added, updated, skipped, problems, stock_docs, prepared_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [no, fileName.slice(0, 200), o.mode, r.counts.add, r.counts.update, r.counts.rows - r.counts.add - r.counts.update, JSON.stringify(problems), docs, by]);
  return { imp_no: no, ...r.counts, stock_docs: docs };
}

// ---------- Template and export ----------
const GREY = { argb: 'FF8A9099' };
const HEAD_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF3F1' } };

function productSheet(wb: ExcelJS.Workbook, x: Ctx, readOnly: boolean) {
  const ws = wb.addWorksheet('Products', { views: [{ state: 'frozen', ySplit: 1 }] });
  const cols = [...columns(x), ...(readOnly ? READ_ONLY : [])];
  ws.columns = cols.map((h) => ({ header: REQUIRED.includes(h) ? `${h} *` : h, key: h, width: Math.max(12, Math.min(34, h.length + 4)) }));
  const col = (h: string) => ws.getColumn(cols.indexOf(h) + 1);
  col('Product name').width = 30; col('Category').width = 26;
  const head = ws.getRow(1);
  head.font = { bold: true }; head.height = 20;
  head.eachCell((cell, i) => {
    const h = cols[i - 1];
    cell.fill = HEAD_FILL;
    const note = NOTES[h] ?? (h.startsWith('Stock: ') ? 'Opening stock in this store, in base units (kg for items sold by weight). New items only.' :
      READ_ONLY.includes(h) ? 'For reading only: ignored when this file is imported.' : x.attrs.some((a) => a.name === h) ? `The ${h.toLowerCase()} of this row, if the product has one.` : '');
    if (note) cell.note = note;
    if (READ_ONLY.includes(h)) cell.font = { bold: true, color: GREY };
  });
  for (const h of ['SKU', 'Barcode', 'Pack barcode', 'Model code']) col(h).numFmt = '@';
  return { ws, cols, col };
}

function listsSheet(wb: ExcelJS.Workbook, x: Ctx, ws: ExcelJS.Worksheet, wcol: (h: string) => ExcelJS.Column) {
  const l = wb.addWorksheet('Lists');
  const lists: [string, string[]][] = [
    ['Categories', x.cats.filter((k) => k.leaf).map((k) => k.path).sort()],
    ['Units', x.units.map((u) => u.name)],
    ['Suppliers', x.suppliers.map((s) => s.name)],
    ['Yes / No', ['Yes', 'No']],
    ['Stores', x.stores.map((s) => s.name)],
    ...x.attrs.map((a) => [a.name, x.values.filter((v) => v.attribute_id === a.id).map((v) => v.value)] as [string, string[]]),
  ];
  lists.forEach(([title, items], i) => {
    const col = l.getColumn(i + 1);
    col.width = Math.max(14, ...items.map((s) => Math.min(40, s.length + 2)));
    l.getCell(1, i + 1).value = title; l.getCell(1, i + 1).font = { bold: true }; l.getCell(1, i + 1).fill = HEAD_FILL;
    items.forEach((s, j) => { l.getCell(j + 2, i + 1).value = s; });
  });
  // Dropdowns on the Products sheet. Typing a new name is still allowed: the import offers to create it.
  const letter = (i: number) => l.getColumn(i + 1).letter;
  const drop = (header: string, listIndex: number) => {
    const n = lists[listIndex][1].length;
    if (!n) return;
    const col = wcol(header).letter;
    (ws as unknown as { dataValidations: { add: (r: string, v: ExcelJS.DataValidation) => void } }).dataValidations.add(`${col}2:${col}${MAX_ROWS + 1}`, {
      type: 'list', allowBlank: true, showErrorMessage: false, formulae: [`Lists!$${letter(listIndex)}$2:$${letter(listIndex)}$${n + 1}`] });
  };
  drop('Category', 0); drop('Base unit', 1); drop('Pack unit', 1); drop('Supplier', 2); drop('Track expiry', 3);
  x.attrs.forEach((a, i) => drop(a.name, 5 + i));
}

function howSheet(wb: ExcelJS.Workbook) {
  const h = wb.addWorksheet('How to fill');
  h.getColumn(1).width = 110;
  [
    'How to fill the Products sheet',
    '',
    '1. One row for each size, colour or other option. Rows with the same Product name and Category become one product.',
    '2. Columns marked * must be filled in. Category is the deepest one, with its parents: Shoes > Sneakers.',
    '3. Leave SKU empty for new items. Rows with a SKU (from Export) update that item: prices, MRP, barcodes, min stock and supplier.',
    '4. Leave Barcode empty and the system makes one. A barcode already used by another item is refused.',
    '5. Prices are in Tk for one base unit. For items sold by weight, put the base unit as Kg and the price per kg.',
    '6. Opening stock: one Stock column per store, in base units. It is only used for new items; for others use Stock count.',
    '7. Track expiry: Yes for food, drinks and medicine, with the Expiry date of the opening stock (2027-06-30 or 2027-06).',
    '8. Dates as 2027-06-30. Numbers without Tk or commas are safest.',
    '9. The grey example rows (SKU EXAMPLE) are ignored. You can delete them.',
    '10. Do not rename the headings. Columns can be moved, and empty columns can be left out.',
    `11. Up to ${MAX_ROWS} rows per file. Every row is checked before anything is saved.`,
  ].forEach((t, i) => { const cell = h.getCell(i + 1, 1); cell.value = t; if (i === 0) cell.font = { bold: true, size: 13 }; });
}

async function template(c: Db) {
  const x = await loadCtx(c);
  const wb = new ExcelJS.Workbook();
  const { ws, cols, col } = productSheet(wb, x, false);
  const leaf = x.cats.filter((k) => k.leaf);
  const unit = (m: string) => x.units.find((u) => u.measure === m && u.size > 1)?.name ?? x.units.find((u) => u.measure === m)?.name ?? '';
  const piece = x.units.find((u) => u.measure === 'count' && /piece|pcs/i.test(u.name))?.name ?? x.units.find((u) => u.measure === 'count')?.name ?? 'Piece';
  const carton = x.units.find((u) => /carton|box/i.test(u.name))?.name ?? '';
  const a1 = x.attrs[0], a2 = x.attrs[1];
  const examples: Record<string, string | number>[] = [
    { 'Product name': 'Runner Sneaker', 'Category': leaf[0]?.path ?? 'Shoes > Sneakers', 'Base unit': x.units.find((u) => /pair/i.test(u.name))?.name ?? piece,
      'Cost price': 2300, 'Selling price': 3490, ...(a1 ? { [a1.name]: x.values.find((v) => v.attribute_id === a1.id)?.value ?? '' } : {}),
      ...(a2 ? { [a2.name]: x.values.find((v) => v.attribute_id === a2.id)?.value ?? '' } : {}), 'Min stock': 2, ...(x.stores[0] ? { [stockCol(x.stores[0].name)]: 6 } : {}) },
    ...(unit('weight') ? [{ 'Product name': 'Loose Basmati Rice', 'Category': leaf[1]?.path ?? leaf[0]?.path ?? 'Grocery > Rice', 'Base unit': unit('weight'),
      'Cost price': 110, 'Selling price': 135, 'Track expiry': 'Yes', 'Expiry date': '2027-06-30', ...(x.stores[0] ? { [stockCol(x.stores[0].name)]: 25 } : {}) }] : []),
    { 'Product name': 'Mineral Water 500ml', 'Category': leaf[2]?.path ?? leaf[0]?.path ?? 'Drinks > Water', 'Base unit': x.units.find((u) => /bottle/i.test(u.name))?.name ?? piece,
      'Cost price': 14, 'Selling price': 20, 'MRP': 20, ...(carton ? { 'Pack unit': carton, 'Pack qty': 24, 'Pack price': 450 } : {}), 'Track expiry': 'Yes', 'Expiry date': '2027-03',
      ...(x.stores[0] ? { [stockCol(x.stores[0].name)]: 48 } : {}), ...(x.stores[1] ? { [stockCol(x.stores[1].name)]: 240 } : {}) },
  ];
  for (const e of examples) {
    const row = ws.addRow(cols.map((h) => h === 'SKU' ? EXAMPLE : e[h] ?? ''));
    row.font = { italic: true, color: GREY };
  }
  listsSheet(wb, x, ws, col);
  howSheet(wb);
  return wb;
}

const SHOW = z.enum(['all', 'low', 'out', 'inactive', 'every']).default('all');
async function exportBook(c: Db, show: z.infer<typeof SHOW>, q: string) {
  const x = await loadCtx(c);
  const where = { all: 'v.is_active AND p.is_active', every: 'true', inactive: 'NOT (v.is_active AND p.is_active)',
    low: 'v.is_active AND p.is_active AND v.stock_quantity > 0 AND v.stock_quantity <= v.reorder_level', out: 'v.is_active AND p.is_active AND v.stock_quantity = 0' }[show];
  const rows = (await c.query(`SELECT v.sku, v.cost_price::float, v.stock_quantity, v.reorder_level, v.is_active AND p.is_active AS active, p.name, p.model_code, p.category_id::int,
      p.track_batch, s.name AS supplier, mu.name AS mname, mu.size::float AS msize,
      (SELECT json_object_agg(vv.attribute_id, av.value) FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id WHERE vv.variant_id = v.id) AS opts,
      (SELECT json_agg(json_build_object('unit', u.name, 'quantity', vu.quantity, 'price', vu.selling_price::float, 'barcode', vu.barcode, 'mrp', vu.mrp::float,
         'next', (SELECT w.new_price::float FROM price_changes w WHERE w.variant_unit_id = vu.id AND w.status = 'waiting')) ORDER BY vu.quantity)
         FROM variant_units vu JOIN units u ON u.id = vu.unit_id WHERE vu.variant_id = v.id) AS units,
      (SELECT json_object_agg(l.warehouse_id, l.quantity) FROM stock_levels l WHERE l.variant_id = v.id) AS stock
    FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN units mu ON mu.id = p.measure_unit_id
    WHERE ${where} AND ($1 = '' OR concat_ws(' ', p.name, v.sku, (SELECT name FROM categories WHERE id = p.category_id),
      (SELECT string_agg(av.value, ' / ') FROM variant_values vv JOIN attribute_values av ON av.id = vv.attribute_value_id WHERE vv.variant_id = v.id)) ILIKE '%' || $1 || '%')
    ORDER BY p.name, v.sku`, [q.trim()])).rows;
  const wb = new ExcelJS.Workbook();
  const { ws, cols, col } = productSheet(wb, x, true);
  const paths = new Map(x.cats.map((k) => [k.id, k.path]));
  for (const r of rows) {
    const per = r.msize ?? 1;
    const base = r.units[0], pack = r.msize ? undefined : r.units.find((u: { quantity: number }) => u.quantity > 1);
    const amt = (n: number) => r.msize ? Math.round((n / per) * 1000) / 1000 : n;
    const cost = Math.round(r.cost_price * per * 100) / 100;
    const e: Record<string, string | number> = {
      'SKU': r.sku, 'Product name': r.name, 'Category': paths.get(r.category_id) ?? '', 'Model code': r.model_code,
      'Base unit': r.mname ?? base.unit, 'Cost price': cost, 'Selling price': base.price, 'MRP': base.mrp ?? '', 'Barcode': base.barcode ?? '',
      'Pack unit': pack?.unit ?? '', 'Pack qty': pack?.quantity ?? '', 'Pack price': pack?.price ?? '', 'Pack barcode': pack?.barcode ?? '',
      'Supplier': r.supplier ?? '', 'Track expiry': r.track_batch ? 'Yes' : 'No', 'Min stock': r.reorder_level,
      'Total stock': amt(r.stock_quantity), 'Stock value': Math.round(r.stock_quantity * r.cost_price * 100) / 100,
      'Margin %': base.price ? Math.round(((base.price - cost) / base.price) * 100) : 0,
      'Status': !r.active ? 'Inactive' : r.stock_quantity === 0 ? 'Out of stock' : r.stock_quantity <= r.reorder_level ? 'Low' : 'Active',
      'Next price': base.next ?? '',
    };
    for (const a of x.attrs) e[a.name] = r.opts?.[a.id] ?? '';
    for (const s of x.stores) e[stockCol(s.name)] = amt(Number(r.stock?.[s.id] ?? 0));
    ws.addRow(cols.map((h) => e[h] ?? ''));
  }
  listsSheet(wb, x, ws, col);
  howSheet(wb);
  return { wb, count: rows.length };
}

async function sendBook(res: express.Response, wb: ExcelJS.Workbook, name: string) {
  res.setHeader('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('content-disposition', `attachment; filename="${name}"`);
  res.end(Buffer.from(await wb.xlsx.writeBuffer()));
}

// ---------- Routes ----------
const raw = express.raw({ type: () => true, limit: '10mb' });
const opts = (req: Request) => {
  const q = z.object({ mode: z.enum(['new', 'update']).default('new'), create: z.string().optional(), decide: z.string().default(''), name: z.string().max(200).default('') }).parse(req.query);
  const decide = new Map<number, Decision>();
  for (const p of q.decide.split(',').filter(Boolean)) { const [n, d] = p.split(':'); if (['add', 'update', 'skip'].includes(d)) decide.set(Number(n), d as Decision); }
  return { mode: q.mode, create: q.create === '1', decide, name: q.name };
};
const needOn = async () => { if (!(await featureOn(pool, 'product_import'))) fail(409, 'Product import is off in Setup → Features'); };

export function registerImport(app: Express) {
  app.get('/api/products/template', async (_req, res) => sendBook(res, await template(pool), 'sku-pos-products-template.xlsx'));

  app.get('/api/products/export', async (req, res) => {
    const q = z.object({ show: SHOW, q: z.string().default('') }).parse(req.query);
    const { wb } = await exportBook(pool, q.show, q.q);
    sendBook(res, wb, `sku-pos-products-${new Date().toISOString().slice(0, 10)}.xlsx`);
  });

  app.post('/api/products/import/check', raw, async (req, res) => {
    await needOn();
    const o = opts(req);
    const x = await loadCtx(pool);
    const r = await check(pool, x, await readFile(req.body as Buffer, x), o);
    res.json({ rows: r.rows, counts: r.counts, missing: r.missing, value: r.value });
  });

  app.post('/api/products/import', raw, async (req, res) => {
    await needOn();
    const o = opts(req);
    const by = preparedBy(req);
    const out = await tx(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('product_import'))");
      return save(c, await readFile(req.body as Buffer, await loadCtx(c)), o, by, o.name);
    });
    res.status(201).json(out);
  });

  app.get('/api/products/imports', async (_req, res) => {
    res.json((await pool.query('SELECT * FROM product_imports ORDER BY id DESC LIMIT 30')).rows);
  });
}
