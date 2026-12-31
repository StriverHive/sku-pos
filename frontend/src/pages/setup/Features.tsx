// Setup → Features: optional parts of the system. Each one is switched on or off for the shop (and, where it makes
// sense, per branch), with its own rules. Turning one off only stops new use; nothing recorded is changed.
import { useEffect, useState } from 'react';
import { api, tk, type LabelLine, type ScaleRules, type Sticker } from '../../app/api';
import { labelHtml, ScaleButton, useScale } from '../sales/Weigh';
import { ask } from '../../components/Dialog';
import { Row, Section, Segmented } from './Rules';
import { openCustomerScreen } from '../sales/CustomerScreen';
import { ScanCard, type ScanRules } from './ScanShop';
import { LabelCard, type LabelRules } from '../inventory/Labels';
import { ReorderCard, type ReorderRules } from '../purchasing/Reorder';
import { SplitCard, type SplitRules } from '../purchasing/Split';
import { PriceCheckCard, PriceWaitCard, type PriceCheckRules, type PriceWaitRules } from '../inventory/Prices';

type Feature = { key: string; name: string; branch: boolean; built: boolean; on: boolean };
type PayRules = { at_till: boolean; overpay: 'advance' | 'ask' | 'change'; unique_ref: boolean; check_mobile: boolean };
type UnpaidRules = { flag_minutes: number; on_close: 'warn' | 'block'; reason_required: boolean; record_always: boolean };
type Types = { age: boolean; rx: boolean; buyer: boolean; qty: boolean; hours: boolean; note: boolean };
type RestrictRules = { types: Types; default_age: number; branch_age: Record<string, number>; confirm: 'ask' | 'pin'; once_per_bill: boolean; qty_per_day: boolean };
type DisplayRules = { lines: boolean; savings: boolean; name_points: boolean; welcome: string; offers: boolean; offer_seconds: number; offer_count: number; clock: boolean; thanks_seconds: number };
type OfflineRules = { hours: number; bills: number };
type Data = { features: Feature[]; rules: { customer_payments: PayRules; unpaid_bills: UnpaidRules; restricted_items: RestrictRules; customer_display: DisplayRules; weighing_scale: ScaleRules; scan_shop: ScanRules; labels: LabelRules; reorder: ReorderRules; price_check: PriceCheckRules; price_wait: PriceWaitRules; split_delivery: SplitRules; offline_till: OfflineRules }; branches: { id: number; name: string; features: Record<string, boolean> }[];
  changes: { id: number; feature: string; branch: string | null; change: string; changed_by: string; created_at: string }[] };

