// Setup → Features: optional parts of the system, each switched on or off for the shop, optionally per branch,
// with its own rules. Off only stops new use; nothing recorded is changed. Tables: shop_settings.features /
// feature_rules, branches.features, feature_changes (migration 013).
import type { Express } from 'express';
import { z } from 'zod';
import { pool, tx } from '../core/db.js';
import { type Db, preparedBy } from '../inventory/stock.js';
import { fail, id } from '../core/util.js';
import { approveHere } from '../core/devices.js';

// built: false = shown as coming in a later update. branch: a branch may differ from the shop.
export const FEATURES = {
  customer_payments: { name: 'Customer payments', branch: false, built: true },
  unpaid_bills: { name: 'Unpaid bill control', branch: false, built: true },
  restricted_items: { name: 'Restricted items', branch: true, built: true },
  customer_display: { name: 'Customer display', branch: true, built: true },
  weighing_scale: { name: 'Weighing scale', branch: true, built: true },
  device_lock: { name: 'Approved devices', branch: false, built: true },
  scan_shop: { name: 'Scan as you shop', branch: true, built: true },
  labels: { name: 'Labels', branch: true, built: true },
  reorder: { name: 'Re-order suggestions', branch: false, built: true },
  price_check: { name: 'Price check on cost change', branch: false, built: true },
  price_wait: { name: 'New prices wait for drawer closing', branch: false, built: true },
  split_delivery: { name: 'Split deliveries to branches', branch: false, built: true },
  product_import: { name: 'Product import', branch: false, built: true },
  offline_till: { name: 'Offline till', branch: true, built: true },
} as const;
export type Feature = keyof typeof FEATURES;
const KEYS = Object.keys(FEATURES) as [Feature, ...Feature[]];

// One label layout: a roll of labels w×h mm, or an A4 sheet of N labels; the lines shown, in order; what is printed big.
const FIELDS = ['shop', 'name', 'second', 'options', 'pack', 'price', 'old_price', 'mrp', 'unit_price', 'until', 'barcode', 'sku', 'batch', 'expiry', 'note'] as const;
const layout = (size: string, lines: (typeof FIELDS)[number][], big: 'price' | 'name' | 'options' = 'price') => z.object({
  paper: z.enum(['roll', 'a4']).default('roll'),
  size: z.string().regex(/^\d{2,3}x\d{2,3}$/).refine((s) => s.split('x').every((n) => +n >= 15 && +n <= 150), 'Label size is 15 to 150 mm').default(size),
  sheet: z.coerce.number().int().refine((n) => [21, 24, 40, 65].includes(n)).default(24),
  lines: z.array(z.enum(FIELDS)).default(lines),
  big: z.enum(['price', 'name', 'options']).default(big),
}).default({});

