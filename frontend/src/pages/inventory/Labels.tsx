// Labels (Setup → Features → Labels): price stickers, shelf labels, hang tags and carton labels.
// The server gives the price (offer price while an offer runs) and records every print; this file draws and prints them.
import { useEffect, useState } from 'react';
import { api, tk, today, type Settings, type Variant } from '../../app/api';
import { barcodeSvg, printLabel } from '../sales/Weigh';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';
import { Row, Segmented } from '../setup/Rules';
import { ask } from '../../components/Dialog';

export type Kind = 'sticker' | 'shelf' | 'tag' | 'carton';
export type Field = 'shop' | 'name' | 'second' | 'options' | 'pack' | 'price' | 'old_price' | 'mrp' | 'unit_price' | 'until' | 'barcode' | 'sku' | 'batch' | 'expiry' | 'note';
export type Layout = { paper: 'roll' | 'a4'; size: string; sheet: 21 | 24 | 40 | 65; lines: Field[]; big: 'price' | 'name' | 'options' };
export type LabelRules = { own_code: 'ean13' | 'code128'; prefix: string; auto_barcode: 'save' | 'button'; price: 'normal' | 'offer'; unit_price: 'off' | 'per_1' | 'per_100';
  mrp: boolean; second_name: boolean; words: 'en' | 'bn' | 'ar'; note: string; queue: { price: boolean; offer: boolean; new: boolean; received: boolean }; layouts: Record<Kind, Layout> };
export type LabelData = { variant_unit_id: number; name: string; second: string; options: string; sku: string; pack: string; price: number; normal_price: number; offer: boolean;
  until: string | null; mrp: number | null; unit_price: number | null; per_text: string; barcode: string; batch_id: number | null; batch: string; expiry: string | null; copies?: number };
/** One row to print: a selling unit, how many, and (for items with expiry dates) which batch. */
export type PrintItem = { variant_unit_id: number; copies: number; batch_id?: number | null; batches?: NonNullable<Variant['batches']> };

export const KINDS: [Kind, string, string][] = [['sticker', 'Price sticker', 'Small, stuck on the item'], ['shelf', 'Shelf label', 'On the shelf edge, with the price per kg or litre'],
  ['tag', 'Hang tag', 'Clothes and shoes: size and colour big'], ['carton', 'Carton label', 'Boxes in the store room']];
const FIELDS: [Field, string][] = [['shop', 'Shop name'], ['name', 'Item name'], ['second', 'Name, 2nd language'], ['options', 'Size / colour'], ['pack', 'Pack (box of 12, per kg)'],
  ['price', 'Price'], ['old_price', 'Old price, crossed out (offer)'], ['mrp', 'MRP'], ['unit_price', 'Price per kg / litre'], ['until', 'Offer end date'], ['barcode', 'Barcode'],
  ['sku', 'SKU'], ['batch', 'Batch number'], ['expiry', 'Expiry date'], ['note', 'Note line']];
// A4 sheets of labels (the common layouts): columns, rows, label w × h mm, gap between columns.
const SHEETS: Record<number, { cols: number; rows: number; w: number; h: number; gap: number }> = {
  21: { cols: 3, rows: 7, w: 63.5, h: 38.1, gap: 2.5 }, 24: { cols: 3, rows: 8, w: 63.5, h: 33.9, gap: 2.5 },
  40: { cols: 4, rows: 10, w: 45.7, h: 25.4, gap: 2.5 }, 65: { cols: 5, rows: 13, w: 38.1, h: 21.2, gap: 0 } };
const WORDS = {
  en: { was: 'Was', mrp: 'MRP', batch: 'Batch', use: 'Use by', until: 'Offer until', per: 'per' },
  bn: { was: 'আগে', mrp: 'সর্বোচ্চ খুচরা মূল্য', batch: 'ব্যাচ', use: 'মেয়াদ', until: 'অফার শেষ', per: 'প্রতি' },
  ar: { was: 'كان', mrp: 'السعر الأقصى', batch: 'دفعة', use: 'صالح حتى', until: 'العرض حتى', per: 'لكل' },
};
export const labelSize = (l: Layout) => l.paper === 'a4' ? { w: SHEETS[l.sheet].w, h: SHEETS[l.sheet].h } : (([w, h]) => ({ w, h }))(l.size.split('x').map(Number));