const ABOUT: Record<string, { about: string; on: string; off: string }> = {
  customer_payments: { about: 'Customers pay off Credit and installments by cash, bKash or card, at the till or in the back office.',
    on: 'Cashiers take payments at the till by any payment method', off: 'The till stops taking payments; Sales → Customers still can' },
  unpaid_bills: { about: 'Catches bills that were started but never paid: long-waiting held bills, bills cleared at the till, and drawers closed with bills still open.',
    on: 'Flags, checks at closing and records cancelled bills', off: 'No flags or checks; cancelled bills recorded only when approval asks' },
  restricted_items: { about: 'Items that need a check before they are sold: an age check for cigarettes, a prescription for medicines, the buyer recorded for chemicals, a limit per bill. Mark them in Setup → Product structure or on the product.',
    on: 'The till asks for marked items', off: 'The till never asks; marks on items are kept' },
  customer_display: { about: 'A second screen facing the customer shows each item as it is scanned, the money saved, the total, a QR to pay by bKash and the change. While nobody is buying it shows your shop name, a welcome line and today\'s offers.',
    on: 'The till has a Customer screen button', off: 'No customer screen' },
  weighing_scale: { about: 'Sell loose rice, vegetables, fish, sweets, cloth or oil by weight, length or volume. Works with a plain scale (weight written by hand), stickers from any label scale, a scale on a cable, or our own Weigh & label counter that prints stickers. Items get "Sold by: per kg" in Products; units come from Setup → Units.',
    on: 'The till weighs and reads scale stickers', off: 'Stickers are not read; weighed items take a hand-written weight' },
  device_lock: { about: 'Only computers, tablets and shop scanners you approve can open SKU POS. A new device shows a code; type it in Setup → Devices. Needed before customers use your wifi or shop scanners, so a shopper can open only the shopping page.',
    on: 'Unapproved devices see a code instead of the system', off: 'Any device on the shop network opens everything' },
  scan_shop: { about: "Customers scan items while they shop, on a shop scanner or their own phone, and pay at the Scan & go counter: the till opens the whole basket at once. The till decides spot checks by trust level, and a check that finds unscanned items is recorded. Needs Approved devices.",
    on: 'Shoppers can scan their own basket', off: 'No new baskets; open ones can still be paid' },
  price_check: { about: 'When a delivery costs more (or less) than before, the receiving screen asks whether to change the selling price, with a suggestion that keeps your profit. Every changed cost is recorded in Buying → Cost changes.',
    on: 'Asks on cost rises over your limit', off: 'Asks only when profit falls below the minimum' },
  price_wait: { about: 'A new selling price waits while any drawer is open, so every counter sells at one price, and starts when the last drawer closes. An item with no stock starts its new price with the next delivery. Bills always keep the price they were sold at.',
    on: 'New prices start after drawer closing', off: 'New prices start as soon as they are saved' },
  split_delivery: { about: 'When a delivery arrives at the warehouse, the receiving screen shows how much goes to each branch, filled in from what each needs. The delivery goes into the receiving store; each branch\'s share leaves at once as a transfer that the branch confirms. Only shown when the shop has more than one store.',
    on: 'Receiving shows Where does it go?', off: 'Everything goes into the store chosen' },
  reorder: { about: 'Buying → What to buy lists what to order from each supplier: worked out from how fast each item sells, delivery days, order days and safety stock. Slow sellers and new items use a min / max. Nothing is ordered by itself: you make draft orders, or an automation in Setup → Automations makes them for you to check.',
    on: 'What to buy list, Dashboard card and automations', off: 'No suggestions; automations stop' },
  product_import: { about: 'Add or update many products at once from an Excel or CSV file on Stock → Products. The server checks every row first and shows what is new, what changes, what looks like a duplicate and what is wrong, before anything is saved. Opening stock goes in per store. Export always works.',
    on: 'Import button on Products', off: 'No new imports; past imports stay' },
  offline_till: { about: 'If the counter loses the server, it keeps selling for cash or one card / mobile payment at the prices it last had. Each bill gets its own offline number, is kept on the counter and is sent by itself when the server is back; a bill is never counted twice. Credit, installments, exchanges, discounts and points wait for the server. Counters opened with the counter shortcut (below) can even reload while offline; others must keep the till page open.',
    on: 'The till keeps selling when the server is unreachable', off: 'The till stops selling when the server is unreachable; bills already kept are still sent' },
  labels: { about: 'Price stickers, shelf labels, hang tags and carton labels with a barcode, on a label printer or A4 sheets. Items without a barcode get one. The price always comes from the system and every print is recorded; Stock → Labels to print lists shelf labels whose price changed, new items and deliveries.',
    on: 'Print buttons on Products and deliveries, and the Labels to print list', off: 'No label printing; barcodes already given keep working' },
};
const TYPES: [keyof Types, string, string][] = [
  ['age', 'Age check', 'The cashier confirms the buyer is old enough'], ['rx', 'Prescription', 'Rx number, doctor and patient are recorded'],
  ['buyer', 'Buyer recorded', 'Name and phone kept with the sale'], ['qty', 'Limit per bill', 'Most pieces on one bill'],
  ['hours', 'Selling hours', 'Not sold outside set hours'], ['note', 'Cashier note', 'A short note on the bill line']];
const PRESETS: [string, string, Types][] = [
  ['Superstore', 'Age check, limits and notes', { age: true, rx: false, buyer: false, qty: true, hours: false, note: true }],
  ['Pharmacy', 'Prescriptions, limits and notes', { age: false, rx: true, buyer: false, qty: true, hours: false, note: true }],
  ['Hardware', 'Age check, buyer recorded, notes', { age: true, rx: false, buyer: true, qty: false, hours: false, note: true }]];
const SOON = 'Comes in a later update';
const ONOFF = [[true, 'On'], [false, 'Off']] as const;
const BRANCH = [['shop', 'Same as shop'], ['on', 'On'], ['off', 'Off']] as const;