const RULES = {
  customer_payments: z.object({
    at_till: z.boolean().default(true),                                  // cashiers take payments at the till
    overpay: z.enum(['advance', 'ask', 'change']).default('advance'),    // more than owed: keep, ask, or give change
    unique_ref: z.boolean().default(true),                               // one bKash / card number used once
    check_mobile: z.boolean().default(false),                            // mobile payments wait to be ticked
  }),
  unpaid_bills: z.object({
    flag_minutes: z.coerce.number().int().min(10).max(240).default(30),  // a held bill older than this is flagged
    on_close: z.enum(['warn', 'block']).default('warn'),               // this counter's unpaid bills at drawer closing
    reason_required: z.boolean().default(true),                         // why a bill is cleared or deleted
    record_always: z.boolean().default(true),                           // record cancelled bills even when approval is Off
  }),
  restricted_items: z.object({
    types: z.object({ age: z.boolean().default(true), rx: z.boolean().default(false), buyer: z.boolean().default(false),
      qty: z.boolean().default(false), hours: z.boolean().default(false), note: z.boolean().default(true) }).default({}),
    default_age: z.coerce.number().int().min(1).max(99).default(18),
    branch_age: z.record(z.string().regex(/^\d+$/), z.coerce.number().int().min(1).max(99)).default({}), // a branch's own minimum age
    confirm: z.enum(['ask', 'pin']).default('ask'),     // the cashier confirms, or a manager PIN
    once_per_bill: z.boolean().default(true),           // one age answer covers every item on the bill
    qty_per_day: z.boolean().default(false),            // the quantity limit also counts the customer's other bills today
  }),
  customer_display: z.object({
    lines: z.boolean().default(true),                     // each item line, or the total only
    savings: z.boolean().default(true),                   // money saved by offers and discounts
    name_points: z.boolean().default(true),               // the customer's first name and points
    welcome: z.string().trim().max(80).default('Welcome'),
    offers: z.boolean().default(true),                    // today's offers while nobody is buying
    offer_seconds: z.coerce.number().int().min(3).max(30).default(5),
    offer_count: z.coerce.number().int().min(1).max(10).default(5),
    clock: z.boolean().default(true),
    thanks_seconds: z.coerce.number().int().min(3).max(60).default(10),
  }),
  weighing_scale: z.object({
    ways: z.object({ hand: z.boolean().default(true), sticker: z.boolean().default(true), live: z.boolean().default(false), station: z.boolean().default(false) }).default({}),
    hand_written: z.enum(['allow', 'pin', 'off']).default('allow'),        // weight written by hand at the till
    prefix: z.string().regex(/^2[0-9]?$/).default('2'),                   // sticker barcodes start with this (EAN-13 in-store range)
    code_len: z.coerce.number().int().min(4).max(6).default(5),           // digits of the item's scale code
    carries: z.enum(['weight', 'price']).default('weight'),               // the sticker's number: weight in g, or price in paisa
    price_wins: z.enum(['today', 'sticker', 'ask']).default('today'),     // our own sticker printed at an older price
    sticker_hours: z.coerce.number().int().min(0).max(168).default(24),    // our own sticker can be sold for this long (0 = no limit)
    twice: z.enum(['warn', 'block']).default('block'),                     // the same scale sticker twice on one bill
    own_barcode: z.enum(['code128', 'ean13']).default('code128'),          // our stickers: numbered (sell once) or the scale layout
    label_size: z.enum(['40x30', '50x30', '58x40', '60x40']).default('50x30'),
    label_lines: z.array(z.enum(['shop', 'item', 'weight', 'price', 'total', 'packed', 'use_by', 'staff', 'note'])).default(['shop', 'item', 'weight', 'price', 'total', 'packed', 'use_by']),
    label_note: z.string().trim().max(40).default(''),
    label_big: z.enum(['name', 'total', 'both']).default('total'),
    rounding: z.coerce.number().int().refine((n) => [1, 50, 100].includes(n)).default(1),  // paisa: 0.01, 0.50 or 1 Tk
    baud: z.coerce.number().int().refine((n) => [1200, 2400, 4800, 9600, 19200, 38400, 115200].includes(n)).default(9600),
    request: z.enum(['none', 'W', 'P', 'ENQ']).default('none'),            // what the till sends to ask the scale for a reading
    stable_ms: z.coerce.number().int().min(0).max(3000).default(600),      // the same reading this long counts as steady
  }),
  scan_shop: z.object({
    ways: z.object({ devices: z.boolean().default(true), phone: z.boolean().default(false) }).default({}), // shop scanners, customers' own phones
    who: z.enum(['anyone', 'phone', 'members', 'trusted']).default('phone'),     // who may start a basket
    member_group_id: z.coerce.number().int().positive().nullable().default(null), // members = this customer group
    max_items: z.coerce.number().int().min(1).max(500).default(60),
    max_bill: z.coerce.number().min(1).max(1e8).default(10000),
    expire_hours: z.coerce.number().int().min(1).max(24).default(3),            // no activity this long = abandoned
    spot_normal: z.coerce.number().int().min(0).max(100).default(20),            // % of Normal baskets spot checked
    spot_trusted: z.coerce.number().int().min(0).max(100).default(5),
    spot_items: z.coerce.number().int().min(1).max(20).default(3),
    full_removals: z.coerce.number().int().min(1).max(100).default(5),           // more removals than this = full check
    full_bill: z.coerce.number().min(0).max(1e8).default(5000),                  // a bill over this = full check (0 = never)
    reweigh_over: z.coerce.number().min(0).max(1e8).default(300),                // a weighed line over this is always reweighed
    reweigh_pct: z.coerce.number().min(0).max(20).default(2),                    // allowed difference on a reweigh
    to_normal: z.coerce.number().int().min(1).max(100).default(2),               // clean checks: New → Normal
    to_trusted: z.coerce.number().int().min(1).max(500).default(10),             // clean checks: Normal → Trusted
    watch_days: z.coerce.number().int().min(1).max(365).default(30),
    marks: z.record(z.string().regex(/^\d+$/), z.object({ counter: z.boolean().optional(), tag: z.boolean().optional(), theft: z.boolean().optional() })).default({}), // per category
    langs: z.array(z.enum(['en', 'bn', 'ar'])).min(1).default(['en', 'bn']),     // shopper page languages, first = default
    address: z.string().trim().max(200).default(''),                              // the address phones open (poster QR)
    wifi_name: z.string().trim().max(32).default(''),
    wifi_pass: z.string().max(63).default(''),
    privacy_days: z.coerce.number().int().min(7).max(3650).default(90),           // basket history kept this long
  }),
  labels: z.object({
    own_code: z.enum(['ean13', 'code128']).default('ean13'),                     // barcode given to items without one
    prefix: z.string().regex(/^2[0-9]$/).default('21'),                           // in-store EAN-13 range 20–29
    auto_barcode: z.enum(['save', 'button']).default('save'),                     // when a new product is saved, or only on "Make barcodes"
    price: z.enum(['normal', 'offer']).default('offer'),                          // offer price with the old one crossed out
    unit_price: z.enum(['off', 'per_1', 'per_100']).default('per_1'),            // per kg / L / m, or per 100 g / 100 ml
    mrp: z.boolean().default(true),                                               // the MRP line where an MRP is entered
    second_name: z.boolean().default(false),                                      // the name in a second language
    words: z.enum(['en', 'bn', 'ar']).default('en'),                              // fixed words on the label (MRP, Use by…)
    note: z.string().trim().max(40).default(''),
    queue: z.object({ price: z.boolean().default(true), offer: z.boolean().default(true), new: z.boolean().default(true), received: z.boolean().default(true) }).default({}),
    layouts: z.object({ sticker: layout('38x25', ['name', 'options', 'price', 'barcode']), shelf: layout('60x40', ['name', 'options', 'price', 'old_price', 'unit_price', 'mrp', 'until', 'barcode']),
      tag: layout('40x60', ['shop', 'name', 'options', 'price', 'barcode', 'sku'], 'options'), carton: layout('100x50', ['name', 'options', 'pack', 'barcode', 'sku'], 'name') }).default({}),
  }),
  reorder: z.object({
    lookback: z.coerce.number().int().refine((n) => [14, 28, 56, 90].includes(n)).default(28),   // days of sales
    recent: z.enum(['off', 'mild', 'strong']).default('mild'),                                    // the last 7 days count more
    skip_out: z.boolean().default(true),                                                          // sold-out days are left out
    safety_days: z.coerce.number().int().min(0).max(14).default(3),
    lead_days: z.coerce.number().int().min(0).max(30).default(3),                                 // supplier without its own
    gap_days: z.coerce.number().int().refine((n) => [1, 3, 7, 14].includes(n)).default(7),        // order every … days (no order days set)
    new_days: z.coerce.number().int().refine((n) => [7, 14, 30].includes(n)).default(14),
    slow_week: z.coerce.number().refine((n) => [0.5, 1, 2].includes(n)).default(1),               // fewer a week = slow: min / max
    round: z.enum(['always', 'half']).default('always'),                                          // whole packs
    shelf_pct: z.coerce.number().int().min(50).max(100).default(80),                              // short-life: at most this % of what sells before expiry
    dashboard: z.boolean().default(true),
  }),
  price_check: z.object({
    rise_pct: z.coerce.number().refine((n) => [0, 2, 5, 10].includes(n)).default(2),            // ask when the cost rises more than this
    round_to: z.enum(['none', '1', '5', '10', '9']).default('1'),                                // suggested price: as is, whole, …5/…0, …0, …9
    tell_drop: z.boolean().default(false),                                                       // also ask when the cost falls
  }),
  price_wait: z.object({
    lower: z.enum(['now', 'wait']).default('now'),                                               // lower prices start at once
    pin_start: z.boolean().default(true),                                                        // "Start now" needs the manager PIN
    stale_hours: z.coerce.number().int().refine((n) => [12, 18, 24, 36].includes(n)).default(18), // warn when a drawer stays open longer
  }),
  offline_till: z.object({
    hours: z.coerce.number().int().refine((n) => [4, 8, 24, 48].includes(n)).default(24), // stop offline selling after this long without the server
    bills: z.coerce.number().int().refine((n) => [100, 300, 500].includes(n)).default(500), // or this many bills waiting on one counter
  }),
  split_delivery: z.object({
    method: z.enum(['need', 'share', 'keep']).default('need'),                                   // how the split is suggested
    shares: z.record(z.string().regex(/^\d+$/), z.coerce.number().min(0).max(100)).default({}),  // warehouse id → % (method share)
    cartons: z.enum(['never', 'piece']).default('never'),                                        // split a carton when it is also sold by the piece
    confirm: z.boolean().default(true),                                                          // the branch confirms what arrived
  }),
} satisfies Partial<Record<Feature, z.ZodTypeAny>>;
const LABEL: Record<string, string> = { at_till: 'Take payments at the till', overpay: 'More than owed', unique_ref: 'Use a reference only once', check_mobile: 'Mobile payments to check',
  flag_minutes: 'Flag held bills after (min)', types: 'Check types', default_age: 'Minimum age', branch_age: 'Branch ages',
  confirm: 'Confirm by', once_per_bill: 'Ask once per bill', qty_per_day: 'Count the whole day', on_close: 'At drawer closing', reason_required: 'Reason needed', record_always: 'Record cancelled bills',
  lines: 'Show item lines', savings: 'Show money saved', name_points: 'Show name and points', welcome: 'Welcome line', offers: "Show today's offers",
  ways: 'Ways of weighing', hand_written: 'Hand-written weight', prefix: 'Sticker starts with', code_len: 'Scale code digits', carries: 'Sticker carries',
  price_wins: 'Price on old stickers', sticker_hours: 'Sticker valid (hours)', twice: 'Same sticker twice', own_barcode: 'Our sticker barcode', label_size: 'Label size',
  label_lines: 'Label lines', label_note: 'Label note', label_big: 'Large text on label', rounding: 'Round weighed lines to', baud: 'Scale speed (baud)', request: 'Ask the scale with',
  stable_ms: 'Steady reading (ms)', hours: 'Offline for at most (h)', bills: 'Bills waiting at most',
  who: 'Who may use it', member_group_id: 'Members group', max_items: 'Most items per basket', max_bill: 'Highest bill per basket', expire_hours: 'Basket expires after (h)',
  spot_normal: 'Spot check Normal (%)', spot_trusted: 'Spot check Trusted (%)', spot_items: 'Items to check', full_removals: 'Full check after removals', full_bill: 'Full check over',
  reweigh_over: 'Reweigh weighed items over', reweigh_pct: 'Reweigh difference (%)', to_normal: 'Clean checks to Normal', to_trusted: 'Clean checks to Trusted', watch_days: 'Watch lasts (days)',
  marks: 'Category marks', langs: 'Shopper languages', address: 'Shopper page address', wifi_name: 'Wifi name', wifi_pass: 'Wifi password', privacy_days: 'Keep basket history (days)',
  own_code: 'Barcode for items without one', auto_barcode: 'Give barcodes', price: 'Price on labels', unit_price: 'Price per unit', mrp: 'MRP line', second_name: 'Second-language name',
  words: 'Label words', note: 'Label note', queue: 'Add to Labels to print', layouts: 'Label layouts',
  lookback: 'Look back over (days)', recent: 'Recent days count more', skip_out: 'Leave out sold-out days', safety_days: 'Safety stock (days)', lead_days: 'Default delivery days',
  gap_days: 'Default order gap (days)', new_days: 'New items for (days)', slow_week: 'Slow below (a week)', round: 'Round to packs', shelf_pct: 'Short-life limit (%)', dashboard: 'Running-out card',
  rise_pct: 'Ask when cost rises over (%)', round_to: 'Round suggested price', tell_drop: 'Also ask when cost falls',
  lower: 'Lower prices start', pin_start: 'Start now needs PIN', stale_hours: 'Warn when a drawer is open over (h)',
  method: 'Suggest the split', shares: 'Fixed shares (%)', cartons: 'Split cartons',
  offer_seconds: 'Seconds per offer', offer_count: 'Offers shown', clock: 'Show the clock', thanks_seconds: 'Thank-you screen (s)' };