// This computer's printer is a little off: shift everything this many mm (kept on this computer only).
type Shift = { x: number; y: number };
export const getShift = (): Shift => { try { return { x: 0, y: 0, ...JSON.parse(localStorage.getItem('label-shift') ?? '{}') }; } catch { return { x: 0, y: 0 }; } };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const day = (d: string) => new Date(d.slice(0, 10) + 'T00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

/** One label's inside. */
function face(d: LabelData, l: Layout, r: LabelRules, shop: string, w: number, h: number) {
  const W = WORDS[r.words], big = (k: Layout['big']) => (l.big === k ? ' big' : '');
  const f: Record<Field, string> = {
    shop: `<div class="s">${esc(shop)}</div>`,
    name: `<div class="n${big('name')}">${esc(d.name)}</div>`,
    second: r.second_name && d.second ? `<div class="n2">${esc(d.second)}</div>` : '',
    options: d.options ? `<div class="o${big('options')}">${esc(d.options)}</div>` : '',
    pack: d.pack ? `<div class="s">${esc(d.pack)}</div>` : '',
    price: `<div class="p${big('price')}">${esc(tk(d.price))}</div>`,
    old_price: d.offer ? `<div class="s">${W.was} <s>${esc(tk(d.normal_price))}</s></div>` : '',
    mrp: d.mrp !== null ? `<div class="s">${W.mrp} ${esc(tk(d.mrp))}</div>` : '',
    unit_price: d.unit_price !== null ? `<div class="s">${esc(tk(d.unit_price))} ${W.per} ${esc(d.per_text)}</div>` : '',
    until: d.until ? `<div class="s">${W.until} ${day(d.until)}</div>` : '',
    sku: `<div class="c">${esc(d.sku)}</div>`,
    batch: d.batch ? `<div class="s">${W.batch} ${esc(d.batch)}</div>` : '',
    expiry: d.expiry ? `<div class="s">${W.use} ${day(d.expiry)}</div>` : '',
    note: r.note ? `<div class="s">${esc(r.note)}</div>` : '',
    barcode: d.barcode ? `<div class="b">${barcodeSvg(d.barcode, w - 4, Math.max(5, Math.min(14, h / 3.2)))}<div class="c">${esc(d.barcode)}</div></div>` : '',
  };
  return l.lines.map((k) => f[k]).join('');
}

/** The whole print job: every copy of every label, on a roll (one page each) or A4 sheets (skipping `start - 1` used places). */
export function labelsHtml(list: LabelData[], l: Layout, r: LabelRules, shop: string, o: { start?: number; shift?: Shift } = {}) {
  const { w, h } = labelSize(l), s = o.shift ?? getShift();
  const fs = Math.max(6.5, Math.min(12, h * 0.26));
  const all = list.flatMap((d) => Array.from({ length: d.copies ?? 1 }, () => d));
  const css = `*{box-sizing:border-box}body{margin:0;font:${fs}px/1.15 Arial,'Noto Sans Bengali','Noto Naskh Arabic',sans-serif;color:#000}
    .l{width:${w}mm;height:${h}mm;padding:1.2mm 2mm;overflow:hidden;display:flex;flex-direction:column;gap:.2mm}
    .n{font-weight:700;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.n2{font-size:.9em}
    .o{font-weight:700}.p{font-weight:700;font-size:1.25em}.big{font-size:2em;line-height:1.05}.o.big{font-size:1.7em}
    .s{font-size:.8em}.c{font:.75em monospace;text-align:center;letter-spacing:.5px}.b{margin-top:auto}s{text-decoration:line-through}`;
  if (l.paper === 'roll')
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page{size:${w}mm ${h}mm;margin:0}${css}
      .l{page-break-after:always;transform:translate(${s.x}mm,${s.y}mm)}</style></head><body>${all.map((d) => `<div class="l">${face(d, l, r, shop, w, h)}</div>`).join('')}</body></html>`;
  const g = SHEETS[l.sheet], per = g.cols * g.rows, skip = Math.max(0, Math.min(per - 1, (o.start ?? 1) - 1));
  const left = (210 - g.cols * w - (g.cols - 1) * g.gap) / 2 + s.x, top = (297 - g.rows * h) / 2 + s.y;
  const cells = [...Array(skip).fill(null), ...all];
  const pages: string[] = [];
  for (let i = 0; i < cells.length; i += per)
    pages.push(`<div class="pg">${cells.slice(i, i + per).map((d, k) => d ? `<div class="l" style="left:${left + (k % g.cols) * (w + g.gap)}mm;top:${top + Math.floor(k / g.cols) * h}mm">${face(d, l, r, shop, w, h)}</div>` : '').join('')}</div>`);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:0}${css}.pg{position:relative;width:210mm;height:297mm;page-break-after:always}.l{position:absolute}</style></head><body>${pages.join('')}</body></html>`;
}

// A sample label for the Setup preview and the test print.
const SAMPLE: LabelData = { variant_unit_id: 0, name: 'Cotton polo shirt', second: 'সুতির পোলো শার্ট', options: 'L / Blue', sku: 'XS-TSH-POLO-L-BLU', pack: '', price: 850, normal_price: 1000, offer: true,
  until: today(), mrp: 1050, unit_price: null, per_text: 'kg', barcode: '2100000000014', batch_id: null, batch: 'B-0412', expiry: today(), copies: 1 };
const SAMPLE_FOOD: LabelData = { ...SAMPLE, name: 'Miniket rice', second: 'মিনিকেট চাল', options: '', sku: 'XS-RICE-MINI-5KG', pack: 'Bag of 5 kg', price: 410, normal_price: 450, unit_price: 82, per_text: 'kg', mrp: 460 };

/** Labels rules, or null when Labels is off. */
export function useLabels() {
  const [r, setR] = useState<{ rules: LabelRules; shop: string } | null>(null);
  useEffect(() => {
    Promise.all([api<{ features: { key: string; on: boolean }[]; rules: { labels: LabelRules } }>('/features'), api<Settings>('/settings')])
      .then(([f, s]) => setR(f.features.find((x) => x.key === 'labels')?.on ? { rules: f.rules.labels, shop: s.name } : null)).catch(() => setR(null));
  }, []);
  return r;
}

const REASON: Record<string, string> = { asked: 'Printed', price: 'Price changed', offer: 'Offer started or ended', new: 'New item', received: 'Delivery received' };

/** Pick the kind of label and how many, see the preview, print. Every print is recorded. */
export function PrintLabels({ items, kind: start = 'sticker', reason = 'asked', onClose }: { items: PrintItem[]; kind?: Kind; reason?: string; onClose: (printed: boolean) => void }) {
  const L = useLabels();
  const [kind, setKind] = useState<Kind>(start);
  const [rows, setRows] = useState(items);
  const [data, setData] = useState<LabelData[]>([]);
  const [first, setFirst] = useState('1');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const key = rows.map((x) => `${x.variant_unit_id}:${x.batch_id ?? ''}`).join(',');
  useEffect(() => {
    api<{ labels: LabelData[] }>('/labels/print', { kind, dry: true, items: rows.map((x) => ({ variant_unit_id: x.variant_unit_id, copies: 1, batch_id: x.batch_id ?? null })) })
      .then((r) => setData(r.labels)).catch((e) => setErr(e.message));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!L) return null;
  const l = L.rules.layouts[kind], { w, h } = labelSize(l);
  const total = rows.reduce((t, x) => t + x.copies, 0);
  const set = (i: number, p: Partial<PrintItem>) => setRows((x) => x.map((y, j) => (j === i ? { ...y, ...p } : y)));
  const print = async () => {
    setErr(''); setBusy(true);
    try {
      const r = await api<{ labels: LabelData[] }>('/labels/print', { kind, reason, items: rows.filter((x) => x.copies > 0).map((x) => ({ variant_unit_id: x.variant_unit_id, copies: x.copies, batch_id: x.batch_id ?? null })) });
      printLabel(labelsHtml(r.labels, l, L.rules, L.shop, { start: Number(first) || 1 }));
      onClose(true);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="backdrop" onClick={() => onClose(false)}>
      <div className="modal wide" role="dialog" aria-label="Print labels" onClick={(e) => e.stopPropagation()}>
        <h2>Print labels</h2>
        <div className="row"><Segmented label="Kind of label" value={kind} onChange={setKind} options={KINDS.map(([k, n]) => [k, n] as [Kind, string])}
          tips={Object.fromEntries(KINDS.map(([k, , t]) => [k, t]))} />
          <span className="muted">{l.paper === 'a4' ? `A4 sheet of ${l.sheet}` : `${w} × ${h} mm roll`} · change in Setup → Features → Labels</span></div>
        <div className="label-design">
          <table className="inner grow">
            <thead><tr><th>Item</th><th className="r">Price</th><th>Labels</th></tr></thead>
            <tbody>{rows.map((x, i) => {
              const d = data.find((y) => y.variant_unit_id === x.variant_unit_id);
              return <tr key={i}>
                <td><b>{d?.name ?? '…'}</b> <span className="muted">{d?.options}{d?.pack && ` · ${d.pack}`}</span>
                  {x.batches && x.batches.length > 0 && <div><select aria-label="Batch" value={x.batch_id ?? ''} onChange={(e) => set(i, { batch_id: Number(e.target.value) || null })}>
                    <option value="">No batch on the label</option>{x.batches.map((b) => <option key={b.id} value={b.id}>{b.batch_no}{b.expiry_date ? ` · use by ${day(b.expiry_date)}` : ''}</option>)}</select></div>}</td>
                <td className="r">{d && <>{tk(d.price)}{d.offer && <div className="muted"><s>{tk(d.normal_price)}</s></div>}</>}</td>
                <td><input className="num" aria-label="How many labels" value={x.copies} onChange={(e) => set(i, { copies: Math.min(1000, Number(e.target.value.replace(/\D/g, '')) || 0) })} /></td>
              </tr>;
            })}</tbody>
          </table>
          {data[0] && <iframe title="Label preview" className="label-preview" srcDoc={labelsHtml([{ ...data[0], copies: 1 }], { ...l, paper: 'roll', size: `${w}x${h}` }, L.rules, L.shop, { shift: { x: 0, y: 0 } })}
            style={{ width: `${w}mm`, height: `${h}mm`, flex: 'none' }} />}
        </div>
        {l.paper === 'a4' && <div className="row"><span>Start at label</span><input className="num" value={first} onChange={(e) => setFirst(e.target.value.replace(/\D/g, ''))} />
          <span className="muted">of {l.sheet}, so a half-used sheet is not wasted</span></div>}
        {err && <div className="err" role="alert">{err}</div>}
        <div className="spread"><span className="muted">{total} label{total === 1 ? '' : 's'}. The price comes from the system; this print is recorded.</span>
          <span className="row tight"><button onClick={() => onClose(false)}>Cancel</button>
            <span data-tip={total ? undefined : 'Set how many labels first'}><button className="primary" disabled={!total || busy || !data.length} onClick={print}>Print {total || ''}</button></span></span></div>
      </div>
    </div>
  );
}

// ---------- Setup → Features → Labels ----------
export function LabelCard({ r, set }: { r: LabelRules; set: (p: Partial<LabelRules>) => void }) {
  const [kind, setKind] = useState<Kind>('shelf');
  const [note, setNote] = useState(r.note);
  const [shift, setShiftS] = useState(getShift());
  const [w0, h0] = r.layouts[kind].size.split('x');
  const [size, setSize] = useState({ w: w0, h: h0 });
  useEffect(() => { const [w, h] = r.layouts[kind].size.split('x'); setSize({ w, h }); }, [kind, r.layouts]);
  const [made, setMade] = useState('');
  const l = r.layouts[kind], { w, h } = labelSize(l);
  const setL = (p: Partial<Layout>) => set({ layouts: { ...r.layouts, [kind]: { ...l, ...p } } });
  const move = (k: Field, d: number) => { const x = [...l.lines], i = x.indexOf(k), j = i + d; if (j < 0 || j >= x.length) return; [x[i], x[j]] = [x[j], x[i]]; setL({ lines: x }); };
  const sample = kind === 'shelf' || kind === 'carton' ? SAMPLE_FOOD : SAMPLE;
  const preview = labelsHtml([sample], { ...l, paper: 'roll', size: `${w}x${h}` }, r, 'Your shop', { shift: { x: 0, y: 0 } });
  const saveShift = (p: Partial<Shift>) => { const s = { ...shift, ...p }; setShiftS(s); localStorage.setItem('label-shift', JSON.stringify(s)); };
  const giveAll = async () => {
    if (!(await ask('Give a barcode to every item that has none? Items that already have one keep it.', { ok: 'Give barcodes' }))) return;
    try { setMade(`${(await api<{ made: number }>('/labels/barcodes', {})).made} barcodes given`); } catch (e) { setMade((e as Error).message); }
  };
  const SIZES = ['30x20', '38x25', '40x30', '50x30', '58x40', '60x40', '40x60', '100x50'];
  return <>
    <h3 className="rule-sub">Barcodes</h3>
    <Row label="Items without a barcode get" hint="Factory barcodes are kept. Clothes get one per size and colour" rec="EAN-13">
      <Segmented label="Barcode for items without one" value={r.own_code} onChange={(v) => set({ own_code: v })} options={[['ean13', 'EAN-13 (in-store)'], ['code128', 'Code128 from SKU']]}
        tips={{ ean13: '13 digits starting 20–29: the range set aside worldwide for in-store codes. Every scanner reads it', code128: 'The SKU itself; packs get SKU.BOX. Longer, needs a good printer' }} />
    </Row>
    {r.own_code === 'ean13' && <Row label="Barcodes start with" hint="Must differ from your scale stickers' start" rec="21">
      <Segmented label="Barcodes start with" value={r.prefix} onChange={(v) => set({ prefix: v })} options={['20', '21', '22', '23', '24', '25', '26', '27', '28', '29'].map((p) => [p, p] as [string, string])} />
    </Row>}
    <Row label="Give barcodes" hint="Printing always gives one to an item that needs it" rec="When saved">
      <Segmented label="Give barcodes" value={r.auto_barcode} onChange={(v) => set({ auto_barcode: v })} options={[['save', 'When a product is saved'], ['button', 'Only when I ask']]} />
    </Row>
    <Row label="Items you already have" hint="Gives a barcode to every active item that has none">
      <span className="row tight"><button onClick={giveAll}>Give barcodes now</button>{made && <span className="muted" role="status">{made}</span>}</span>
    </Row>

    <h3 className="rule-sub">What the label says</h3>
    <Row label="Price on labels" hint="The till always charges the system price; the label only shows it" rec="Offer price">
      <Segmented label="Price on labels" value={r.price} onChange={(v) => set({ price: v })} options={[['offer', 'Offer price, old one crossed out'], ['normal', 'Normal price only']]}
        tips={{ offer: 'Offers for everyone, all day. Happy-hour, member and code offers never go on labels', normal: 'Offers are shown only at the till' }} />
    </Row>
    <Row label="Price per kg or litre" hint="The law in many countries for shelf labels. Needs the net content on counted items" rec="Per kg / L">
      <Segmented label="Price per unit" value={r.unit_price} onChange={(v) => set({ unit_price: v })} options={[['per_1', 'Per kg / L'], ['per_100', 'Per 100 g / 100 ml'], ['off', 'Off']]} />
    </Row>
    <Row label="MRP line" hint="The printed maximum price, where you enter one on the item (needed by law in Bangladesh and India)" rec="On">
      <Segmented label="MRP line" value={r.mrp} options={[[true, 'Where entered'], [false, 'Off']]} onChange={(v) => set({ mrp: v })} />
    </Row>
    <Row label="Name in a 2nd language" hint="e.g. Bangla or Arabic under the English name. Typed on each product">
      <Segmented label="Second-language name" value={r.second_name} options={[[true, 'On'], [false, 'Off']]} onChange={(v) => set({ second_name: v })} />
    </Row>
    <Row label="Words on the label" hint="MRP, Use by, Batch, Offer until" rec="English">
      <Segmented label="Label words" value={r.words} onChange={(v) => set({ words: v })} options={[['en', 'English'], ['bn', 'বাংলা'], ['ar', 'العربية']]} />
    </Row>
    <Row label="Note line" hint="e.g. Prices include VAT">
      <span className="row tight"><input value={note} maxLength={40} onChange={(e) => setNote(e.target.value)} />
        <button disabled={note.trim() === r.note} onClick={() => set({ note: note.trim() })}>Save</button></span>
    </Row>

    <h3 className="rule-sub">Layouts</h3>
    <Row label="Kind of label" hint="Each kind has its own size and lines">
      <Segmented label="Kind of label" value={kind} onChange={setKind} options={KINDS.map(([k, n]) => [k, n] as [Kind, string])} tips={Object.fromEntries(KINDS.map(([k, , t]) => [k, t]))} />
    </Row>
    <Row label="Paper" hint="A label roll in a label printer, or A4 label sheets in an office printer">
      <Segmented label="Paper" value={l.paper} onChange={(v) => setL({ paper: v })} options={[['roll', 'Label roll'], ['a4', 'A4 sheet']]} />
    </Row>
    {l.paper === 'roll' ? <Row label="Label size" hint="Width × height in mm, as written on the roll">
      <span className="row tight">
        <select aria-label="Label size" value={SIZES.includes(l.size) ? l.size : ''} onChange={(e) => e.target.value && setL({ size: e.target.value })}>
          {SIZES.map((s) => <option key={s} value={s}>{s.replace('x', ' × ')} mm</option>)}<option value="">Your own size</option></select>
        <input className="num" aria-label="Width mm" value={size.w} onChange={(e) => setSize((x) => ({ ...x, w: e.target.value.replace(/\D/g, '') }))} />×
        <input className="num" aria-label="Height mm" value={size.h} onChange={(e) => setSize((x) => ({ ...x, h: e.target.value.replace(/\D/g, '') }))} />mm
        <span data-tip="15 to 150 mm each"><button disabled={`${size.w}x${size.h}` === l.size || +size.w < 15 || +size.h < 15 || +size.w > 150 || +size.h > 150} onClick={() => setL({ size: `${size.w}x${size.h}` })}>Save size</button></span>
      </span></Row>
      : <Row label="Labels per sheet" hint="Common A4 label sheets">
        <Segmented label="Labels per sheet" value={l.sheet} onChange={(v) => setL({ sheet: v })} options={[[21, '21 (63 × 38)'], [24, '24 (63 × 34)'], [40, '40 (46 × 25)'], [65, '65 (38 × 21)']]} />
      </Row>}
    <Row label="Large text" hint="What stands out">
      <Segmented label="Large text" value={l.big} onChange={(v) => setL({ big: v })} options={[['price', 'Price'], ['name', 'Item name'], ['options', 'Size / colour']]} />
    </Row>
    <Row label="Lines on the label" hint="Tick to show, arrows to reorder. Empty lines (no MRP, no offer) are left out">
      <div className="label-design">
        <ul className="label-lines">{[...l.lines, ...FIELDS.map(([k]) => k).filter((k) => !l.lines.includes(k))].map((k) => {
          const on = l.lines.includes(k);
          return <li key={k} className={on ? '' : 'muted'}>
            <label className="row tight"><input type="checkbox" checked={on} onChange={(e) => setL({ lines: e.target.checked ? [...l.lines, k] : l.lines.filter((x) => x !== k) })} /> {FIELDS.find((x) => x[0] === k)![1]}</label>
            {on && <span className="row tight"><button className="link" aria-label="Up" onClick={() => move(k, -1)}>↑</button><button className="link" aria-label="Down" onClick={() => move(k, 1)}>↓</button></span>}
          </li>;
        })}</ul>
        <iframe title="Label preview" className="label-preview" srcDoc={preview} style={{ width: `${w}mm`, height: `${h}mm`, flex: 'none' }} />
      </div>
    </Row>

    <h3 className="rule-sub">This computer's printer</h3>
    <Row label="Move the print" hint="If labels come out off-centre on this computer. Kept on this computer only">
      <span className="row tight">right <input className="num" aria-label="Move right mm" value={shift.x} onChange={(e) => saveShift({ x: Number(e.target.value.replace(/[^\d.-]/g, '')) || 0 })} /> mm
        down <input className="num" aria-label="Move down mm" value={shift.y} onChange={(e) => saveShift({ y: Number(e.target.value.replace(/[^\d.-]/g, '')) || 0 })} /> mm
        <button onClick={() => printLabel(labelsHtml([sample], l, r, 'Your shop', { shift }))}>Print a test label</button></span>
    </Row>

    <h3 className="rule-sub">Labels to print</h3>
    {([['price', 'Price changed', 'A label was printed at an older price'], ['offer', 'Offer started or ended', 'Shelf labels show the offer price, then the normal price again'],
      ['new', 'New item', 'Added to the list when a product is saved'], ['received', 'Delivery received', 'One sticker per piece that arrived']] as const).map(([k, n, tip]) => (
      <Row key={k} label={n} hint={tip}>
        <Segmented label={n} value={r.queue[k]} options={[[true, 'Add to the list'], [false, 'Off']]} onChange={(v) => set({ queue: { ...r.queue, [k]: v } })} />
      </Row>))}
    <Row label="The list" hint="Print it every morning"><a href="#labels">Open Stock → Labels to print</a></Row>
  </>;
}

// ---------- Stock → Labels to print, and the print record ----------
type Want = { id: number; reason: 'price' | 'offer' | 'new' | 'received'; kind: Kind; copies: number; old: number | null; when: string; label: LabelData };
type Printed = { id: number; variant_unit_id: number; kind: Kind; copies: number; price: number; normal_price: number; barcode: string; reason: string; printed_by: string; printed_at: string;
  name: string; options: string; sku: string; unit: string; pack: number };

export function LabelsPage() {
  const L = useLabels();
  const [tab, setTab] = useState<'todo' | 'done'>('todo');
  const [list, setList] = useState<Want[] | null>(null);
  const [only, setOnly] = useState<'all' | 'shelf' | 'new' | 'received'>('all');
  const [pick, setPick] = useState<Set<number>>(new Set());
  const [printing, setPrinting] = useState<{ items: PrintItem[]; kind: Kind; reason: string } | null>(null);
  const [p, setP] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [done, setDone] = useState<Printed[]>([]);
  const [err, setErr] = useState('');
  const load = () => api<Want[]>('/labels/queue').then((x) => { setList(x); setPick(new Set()); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (tab === 'done') api<Printed[]>(`/labels/prints?from=${p.from}&to=${p.to}`).then(setDone).catch((e) => setErr(e.message)); }, [tab, p]);
  if (L === null && list !== null) return <><h1>Labels to print</h1><p className="muted">Labels are turned off. Turn them on in <a href="#features">Setup → Features</a>.</p></>;
  const test = { all: () => true, shelf: (w: Want) => w.reason === 'price' || w.reason === 'offer', new: (w: Want) => w.reason === 'new', received: (w: Want) => w.reason === 'received' };
  const shown = (list ?? []).filter(test[only]);
  const chosen = shown.filter((w) => pick.has(w.id));
  const open = (ws: Want[]) => {
    const kinds = ws.map((w) => w.kind);
    setPrinting({ items: ws.map((w) => ({ variant_unit_id: w.id, copies: w.copies })), kind: kinds.sort((a, b) => kinds.filter((x) => x === b).length - kinds.filter((x) => x === a).length)[0],
      reason: ws.every((w) => w.reason === ws[0].reason) ? ws[0].reason : 'asked' });
  };
  const skip = async (ws: Want[]) => {
    if (!(await ask(`Mark ${ws.length} label${ws.length === 1 ? '' : 's'} as done without printing? This is recorded.`, { ok: 'Mark done' }))) return;
    try { await api('/labels/print', { kind: ws[0].kind, skip: true, reason: ws[0].reason, items: ws.map((w) => ({ variant_unit_id: w.id, copies: 0 })) }); load(); } catch (e) { setErr((e as Error).message); }
  };
  const all = shown.length > 0 && chosen.length === shown.length;
  return (
    <>
      <div className="spread page-head"><h1>Labels to print</h1>
        <div className="seg" role="tablist">{([['todo', 'To print'], ['done', 'Print record']] as const).map(([k, n]) =>
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>)}</div></div>
      {err && <div className="err" role="alert">{err}</div>}
      {tab === 'todo' && <>
        <p className="muted">Shelf labels whose price is no longer right, new items with no label yet, and deliveries. Print them each morning; printing or marking done takes them off.</p>
        <div className="row">
          {([['all', 'All'], ['shelf', 'Wrong price on the shelf'], ['new', 'New items'], ['received', 'Deliveries']] as const).map(([k, n]) => (
            <span key={k} className={'chip' + (only === k ? ' on' : '')} onClick={() => setOnly(k)}>{n} ({(list ?? []).filter(test[k]).length})</span>))}
          <span className="grow" />
          <span data-tip={chosen.length ? undefined : 'Tick items first'}><button disabled={!chosen.length} onClick={() => skip(chosen)}>Done without printing</button></span>
          <span data-tip={chosen.length ? undefined : 'Tick items first'}><button className="primary" disabled={!chosen.length} onClick={() => open(chosen)}>Print {chosen.length || ''} selected</button></span>
        </div>
        <div className="card flush">
          <table>
            <thead><tr><th><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setPick(all ? new Set() : new Set(shown.map((w) => w.id)))} /></th>
              <th>Item</th><th>Why</th><th className="r">On the label</th><th className="r">Price now</th><th className="r">Labels</th><th>Since</th></tr></thead>
            <tbody>{shown.map((w) => (
              <tr key={w.id} className="click" onClick={() => setPick((s) => { const n = new Set(s); if (n.has(w.id)) n.delete(w.id); else n.add(w.id); return n; })}>
                <td><input type="checkbox" aria-label={`Select ${w.label.name}`} checked={pick.has(w.id)} readOnly /></td>
                <td><b>{w.label.name}</b> <span className="muted">{w.label.options}{w.label.pack && ` · ${w.label.pack}`}</span><div className="muted mono">{w.label.barcode}</div></td>
                <td>{REASON[w.reason]}<div className="muted">{KINDS.find((k) => k[0] === w.kind)?.[1]}</div></td>
                <td className="r">{w.old === null ? <span className="muted">—</span> : <s>{tk(w.old)}</s>}</td>
                <td className="r"><b>{tk(w.label.price)}</b>{w.label.offer && <div className="muted">offer</div>}</td>
                <td className="r">{w.copies}</td>
                <td className="muted">{new Date(w.when).toLocaleDateString('en-GB')}</td>
              </tr>))}</tbody>
          </table>
          {list && shown.length === 0 && <p className="muted" style={{ padding: 16 }}>Nothing to print. Every label on the shelf shows today's price.</p>}
        </div>
      </>}
      {tab === 'done' && <>
        <div className="row"><PeriodPicker value={p} onChange={setP} /><span className="muted">Who printed what, how many, at what price. Marked done without printing shows 0 labels.</span></div>
        <div className="card flush">
          <table>
            <thead><tr><th>When</th><th>Item</th><th>Kind</th><th>Why</th><th className="r">Labels</th><th className="r">Price</th><th>Barcode</th><th>By</th></tr></thead>
            <tbody>{done.map((x) => (
              <tr key={x.id}><td>{new Date(x.printed_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                <td>{x.name} <span className="muted">{x.options}{x.pack > 1 && ` · ${x.unit} of ${x.pack}`}</span></td>
                <td>{KINDS.find((k) => k[0] === x.kind)?.[1]}</td><td>{REASON[x.reason] ?? x.reason}</td>
                <td className="r">{x.copies || <span className="muted">done, not printed</span>}</td>
                <td className="r">{tk(x.price)}{x.price !== x.normal_price && <div className="muted"><s>{tk(x.normal_price)}</s></div>}</td>
                <td className="mono">{x.barcode}</td><td>{x.printed_by}</td></tr>))}</tbody>
          </table>
          {done.length === 0 && <p className="muted" style={{ padding: 16 }}>No labels printed in this period.</p>}
        </div>
      </>}
      {printing && <PrintLabels {...printing} onClose={(ok) => { setPrinting(null); if (ok) load(); }} />}
    </>
  );
}