export function Features() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Data>('/features').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  if (!d) return err ? <div className="err">{err}</div> : null;
  const run = async (f: () => Promise<unknown>) => { setErr(''); try { await f(); await load(); } catch (e) { setErr((e as Error).message); } };

  const turn = (f: Feature, on: boolean) => run(async () => {
    if (!on) {
      const { text } = await api<{ text: string }>(`/features/${f.key}/impact`);
      if (!(await ask(`Turn off ${f.name}? ${text}`, { ok: 'Turn off', danger: true }))) return;
    }
    await api('/features', { key: f.key, on });
  });
  const branch = (f: Feature, id: number, v: 'shop' | 'on' | 'off') =>
    run(() => api('/features/branch', { key: f.key, branch_id: id, on: v === 'shop' ? null : v === 'on' }));
  const pr = d.rules.customer_payments;
  const ur = d.rules.unpaid_bills;
  const setUnpaid = (p: Partial<UnpaidRules>) => run(() => api('/features/rules', { key: 'unpaid_bills', rules: { ...ur, ...p } }));
  const rr = d.rules.restricted_items;
  const setRes = (p: Partial<RestrictRules>) => run(() => api('/features/rules', { key: 'restricted_items', rules: { ...rr, ...p } }));
  const dr = d.rules.customer_display;
  const setDisplay = (p: Partial<DisplayRules>) => run(() => api('/features/rules', { key: 'customer_display', rules: { ...dr, ...p } }));
  const sr = d.rules.weighing_scale;
  const setScale = (p: Partial<ScaleRules>) => run(() => api('/features/rules', { key: 'weighing_scale', rules: { ...sr, ...p } }));
  const scr = d.rules.scan_shop;
  const setScan = (p: Partial<ScanRules>) => run(() => api('/features/rules', { key: 'scan_shop', rules: { ...scr, ...p } }));
  const lr = d.rules.labels;
  const setLabels = (p: Partial<LabelRules>) => run(() => api('/features/rules', { key: 'labels', rules: { ...lr, ...p } }));
  const setPay = (p: Partial<PayRules>) => run(() => api('/features/rules', { key: 'customer_payments', rules: { ...pr, ...p } }));

  return (
    <>
      <div className="page-head"><h1>Features</h1>
        <div className="muted">Turn on only what your shop uses. Turning a feature off stops new use; sales, stock and reports already recorded stay as they are.</div></div>
      {err && <div className="err" role="alert">{err}</div>}
      {d.features.map((f) => (
        <Section key={f.key} title={f.name} about={ABOUT[f.key]?.about ?? ''}>
          <Row label={f.built ? (f.on ? 'Turned on' : 'Turned off') : 'Not available yet'} hint={f.built ? (f.on ? ABOUT[f.key].on : ABOUT[f.key].off) : SOON}>
            <Segmented label={f.name} value={f.on} options={ONOFF} off={f.built ? undefined : [true]}
              tips={{ true: ABOUT[f.key]?.on, false: ABOUT[f.key]?.off }} onChange={(v) => v !== f.on && turn(f, v)} />
          </Row>
          {f.branch && d.branches.length > 1 && d.branches.map((b) => {
            const own = b.features?.[f.key];
            return (
              <Row key={b.id} label={b.name} hint={own === undefined ? `Follows the shop (${f.on ? 'on' : 'off'})` : `This branch only: ${own ? 'on' : 'off'}`}>
                <Segmented label={`${f.name} at ${b.name}`} value={own === undefined ? 'shop' : own ? 'on' : 'off'} options={BRANCH}
                  off={f.built ? undefined : ['on', 'off']} onChange={(v) => branch(f, b.id, v)}
                  tips={{ shop: 'Follows the setting above', on: 'On for this branch only', off: 'Off for this branch only' }} />
              </Row>
            );
          })}
          {f.key === 'customer_payments' && f.on && <>
            <Row label="Take payments at the till" hint="Cash goes into that counter's drawer and counts at closing">
              <Segmented label="Take payments at the till" value={pr.at_till} options={ONOFF} onChange={(v) => setPay({ at_till: v })}
                tips={{ true: 'A Take payment button on the till', false: 'Only in Sales → Customers' }} />
            </Row>
            <Row label="More than owed" hint="What happens to extra money" rec="Keep as advance">
              <Segmented label="More than owed" value={pr.overpay} onChange={(v) => setPay({ overpay: v })}
                options={[['advance', 'Keep as advance'], ['ask', 'Ask'], ['change', 'Give change']]}
                tips={{ advance: 'Used on their next Credit bill', ask: 'The cashier chooses each time', change: 'Extra cash is handed back; bKash and card never pay more than owed' }} />
            </Row>
            <Row label="Use a reference only once" hint="Stops the same bKash or card number being used twice" rec="On">
              <Segmented label="Use a reference only once" value={pr.unique_ref} options={ONOFF} onChange={(v) => setPay({ unique_ref: v })}
                tips={{ true: 'A repeated transaction ID is refused', false: 'Repeats are allowed' }} />
            </Row>
            <Row label="Mobile payments to check" hint="bKash and Nagad payments wait in Sales → Payments to check until ticked">
              <Segmented label="Mobile payments to check" value={pr.check_mobile} options={ONOFF} onChange={(v) => setPay({ check_mobile: v })}
                tips={{ true: 'Tick each one against your merchant app', false: 'Trusted as entered' }} />
            </Row>
          </>}
          {f.key === 'unpaid_bills' && f.on && <>
            <Row label="Flag held bills after" hint="An amber mark on bills waiting longer" rec="30 minutes">
              <Segmented label="Flag held bills after" value={ur.flag_minutes} onChange={(v) => setUnpaid({ flag_minutes: v })}
                options={[[15, '15 min'], [30, '30 min'], [60, '1 hour'], [120, '2 hours']]}
                tips={{ 15: 'Busy counters', 30: 'Most shops', 60: 'Customers often come back', 120: 'Bills wait long, e.g. tailoring' }} />
            </Row>
            <Row label="At drawer closing" hint="This counter's held bills still waiting" rec="Warn">
              <Segmented label="At drawer closing" value={ur.on_close} onChange={(v) => setUnpaid({ on_close: v })}
                options={[['warn', 'Warn'], ['block', 'Block']]}
                tips={{ warn: 'Can close after confirming; it is recorded', block: 'Must charge or cancel them first' }} />
            </Row>
            <Row label="Reason needed to cancel" hint="The cashier types why a bill is cleared or deleted" rec="On">
              <Segmented label="Reason needed to cancel" value={ur.reason_required} options={ONOFF} onChange={(v) => setUnpaid({ reason_required: v })}
                tips={{ true: 'Asked every time', false: 'Not asked' }} />
            </Row>
            <Row label="Record cancelled bills" hint="Kept in Sales → Approvals at the till, even when approval is Off" rec="On">
              <Segmented label="Record cancelled bills" value={ur.record_always} options={ONOFF} onChange={(v) => setUnpaid({ record_always: v })}
                tips={{ true: 'Every cleared or deleted bill is kept', false: 'Only when manager approval asks' }} />
            </Row>
          </>}
          {f.key === 'customer_display' && f.on && <DisplayCard r={dr} set={setDisplay} />}
          {f.key === 'weighing_scale' && f.on && <ScaleCard r={sr} set={setScale} />}
          {f.key === 'offline_till' && f.on && <OfflineCard r={d.rules.offline_till} set={(p) => run(() => api('/features/rules', { key: 'offline_till', rules: { ...d.rules.offline_till, ...p } }))} />}
          {f.key === 'device_lock' && <Row label="Devices" hint="Approve new devices, name them, or lock one out"><a href="#devices">Open Setup → Devices</a></Row>}
          {f.key === 'labels' && f.on && <LabelCard r={lr} set={setLabels} />}
          {f.key === 'price_check' && f.on && <PriceCheckCard r={d.rules.price_check} set={(p) => run(() => api('/features/rules', { key: 'price_check', rules: { ...d.rules.price_check, ...p } }))} />}
          {f.key === 'price_wait' && f.on && <PriceWaitCard r={d.rules.price_wait} set={(p) => run(() => api('/features/rules', { key: 'price_wait', rules: { ...d.rules.price_wait, ...p } }))} />}
          {f.key === 'split_delivery' && f.on && <SplitCard r={d.rules.split_delivery} set={(p) => run(() => api('/features/rules', { key: 'split_delivery', rules: { ...d.rules.split_delivery, ...p } }))} />}
          {f.key === 'reorder' && f.on && <ReorderCard r={d.rules.reorder} set={(p) => run(() => api('/features/rules', { key: 'reorder', rules: { ...d.rules.reorder, ...p } }))} />}
          {f.key === 'scan_shop' && f.on && <ScanCard r={scr} set={setScan} branches={d.branches} />}
          {f.key === 'restricted_items' && f.on && <>
            <Row label="Start from" hint="Sets the checks below; change any of them after">
              <span className="row tight">{PRESETS.map(([n, tip, t]) => <span key={n} data-tip={tip}>
                <button onClick={() => setRes({ types: t })}>{n}</button></span>)}</span>
            </Row>
            {TYPES.map(([k, n, tip]) => (
              <Row key={k} label={n} hint={tip}>
                <Segmented label={n} value={rr.types[k]} options={ONOFF} onChange={(v) => setRes({ types: { ...rr.types, [k]: v } })}
                  tips={{ true: 'Can be set on categories and products', false: 'Not asked, even where it is set' }} />
              </Row>))}
            {rr.types.age && <>
              <Row label="Minimum age" hint="Used where an item says Shop minimum" rec="18">
                <Segmented label="Minimum age" value={rr.default_age} onChange={(v) => setRes({ default_age: v })}
                  options={[[16, '16+'], [18, '18+'], [21, '21+']]} tips={{ 16: 'Some countries', 18: 'Bangladesh and most countries', 21: 'Some countries and states' }} />
              </Row>
              {d.branches.length > 1 && d.branches.map((b) => {
                const own = rr.branch_age[b.id];
                return <Row key={b.id} label={`Minimum age at ${b.name}`} hint={own ? `This branch only: ${own}+` : `Follows the shop (${rr.default_age}+)`}>
                  <Segmented label={`Minimum age at ${b.name}`} value={own ?? 0} options={[[0, 'Same as shop'], [16, '16+'], [18, '18+'], [21, '21+']]}
                    onChange={(v) => { const ba = { ...rr.branch_age }; if (v) ba[b.id] = v; else delete ba[b.id]; setRes({ branch_age: ba }); }}
                    tips={{ 0: 'Follows the setting above', 16: 'For a branch in another country', 18: 'For a branch in another country', 21: 'For a branch in another country' }} />
                </Row>;
              })}
              <Row label="Ask the age once per bill" hint="One Yes covers every age-marked item on the bill" rec="On">
                <Segmented label="Ask the age once per bill" value={rr.once_per_bill} options={ONOFF} onChange={(v) => setRes({ once_per_bill: v })}
                  tips={{ true: 'Asked for the first item only', false: 'Asked for each item' }} />
              </Row>
            </>}
            <Row label="Who confirms" hint="For age, prescription and buyer checks" rec="Cashier">
              <Segmented label="Who confirms" value={rr.confirm} onChange={(v) => setRes({ confirm: v })}
                options={[['ask', 'Cashier'], ['pin', 'Manager PIN']]} tips={{ ask: 'The cashier answers; it is recorded', pin: 'A manager PIN when the bill is charged' }} />
            </Row>
            {rr.types.qty && <Row label="Limit per customer per day" hint="The limit also counts the picked customer's other bills today">
              <Segmented label="Limit per customer per day" value={rr.qty_per_day} options={ONOFF} onChange={(v) => setRes({ qty_per_day: v })}
                tips={{ true: 'Counts all their bills today', false: 'Only this bill' }} />
            </Row>}
          </>}
        </Section>
      ))}
      {d.changes.length > 0 && <Section title="Changes" about="Who switched what, and when.">
        <table>
          <tbody>{d.changes.map((c) => (
            <tr key={c.id}>
              <td>{new Date(c.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td>
              <td>{d.features.find((f) => f.key === c.feature)?.name ?? c.feature}{c.branch && ` · ${c.branch}`}</td>
              <td>{c.change}</td>
              <td className="muted">{c.changed_by}</td>
            </tr>))}</tbody>
        </table>
      </Section>}
    </>
  );
}

/**
 * A file for a counter computer: opens the till in its own Chrome window that may keep the page (so F5 or a power cut
 * while the server is down doesn't close the till). Browsers keep pages only on https or for an address they are told
 * to trust; this file tells this one Chrome profile to trust the shop server's address.
 */
function counterFile() {
  const origin = location.origin;
  const bat = ['@echo off', 'rem SKU POS till for this counter. Double-click to open; copy to the desktop or Startup folder.',
    `start "" chrome --app=${origin}/#pos --start-maximized --unsafely-treat-insecure-origin-as-secure=${origin} --user-data-dir="%LOCALAPPDATA%\\SKU-POS-Till"`, ''].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bat], { type: 'application/octet-stream' }));
  a.download = 'SKU POS Till.bat';
  document.body.append(a); a.click(); a.remove();
}