export type PaymentRules = z.infer<typeof RULES.customer_payments>;

async function state(c: Db) {
  return (await c.query('SELECT features, feature_rules FROM shop_settings')).rows[0] as { features: Record<string, boolean>; feature_rules: Record<string, unknown> };
}

/** Whether a feature is on for a branch (its own setting, else the shop's). Unbuilt features are always off. */
export async function featureOn(c: Db, key: Feature, branchId?: number | null) {
  if (!FEATURES[key].built) return false;
  const s = await state(c);
  if (branchId && FEATURES[key].branch) {
    const own = (await c.query('SELECT features -> $2 AS v FROM branches WHERE id = $1', [branchId, key])).rows[0]?.v;
    if (typeof own === 'boolean') return own;
  }
  return Boolean(s.features[key]);
}

export async function featureRules<K extends keyof typeof RULES>(c: Db, key: K): Promise<z.infer<typeof RULES[K]>> {
  return RULES[key].parse((await state(c)).feature_rules[key] ?? {});
}

/** The payment rules when the feature is on, else null (none of them apply). */
export const unpaidRules = async (c: Db) => (await featureOn(c, 'unpaid_bills')) ? featureRules(c, 'unpaid_bills') : null;
export const paymentRules = async (c: Db) => (await featureOn(c, 'customer_payments')) ? featureRules(c, 'customer_payments') : null;