function OfflineCard({ r, set }: { r: OfflineRules; set: (p: Partial<OfflineRules>) => void }) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  return <>
    <Row label="Offline for at most" hint="After this long without the server the till stops; bills already made are kept and sent" rec="24 hours">
      <Segmented label="Offline for at most" value={r.hours} options={[[4, '4 h'], [8, '8 h'], [24, '24 h'], [48, '48 h']]} onChange={(v) => set({ hours: v })}
        tips={{ 4: 'Strict: a short cut only', 8: 'One shift', 24: 'A whole day', 48: 'Weekend outages' }} />
    </Row>
    <Row label="Bills waiting at most" hint="On one counter, before it stops and asks for the server" rec="500">
      <Segmented label="Bills waiting at most" value={r.bills} options={[[100, '100'], [300, '300'], [500, '500']]} onChange={(v) => set({ bills: v })}
        tips={{ 100: 'Small risk if a counter breaks', 300: 'Busy half day', 500: 'Busy full day' }} />
    </Row>
    <Row label="Set up this counter" hint={local ? 'Open this page from a counter, using the server address (e.g. http://192.168.0.10:4000), then download' : `Downloads a file that opens the till at ${location.origin} in its own window. Run it on the counter instead of opening Chrome yourself`}>
      <button disabled={local} data-tip={local ? 'This is the server computer; it needs no setup' : 'Needs Google Chrome on the counter'} onClick={counterFile}>Download counter shortcut</button>
    </Row>
    <Row label="Staff guide and practice" hint="What the cashier sees, what to do, and a 10-minute drill">
      <a href="/docs/offline-till.html" target="_blank" rel="noreferrer">Open the guide</a>
    </Row>
  </>;
}

function DisplayCard({ r, set }: { r: DisplayRules; set: (p: Partial<DisplayRules>) => void }) {
  const [welcome, setWelcome] = useState(r.welcome);
  const ONOFF2 = [[true, 'On'], [false, 'Off']] as const;
  return <>
    <Row label="Open on this computer" hint="Drag the window to the customer's monitor once, then press F11">
      <button onClick={openCustomerScreen}>Open customer screen</button>
    </Row>
    <Row label="Show each item line" hint="Off shows only the number of items and the total" rec="On">
      <Segmented label="Show each item line" value={r.lines} options={ONOFF2} onChange={(v) => set({ lines: v })} tips={{ true: 'Every scan appears', false: 'Total only' }} />
    </Row>
    <Row label="Show money saved" hint="Offers and discounts on this bill" rec="On">
      <Segmented label="Show money saved" value={r.savings} options={ONOFF2} onChange={(v) => set({ savings: v })} tips={{ true: '"You save Tk 40"', false: 'Not shown' }} />
    </Row>
    <Row label="Show name and points" hint="First name only; phone and dues are never shown" rec="On">
      <Segmented label="Show name and points" value={r.name_points} options={ONOFF2} onChange={(v) => set({ name_points: v })} tips={{ true: '"Hello, Rahim" and points', false: 'Not shown' }} />
    </Row>
    <Row label="Welcome line" hint="Shown under your shop name while nobody is buying">
      <span className="row tight"><input value={welcome} maxLength={80} onChange={(e) => setWelcome(e.target.value)} />
        <button disabled={welcome.trim() === r.welcome || !welcome.trim()} onClick={() => set({ welcome: welcome.trim() })}>Save</button></span>
    </Row>
    <Row label="Show today's offers while waiting" hint="Running offers that need no promo code, one after another" rec="On">
      <Segmented label="Show today's offers" value={r.offers} options={ONOFF2} onChange={(v) => set({ offers: v })} tips={{ true: 'Free advertising for your offers', false: 'Shop name and welcome line only' }} />
    </Row>
    {r.offers && <Row label="Each offer shows for" hint="And how many offers take turns">
      <span className="row tight">
        <Segmented label="Seconds per offer" value={r.offer_seconds} options={[[5, '5 s'], [8, '8 s'], [12, '12 s']]} onChange={(v) => set({ offer_seconds: v })} tips={{ 5: 'Quick', 8: 'Relaxed', 12: 'Slow' }} />
        <Segmented label="Offers shown" value={r.offer_count} options={[[3, '3'], [5, '5'], [10, '10']]} onChange={(v) => set({ offer_count: v })} tips={{ 3: 'Up to 3 offers', 5: 'Up to 5 offers', 10: 'Up to 10 offers' }} />
      </span>
    </Row>}
    <Row label="Show the clock" hint="Small, in a corner">
      <Segmented label="Show the clock" value={r.clock} options={ONOFF2} onChange={(v) => set({ clock: v })} tips={{ true: 'Shown', false: 'Hidden' }} />
    </Row>
    <Row label="Thank-you screen stays" hint="Paid amount and change, then back to the waiting screen" rec="10 seconds">
      <Segmented label="Thank-you screen stays" value={r.thanks_seconds} options={[[5, '5 s'], [10, '10 s'], [20, '20 s']]} onChange={(v) => set({ thanks_seconds: v })}
        tips={{ 5: 'Busy counters', 10: 'Most shops', 20: 'Customers count their change' }} />
    </Row>
    <Row label="QR pictures" hint="Each payment method keeps its own merchant QR">
      <a href="#payment-methods">Set them in Setup → Payment methods</a>
    </Row>
  </>;
}