/** Every feature as one branch sees it (the till uses this). */
export async function featuresFor(c: Db, branchId: number | null) {
  return Object.fromEntries(await Promise.all(KEYS.map(async (k) => [k, await featureOn(c, k, branchId)]))) as Record<Feature, boolean>;
}

// What stops, and what stays, if a feature is turned off: shown before the switch moves.
async function impact(c: Db, key: Feature): Promise<string> {
  if (key === 'customer_payments') {
    const n = Number((await c.query('SELECT count(*) AS n FROM customer_receipts WHERE till_id IS NOT NULL AND voided_at IS NULL')).rows[0].n);
    const p = Number((await c.query(`SELECT (SELECT count(*) FROM customer_receipts WHERE check_status = 'pending' AND voided_at IS NULL)
      + (SELECT count(*) FROM sale_payments WHERE check_status = 'pending') AS n`)).rows[0].n);
    return `Cashiers stop taking payments at the till and the payment rules stop. ${n} payment${n === 1 ? '' : 's'} already taken stay as they are`
      + `${p ? `, and ${p} waiting to be checked stay in the list` : ''}. Customers can still pay in Sales → Customers.`;
  }
  if (key === 'unpaid_bills') return 'Held bills are no longer flagged or checked at drawer closing, and cleared bills are recorded only when manager approval asks. Records already made stay in Approvals at the till.';
  if (key === 'restricted_items') return 'The till stops asking. The marks on categories and products are kept, so turning it back on works at once. Checks already recorded stay in Approvals at the till.';
  if (key === 'customer_display') return 'The Customer screen button goes away and open customer screens show that it is off. Nothing recorded changes; the payment QR pictures are kept.';
  if (key === 'weighing_scale') {
    const n = Number((await c.query('SELECT count(*) AS n FROM products WHERE measure_unit_id IS NOT NULL')).rows[0].n);
    return `Stickers stop being read and the Weigh & label counter closes. ${n} item${n === 1 ? '' : 's'} sold by measure can still be sold with a hand-written weight. Bills and stickers already made stay as they are.`;
  }
  if (key === 'device_lock') return 'Any device on the shop network can open the whole system again, without approval. The list of devices is kept, so turning it back on works at once.';
  if (key === 'scan_shop') {
    const n = Number((await c.query("SELECT count(*) AS n FROM baskets WHERE status IN ('open', 'finished', 'at_till')")).rows[0].n);
    return `No new baskets can start. ${n} basket${n === 1 ? '' : 's'} already started can still be paid at a till. Baskets, checks and trust levels already recorded stay as they are.`;
  }
  if (key === 'reorder') return 'Buying → What to buy and the running-out card go away, and automations that order stop running. Purchase orders already made stay as they are.';
  if (key === 'price_check') return 'At receiving, only prices that fall below your minimum profit are asked about, as before. The record of cost changes is kept.';
  if (key === 'price_wait') return 'New prices start as soon as they are saved. Prices already waiting still start at the next drawer closing or delivery, or with Start now.';
  if (key === 'split_delivery') return 'Receiving puts everything into the one store chosen, as before. Transfers already made from deliveries stay, and can still be confirmed.';
  if (key === 'offline_till') return 'Counters stop selling when the server can\'t be reached. Bills already made offline are still sent and saved.';
  if (key === 'product_import') return 'The Import button goes away. Products and opening stock already imported stay, and the import history is kept. Export keeps working.';
  if (key === 'labels') return 'Label buttons and the Labels to print list go away. Barcodes already given and labels already printed keep working at the till; the print record is kept.';
  return 'Nothing has been recorded with it yet.';
}