const WAYS: [keyof ScaleRules['ways'], string, string][] = [
  ['hand', 'Hand-written weight', 'A plain scale: the cashier reads it and writes the weight'],
  ['sticker', 'Scan scale stickers', 'Stickers from a label scale (Digi, CAS, Rongta…) or from our counter'],
  ['live', 'Scale on a cable', 'A scale plugged into this computer by USB or serial; Chrome or Edge'],
  ['station', 'Weigh & label counter', 'Staff weigh at the fresh counter and print stickers here (Sales → Weigh & label)']];
const LINES: [LabelLine, string][] = [['shop', 'Shop name'], ['item', 'Item name'], ['weight', 'Weight'], ['price', 'Price per kg'], ['total', 'Total'],
  ['packed', 'Packed date and time'], ['use_by', 'Use by'], ['staff', 'Packed by'], ['note', 'Note line']];

function ScaleCard({ r, set }: { r: ScaleRules; set: (p: Partial<ScaleRules>) => void }) {
  const [code, setCode] = useState('');
  const [read, setRead] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState(r.label_note);
  const scale = useScale(r);
  const vlen = 12 - r.prefix.length - r.code_len;
  const sample = r.prefix + '0'.repeat(r.code_len - 3) + '101' + (r.carries === 'weight' ? '1235' : '19760').padStart(vlen, '0');
  const test = async () => {
    try { const s = await api<Sticker>(`/scale/read?code=${encodeURIComponent(code.trim())}`); setRead({ ok: true, text: s.text + (s.printed !== null && s.printed !== s.today ? ` (sticker ${tk(s.printed / 100)}, today ${tk(s.today / 100)})` : '') }); }
    catch (e) { setRead({ ok: false, text: (e as Error).message }); }
  };
  const move = (k: LabelLine, d: number) => { const l = [...r.label_lines], i = l.indexOf(k), j = i + d; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; set({ label_lines: l }); };
  const preview = labelHtml({ id: 1, barcode: r.own_barcode === 'ean13' ? sample + '0' : 'W1024', name: 'Chinigura rice', options: '', weight: '1.235 kg', price_text: 'Tk 160.00/kg',
    amount: 197.6, printed_at: new Date().toISOString(), expires_at: null, printed_by: 'Sumi', shelf_hours: 24 }, r, 'Your shop');
  const [w, h] = r.label_size.split('x').map(Number);
  return <>
    {WAYS.map(([k, n, tip]) => <Row key={k} label={n} hint={tip}>
      <Segmented label={n} value={r.ways[k]} options={ONOFF} onChange={(v) => set({ ways: { ...r.ways, [k]: v } })} />
    </Row>)}
    {r.ways.hand && <Row label="Hand-written weight" hint="Every hand-written weight is marked on the bill and in Reports → Weighing" rec="Allowed">
      <Segmented label="Hand-written weight" value={r.hand_written} options={[['allow', 'Allowed'], ['pin', 'Manager PIN'], ['off', 'Not allowed']]} onChange={(v) => set({ hand_written: v })}
        tips={{ allow: 'Recorded with the cashier', pin: 'A manager approves each one', off: 'Only the scale or a sticker' }} />
    </Row>}
    <Row label="Round weighed lines to" hint="The amount of each weighed line" rec="0.01">
      <Segmented label="Round weighed lines" value={r.rounding} options={[[1, '0.01'], [50, '0.50'], [100, '1']]} onChange={(v) => set({ rounding: v })} />
    </Row>

    {(r.ways.sticker || r.ways.station) && <>
      <h3 className="rule-sub">Sticker barcode</h3>
      <Row label="Starts with" hint="The in-store range of 13-digit barcodes, as set on your label scale" rec="2">
        <Segmented label="Starts with" value={r.prefix} options={[['2', '2'], ['20', '20'], ['21', '21'], ['22', '22'], ['28', '28'], ['29', '29']]} onChange={(v) => set({ prefix: v })} />
      </Row>
      <Row label="Scale code digits" hint="The item code (PLU) after the start" rec="5">
        <Segmented label="Scale code digits" value={r.code_len} options={[[4, '4'], [5, '5'], [6, '6']]} onChange={(v) => set({ code_len: v })} />
      </Row>
      <Row label="Sticker carries" hint={`The last ${vlen} digits before the check digit`} rec="Weight">
        <Segmented label="Sticker carries" value={r.carries} options={[['weight', 'Weight in g'], ['price', 'Price in paisa']]} onChange={(v) => set({ carries: v })} />
      </Row>
      <Row label="Layout" hint="How a sticker barcode is read">
        <span className="mono sticker-layout"><b>{r.prefix}</b> <i>{'C'.repeat(r.code_len)}</i> <u>{(r.carries === 'weight' ? 'W' : 'P').repeat(vlen)}</u> K
          <small className="muted"> start · code · {r.carries} · check</small></span>
      </Row>
      <Row label="Same sticker twice" hint="On one bill. Our own stickers can never sell twice" rec="Block">
        <Segmented label="Same sticker twice" value={r.twice} options={[['warn', 'Warn'], ['block', 'Block']]} onChange={(v) => set({ twice: v })}
          tips={{ warn: 'Two bags can weigh the same', block: 'Stops a reused sticker' }} />
      </Row>
      <Row label="Test a sticker" hint="Scan or type any sticker: it says what it means">
        <span className="stack" style={{ alignItems: 'flex-end' }}>
          <span className="row tight"><input className="mono" style={{ width: 170 }} value={code} placeholder={sample + 'K'} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && code && test()} />
            <button disabled={!code.trim()} onClick={test}>Check</button></span>
          {read && <span className={read.ok ? 'ok' : 'err'} role="status">{read.text}</span>}
        </span>
      </Row>
    </>}

    {r.ways.station && <>
      <h3 className="rule-sub">Weigh &amp; label stickers</h3>
      <Row label="Our sticker barcode" hint="Numbered stickers sell once and run out; the scale layout works with any till" rec="Numbered">
        <Segmented label="Our sticker barcode" value={r.own_barcode} options={[['code128', 'Numbered (W1024)'], ['ean13', 'Scale layout']]} onChange={(v) => set({ own_barcode: v })} />
      </Row>
      {r.own_barcode === 'code128' && <Row label="Sticker can be sold for" hint="After this it must be weighed again. Each item's own use-by is kept if shorter" rec="24 hours">
        <Segmented label="Sticker valid" value={r.sticker_hours} options={[[4, '4 h'], [12, '12 h'], [24, '24 h'], [72, '3 days'], [0, 'No limit']]} onChange={(v) => set({ sticker_hours: v })} />
      </Row>}
      {r.own_barcode === 'code128' && <Row label="Price changed after printing" hint="Which price a sticker charges" rec="Today's price">
        <Segmented label="Price on old stickers" value={r.price_wins} options={[['today', "Today's price"], ['sticker', 'Sticker price'], ['ask', 'Ask']]} onChange={(v) => set({ price_wins: v })} />
      </Row>}
      <Row label="Label size" hint="Of the label printer's stickers, in mm" rec="50 × 30">
        <Segmented label="Label size" value={r.label_size} options={[['40x30', '40 × 30'], ['50x30', '50 × 30'], ['58x40', '58 × 40'], ['60x40', '60 × 40']]} onChange={(v) => set({ label_size: v })} />
      </Row>
      <Row label="Large text" hint="What stands out on the sticker" rec="Total">
        <Segmented label="Large text" value={r.label_big} options={[['name', 'Item name'], ['total', 'Total'], ['both', 'Both']]} onChange={(v) => set({ label_big: v })} />
      </Row>
      <Row label="Lines on the label" hint="Tick to show, arrows to reorder. The barcode is always at the bottom">
        <div className="label-design">
          <ul className="label-lines">{[...r.label_lines, ...LINES.map(([k]) => k).filter((k) => !r.label_lines.includes(k))].map((k) => {
            const on = r.label_lines.includes(k);
            return <li key={k} className={on ? '' : 'muted'}>
              <label className="row tight"><input type="checkbox" checked={on} onChange={(e) => set({ label_lines: e.target.checked ? [...r.label_lines, k] : r.label_lines.filter((x) => x !== k) })} /> {LINES.find((x) => x[0] === k)![1]}</label>
              {on && <span className="row tight"><button className="link" aria-label="Up" onClick={() => move(k, -1)}>↑</button><button className="link" aria-label="Down" onClick={() => move(k, 1)}>↓</button></span>}
            </li>;
          })}</ul>
          <iframe title="Label preview" className="label-preview" srcDoc={preview} style={{ width: `${w}mm`, height: `${h}mm` }} />
        </div>
      </Row>
      {r.label_lines.includes('note') && <Row label="Note line" hint="e.g. Keep refrigerated">
        <span className="row tight"><input value={note} maxLength={40} onChange={(e) => setNote(e.target.value)} />
          <button disabled={note.trim() === r.label_note} onClick={() => set({ label_note: note.trim() })}>Save</button></span>
      </Row>}
      <Row label="Open the counter" hint="On the computer at the fresh counter. Pick the label printer in the print window once">
        <button onClick={() => { location.hash = 'weigh-label'; }}>Open Weigh &amp; label</button>
      </Row>
    </>}

    {r.ways.live && <>
      <h3 className="rule-sub">Scale on a cable</h3>
      <Row label="Speed (baud)" hint="As set in the scale's own menu" rec="9600">
        <Segmented label="Speed" value={r.baud} options={[[2400, '2400'], [4800, '4800'], [9600, '9600'], [19200, '19200'], [115200, '115200']]} onChange={(v) => set({ baud: v })} />
      </Row>
      <Row label="Ask the scale with" hint="Most scales send the weight all the time. Some wait for a letter" rec="Nothing">
        <Segmented label="Ask the scale" value={r.request} options={[['none', 'Nothing'], ['W', 'W'], ['P', 'P'], ['ENQ', 'ENQ']]} onChange={(v) => set({ request: v })} />
      </Row>
      <Row label="Steady reading" hint="The same weight this long counts as steady, when the scale doesn't say" rec="0.6 s">
        <Segmented label="Steady reading" value={r.stable_ms} options={[[300, '0.3 s'], [600, '0.6 s'], [1000, '1 s'], [2000, '2 s']]} onChange={(v) => set({ stable_ms: v })} />
      </Row>
      <Row label="Test the scale" hint="Put a known weight on it (e.g. a 1 kg weight). Check it like this every month">
        <span className="row tight"><ScaleButton scale={scale} />
          {scale.reading && <b className="mono">{(scale.reading.q / 1000).toFixed(3)} kg {scale.reading.steady ? 'steady' : '…'}</b>}</span>
      </Row>
    </>}
  </>;
}