// Customers' phones and shop scanners must never reach the staff system: Scan as you shop needs Approved devices.
async function lockRules(c: Db, key: Feature, on: boolean) {
  if (key === 'scan_shop' && on && !(await featureOn(c, 'device_lock'))) fail(409, 'Turn on Approved devices first, so shoppers can open only the shopping page');
  if (key === 'device_lock' && !on && ((await featureOn(c, 'scan_shop'))
    || (await c.query("SELECT 1 FROM branches WHERE (features ->> 'scan_shop')::boolean IS TRUE")).rowCount)) fail(409, 'Turn off Scan as you shop first: it needs Approved devices');
}

const log = (c: Db, feature: string, change: string, by: string, branchId: number | null = null) =>
  c.query('INSERT INTO feature_changes (feature, branch_id, change, changed_by) VALUES ($1, $2, $3, $4)', [feature, branchId, change.slice(0, 200), by]);

export function registerFeatures(app: Express) {
  app.get('/api/features', async (_req, res) => {
    const s = await state(pool);
    res.json({
      features: KEYS.map((k) => ({ key: k, ...FEATURES[k], on: FEATURES[k].built && Boolean(s.features[k]) })),
      rules: Object.fromEntries(Object.entries(RULES).map(([k, r]) => [k, r.parse(s.feature_rules[k] ?? {})])),
      branches: (await pool.query('SELECT id, name, features FROM branches WHERE is_active ORDER BY id')).rows,
      changes: (await pool.query(`SELECT f.*, b.name AS branch FROM feature_changes f LEFT JOIN branches b ON b.id = f.branch_id ORDER BY f.id DESC LIMIT 30`)).rows,
    });
  });

  app.get('/api/features/:key/impact', async (req, res) => {
    res.json({ text: await impact(pool, z.enum(KEYS).parse(req.params.key)) });
  });

  // Shop-wide on/off.
  app.post('/api/features', async (req, res) => {
    const b = z.object({ key: z.enum(KEYS), on: z.boolean() }).parse(req.body);
    if (!FEATURES[b.key].built) fail(409, `${FEATURES[b.key].name} comes in a later update`);
    await tx(async (c) => {
      const was = Boolean((await state(c)).features[b.key]);
      if (was === b.on) return;
      await lockRules(c, b.key, b.on);
      // Approved devices: the device that turns it on is the first approved one, so nobody is locked out.
      if (b.key === 'device_lock' && b.on) await approveHere(c, req, res);
      await c.query(`UPDATE shop_settings SET features = features || jsonb_build_object($1::text, $2::boolean)`, [b.key, b.on]);
      await log(c, b.key, `Turned ${b.on ? 'on' : 'off'}`, preparedBy(req));
    });
    res.status(204).end();
  });

  // One branch: follow the shop (null), or on / off there only.
  app.post('/api/features/branch', async (req, res) => {
    const b = z.object({ key: z.enum(KEYS), branch_id: id, on: z.boolean().nullable() }).parse(req.body);
    if (!FEATURES[b.key].built) fail(409, `${FEATURES[b.key].name} comes in a later update`);
    if (!FEATURES[b.key].branch) fail(400, `${FEATURES[b.key].name} is the same in every branch`);
    await tx(async (c) => {
      const r = await c.query(`UPDATE branches SET features = CASE WHEN $3::boolean IS NULL THEN features - $2::text ELSE features || jsonb_build_object($2::text, $3::boolean) END
        WHERE id = $1 RETURNING name`, [b.branch_id, b.key, b.on]);
      if (!r.rowCount) fail(404, 'Branch not found');
      await log(c, b.key, b.on === null ? 'Same as shop' : `Turned ${b.on ? 'on' : 'off'} for this branch`, preparedBy(req), b.branch_id);
    });
    res.status(204).end();
  });

  app.post('/api/features/rules', async (req, res) => {
    const key = z.enum(Object.keys(RULES) as [keyof typeof RULES]).parse(req.body?.key);
    const rules = RULES[key].parse(req.body?.rules ?? {});
    await tx(async (c) => {
      const was = RULES[key].parse((await state(c)).feature_rules[key] ?? {}) as Record<string, unknown>;
      const changed = Object.keys(rules).filter((k) => JSON.stringify((rules as Record<string, unknown>)[k]) !== JSON.stringify(was[k]));
      if (!changed.length) return;
      await c.query(`UPDATE shop_settings SET feature_rules = feature_rules || jsonb_build_object($1::text, $2::jsonb)`, [key, JSON.stringify(rules)]);
      const say = (v: unknown) => v === true ? 'on' : v === false ? 'off' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      await log(c, key, changed.map((k) => `${LABEL[k] ?? k}: ${say((rules as Record<string, unknown>)[k])}`).join(', '), preparedBy(req));
    });
    res.json(rules);
  });
}
