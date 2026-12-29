// Weighing scale (Setup → Features): the live scale on a cable, the weight pad at the till, scale stickers
// (barcodes and printing) and the Weigh & label counter.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ask, tell } from '../../components/Dialog';
import { api, apiAll, qtyText, tk, today, type ScaleRules, type Sticker, type Variant } from '../../app/api';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';
import type { TillInfo } from './Holds';

// ---------- Live scale (Web Serial: Chrome and Edge) ----------
export type Reading = { q: number; steady: boolean; at: number } | null;
type Port = { open: (o: { baudRate: number }) => Promise<void>; readable: ReadableStream<Uint8Array> | null; writable: WritableStream<Uint8Array> | null; close: () => Promise<void> };
const serial = () => (navigator as unknown as { serial?: { requestPort: () => Promise<Port>; getPorts: () => Promise<Port[]> } }).serial;
const REQ: Record<string, string> = { W: 'W\r\n', P: 'P\r\n', ENQ: '\x05' };

/** One reading line from a scale → grams. "ST,GS,  1.235kg", "  0.750 kg", "1235 g", "2.50 lb". No unit = kg. */
export function parseReading(line: string): { q: number; steadyFlag: boolean | null } | null {
  const m = /(-?\d+(?:[.,]\d+)?)\s*(kg|g|lb|oz)?\b/i.exec(line);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.')), u = (m[2] ?? 'kg').toLowerCase();
  const q = Math.round(n * ({ kg: 1000, g: 1, lb: 453.5924, oz: 28.3495 }[u] ?? 1000));
  return { q, steadyFlag: /\bST\b/i.test(line) ? true : /\bUS\b/i.test(line) ? false : null };
}

/** The scale on this computer. The browser remembers a port once allowed, so it reconnects by itself. */
export function useScale(rules: ScaleRules | null | undefined) {
  const on = !!rules?.ways.live;
  const [reading, setReading] = useState<Reading>(null);
  const [state, setState] = useState<'off' | 'connecting' | 'on' | 'lost'>('off');
  const [error, setError] = useState('');
  const port = useRef<Port | null>(null);
  const run = async (p: Port) => {
    if (!rules) return;
    setState('connecting'); setError('');
    try {
      await p.open({ baudRate: rules.baud });
      port.current = p; setState('on');
      const writer = rules.request !== 'none' && p.writable ? p.writable.getWriter() : null;
      const ask = writer ? setInterval(() => writer.write(new TextEncoder().encode(REQ[rules.request])).catch(() => {}), 300) : null;
      const reader = p.readable!.getReader();
      let buf = '', last = { q: NaN, since: 0 };
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += new TextDecoder().decode(value);
          const parts = buf.split(/[\r\n\x02\x03]+/); buf = parts.pop() ?? '';
          for (const line of parts) {
            const r = parseReading(line);
            if (!r) continue;
            const now = Date.now();
            if (r.q !== last.q) last = { q: r.q, since: now };
            // Steady: the scale says so, or the same number for the set time.
            const steady = r.steadyFlag ?? (now - last.since >= rules.stable_ms);
            setReading({ q: Math.max(0, r.q), steady, at: now });
          }
        }
      } finally { if (ask) clearInterval(ask); reader.releaseLock(); writer?.releaseLock(); }
      setState('lost');
    } catch (e) { setState('lost'); setError((e as Error).message); }
  };
  useEffect(() => {
    if (!on || !serial()) return;
    serial()!.getPorts().then((ps) => { if (ps[0]) run(ps[0]); }).catch(() => {});
    return () => { port.current?.close().catch(() => {}); port.current = null; };
  }, [on]);
  const connect = async () => {
    const s = serial();
    if (!s) return setError('This browser cannot reach a scale. Use Chrome or Edge');
    try { await run(await s.requestPort()); } catch (e) { setError((e as Error).message); }
  };
  // A reading older than 3 seconds means the cable came loose.
  const fresh = reading && Date.now() - reading.at < 3000 ? reading : null;
  return { on, supported: !!serial(), state, reading: fresh, connect, error };
}
export type Scale = ReturnType<typeof useScale>;

export function ScaleButton({ scale }: { scale: Scale }) {
  if (!scale.on) return null;
  const live = scale.state === 'on' && scale.reading;
  return <button className={live ? 'screen-on' : ''} onClick={scale.connect}
    data-tip={!scale.supported ? 'Needs Chrome or Edge' : live ? 'Scale connected' : scale.error || 'Connect the scale on this computer'}>
    {live ? `Scale ${(scale.reading!.q / 1000).toFixed(3)} kg` : scale.state === 'lost' ? 'Scale not connected' : 'Connect scale'}</button>;
}

// ---------- Weight pad (till) ----------
type PadAsk = { v: Variant; start?: number; done: (r: { qty: number; hand: boolean } | null) => void };
let openPad: ((a: PadAsk) => void) | null = null;
/** Asks how much of an item sold by measure: from the live scale, or written by hand. */
export const askWeight = (v: Variant, start?: number) => new Promise<{ qty: number; hand: boolean } | null>((done) => openPad ? openPad({ v, start, done }) : done(null));

export function WeightPad({ till, scale }: { till: TillInfo | null; scale: Scale }) {
  const [a, setA] = useState<PadAsk | null>(null);
  const [val, setVal] = useState('');
  const [tare, setTare] = useState(true);
  const [err, setErr] = useState('');
  useEffect(() => { openPad = (x) => { setA(x); setVal(x.start ? String(x.start / (x.v.measure?.size ?? 1)) : ''); setErr(''); setTare(true); }; return () => { openPad = null; }; }, []);
  if (!a) return null;
  const v = a.v, m = v.measure!, unit = m.code.toLowerCase(), r = till?.scale;
  const handOk = !r || r.hand_written !== 'off';
  const price = v.units.find((u) => u.quantity === 1)!.selling_price;
  const live = scale.reading;
  const liveNet = live ? Math.max(0, live.q - (tare ? v.tare ?? 0 : 0)) : 0;
  const close = (x: { qty: number; hand: boolean } | null) => { setA(null); a.done(x); };
  const use = async (qty: number, hand: boolean) => {
    if (!qty) return setErr('Nothing weighed');
    if (qty < Math.max(1, v.min_qty ?? 0)) return setErr(`The smallest amount is ${qtyText(v.min_qty ?? 1, m)}`);
    if (v.confirm_qty && qty > v.confirm_qty && !(await ask(`${qtyText(qty, m)} of ${v.product_name}? That is more than usual. Check the weight.`, { ok: 'Yes, that much' }))) return;
    close({ qty, hand });
  };
  const handQty = Math.round((Number(val) || 0) * m.size);
  return (
    <div className="backdrop" onClick={() => close(null)}>
      <div className="modal weigh-pad" role="dialog" aria-labelledby="wp-title" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (live?.steady && !val) use(liveNet, false); else if (handOk) use(handQty, true); } if (e.key === 'Escape') close(null); }}>
        <h2 id="wp-title">{v.product_name}{v.options ? ` ${v.options}` : ''}</h2>
        <p className="muted">{tk(price)} per {unit}</p>
        {scale.on && (live ? (
          <div className={'wp-live' + (live.steady ? ' steady' : '')}>
            <span>Scale</span><b>{qtyText(liveNet, m)}</b><span>{live.steady ? 'steady' : 'settling…'}</span>
            {!!v.tare && <label className="row tight"><input type="checkbox" checked={tare} onChange={(e) => setTare(e.target.checked)} /> Take off tray {qtyText(v.tare, m)}</label>}
            <button className="primary" disabled={!live.steady || !liveNet} onClick={() => use(liveNet, false)}>Use {tk(Math.round(price * 100 * liveNet / m.size) / 100)}</button>
          </div>) : <p className="warn-line">Scale not connected. {handOk ? 'Use hand-written weight' : 'Connect the scale first'}</p>)}
        {handOk ? <>
          <label className="stack">Hand-written weight ({unit})
            <input autoFocus className="wp-input" inputMode="decimal" value={val} placeholder="0.000" onChange={(e) => setVal(e.target.value.replace(/[^\d.]/g, ''))} /></label>
          {(v.quick_qty?.length ?? 0) > 0 && <div className="row tight">{v.quick_qty!.map((q) => <button key={q} onClick={() => setVal(String(q / m.size))}>{qtyText(q, m)}</button>)}</div>}
          <div className="spread"><span className="muted">{handQty ? `${qtyText(handQty, m)} = ${tk(Math.round(price * 100 * handQty / m.size) / 100)}` : ''}{r?.hand_written === 'pin' ? ' · needs manager PIN' : ''}</span>
            <span className="row tight"><button onClick={() => close(null)}>Cancel</button><button className="primary" disabled={!handQty} onClick={() => use(handQty, true)}>Add</button></span></div>
        </> : <div className="row end"><button onClick={() => close(null)}>Cancel</button></div>}
        {err && <div className="err" role="alert">{err}</div>}
      </div>
    </div>
  );
}

/** Check sticker (F7): what a scale sticker means, without adding it. */
export async function checkSticker(code: string) {
  try { const s = await api<Sticker>(`/scale/read?code=${encodeURIComponent(code)}`); await tell(`${s.code}\n${s.text}${s.printed !== null && s.printed !== s.today ? `\nOn the sticker ${tk(s.printed / 100)}, at today's price ${tk(s.today / 100)}` : ''}`); }
  catch (e) { await tell((e as Error).message); }
}

// ---------- Barcodes (SVG) ----------
const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
/** Code 128 (set B) as bar/space widths. */
function code128(text: string) {
  const vals = [...text].map((ch) => ch.charCodeAt(0) - 32);
  const check = (104 + vals.reduce((t, v, i) => t + v * (i + 1), 0)) % 103;
  return [104, ...vals, check, 106].map((v) => C128[v]).join('');
}
const L = '0001101 0011001 0010011 0111101 0100011 0110001 0101111 0111011 0110111 0001011'.split(' ');
const G = '0100111 0110011 0011011 0100001 0011101 0111001 0000101 0010001 0001001 0010111'.split(' ');
const R = '1110010 1100110 1101100 1000010 1011100 1001110 1010000 1000100 1001000 1110100'.split(' ');
const PAR = 'LLLLLL LLGLGG LLGGLG LLGGGL LGLLGG LGGLLG LGGGLL LGLGLG LGLGGL LGGLGL'.split(' ');
/** EAN-13 as a string of modules (1 = bar). */
function ean13(code: string) {
  const d = [...code].map(Number), p = PAR[d[0]];
  return '101' + d.slice(1, 7).map((x, i) => (p[i] === 'L' ? L : G)[x]).join('') + '01010' + d.slice(7).map((x) => R[x]).join('') + '101';
}
/** The barcode as SVG markup, `h` mm tall, filling `w` mm. */
export function barcodeSvg(code: string, w: number, h: number) {
  let mods = '';
  if (/^\d{13}$/.test(code)) mods = ean13(code);
  else for (const [i, ch] of [...code128(code)].entries()) mods += (i % 2 ? '0' : '1').repeat(Number(ch));
  const quiet = 10, n = mods.length + quiet * 2;
  let x = quiet, rects = '';
  for (const run of mods.match(/1+|0+/g) ?? []) { if (run[0] === '1') rects += `<rect x="${x}" y="0" width="${run.length}" height="1"/>`; x += run.length; }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} 1" preserveAspectRatio="none" style="width:${w}mm;height:${h}mm;display:block">${rects}</svg>`;
}

// ---------- Label printing ----------
export type PrintedLabel = { id: number; barcode: string; name: string; options: string; weight: string; price_text: string; amount: number | string; printed_at: string; expires_at: string | null; printed_by: string; shelf_hours: number | null };
export function labelHtml(l: PrintedLabel, r: ScaleRules, shop: string) {
  const [w, h] = r.label_size.split('x').map(Number);
  const when = (s: string) => new Date(s).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const useBy = l.shelf_hours ? new Date(new Date(l.printed_at).getTime() + l.shelf_hours * 3600_000).toISOString() : null;
  const big = (k: 'name' | 'total') => r.label_big === k || r.label_big === 'both' ? ' big' : '';
  const line: Record<string, string> = {
    shop: `<div class="s">${esc(shop)}</div>`, item: `<div class="n${big('name')}">${esc(l.name)}${l.options ? ` ${esc(l.options)}` : ''}</div>`,
    weight: `<div>Net ${esc(l.weight)}</div>`, price: `<div>${esc(l.price_text)}</div>`, total: `<div class="t${big('total')}">${esc(tk(Number(l.amount)))}</div>`,
    packed: `<div class="s">Packed ${when(l.printed_at)}</div>`, use_by: useBy ? `<div class="s">Use by ${when(useBy)}</div>` : '',
    staff: l.printed_by ? `<div class="s">By ${esc(l.printed_by)}</div>` : '', note: r.label_note ? `<div class="s">${esc(r.label_note)}</div>` : '',
  };
  return `<!DOCTYPE html><html><head><style>@page{size:${w}mm ${h}mm;margin:0}body{margin:0;font:9px/1.2 Arial,sans-serif}
    .l{width:${w}mm;height:${h}mm;box-sizing:border-box;padding:1.5mm 2mm;overflow:hidden;display:flex;flex-direction:column;gap:.3mm}
    .n{font-weight:700}.big{font-size:13px}.t{font-weight:700}.s{font-size:7.5px}.c{font:8px monospace;text-align:center}</style></head>
    <body><div class="l">${r.label_lines.map((k) => line[k]).join('')}<div style="margin-top:auto">${barcodeSvg(l.barcode, w - 4, Math.max(7, h / 4))}<div class="c">${esc(l.barcode)}</div></div></div></body></html>`;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
/** Prints on the computer's printer (pick the label printer in the print window once; the browser remembers it). */
export function printLabel(html: string) {
  const f = document.createElement('iframe');
  Object.assign(f.style, { position: 'fixed', width: '0', height: '0', border: '0', right: '0', bottom: '0' });
  document.body.appendChild(f);
  f.contentDocument!.open(); f.contentDocument!.write(html); f.contentDocument!.close();
  setTimeout(() => { f.contentWindow!.focus(); f.contentWindow!.print(); setTimeout(() => f.remove(), 1000); }, 100);
}

// ---------- Weigh & label counter ----------
export function WeighLabel() {
  const [till, setTill] = useState<TillInfo | null>(null);
  const [shop, setShop] = useState('');
  const [items, setItems] = useState<Variant[]>([]);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<Variant | null>(null);
  const [val, setVal] = useState('');
  const [tare, setTare] = useState(true);
  const [err, setErr] = useState('');
  const [done, setDone] = useState<PrintedLabel[]>([]);
  useEffect(() => {
    api<TillInfo>('/till').then(setTill).catch(() => {});
    api<{ name: string }>('/settings').then((s) => setShop(s.name)).catch(() => {});
    apiAll<Variant>('/variants?q=').then((v) => setItems(v.filter((x) => x.measure)));
  }, []);
  const r = till?.scale;
  const scale = useScale(r);
  const shown = useMemo(() => { const t = q.trim().toLowerCase(); return items.filter((v) => !t || `${v.product_name} ${v.options} ${v.scale_code ?? ''}`.toLowerCase().includes(t)); }, [items, q]);
  if (!till) return <p className="muted">Loading…</p>;
  if (!r || !r.ways.station) return <div className="card"><h1>Weigh &amp; label</h1>
    <p>The Weigh &amp; label counter is off. Switch it on in <a href="#features">Setup → Features → Weighing scale</a> (Ways of weighing → Weigh &amp; label counter).</p></div>;
  const m = pick?.measure;
  const live = scale.reading, net = live && pick ? Math.max(0, live.q - (tare ? pick.tare ?? 0 : 0)) : 0;
  const handQty = m ? Math.round((Number(val) || 0) * m.size) : 0;
  const qty = val ? handQty : net, hand = !!val;
  const price = pick?.units.find((u) => u.quantity === 1)?.selling_price ?? 0;
  const print = async () => {
    setErr('');
    if (!pick || !qty) return setErr('Weigh the item first');
    if (!hand && !live?.steady) return setErr('Wait for a steady reading');
    if (pick.confirm_qty && qty > pick.confirm_qty && !(await ask(`${qtyText(qty, m)} of ${pick.product_name}? That is more than usual.`, { ok: 'Print' }))) return;
    try {
      const l = await api<PrintedLabel>('/scale/labels', { variant_id: pick.id, quantity: qty, hand_written: hand });
      printLabel(labelHtml(l, r, shop));
      setDone((d) => [l, ...d].slice(0, 12)); setVal('');
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <>
      <div className="spread page-head"><h1>Weigh &amp; label</h1><ScaleButton scale={scale} /></div>
      <div className="weigh-grid">
        <div className="card">
          <input autoFocus style={{ width: "100%" }} placeholder="Find an item or type its scale code" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="tiles weigh-tiles">{shown.map((v) => (
            <button key={v.id} className={'tile' + (pick?.id === v.id ? ' on' : '')} onClick={() => { setPick(v); setVal(''); setErr(''); }}>
              <b>{v.product_name}</b>{v.options && <span className="muted"> {v.options}</span>}
              <span className="muted">{v.scale_code ? `Code ${v.scale_code} · ` : ''}{tk(v.units.find((u) => u.quantity === 1)!.selling_price)}/{v.measure!.code.toLowerCase()}</span>
            </button>))}
            {!shown.length && <p className="muted">No items sold by measure. Set one up in Products (Sold by: per kg)</p>}</div>
        </div>
        <div className="card weigh-side">
          {!pick ? <p className="muted">Pick the item, put it on the scale, then print its sticker</p> : <>
            <h2>{pick.product_name}{pick.options ? ` ${pick.options}` : ''}</h2>
            <p className="muted">{tk(price)} per {m!.code.toLowerCase()}</p>
            {scale.on && (live ? <div className={'wp-live' + (live.steady ? ' steady' : '')}><span>Scale</span><b>{qtyText(net, m)}</b><span>{live.steady ? 'steady' : 'settling…'}</span>
              {!!pick.tare && <label className="row tight"><input type="checkbox" checked={tare} onChange={(e) => setTare(e.target.checked)} /> Take off tray {qtyText(pick.tare, m)}</label>}</div>
              : <p className="warn-line">Scale not connected</p>)}
            {r.hand_written !== 'off' && <label className="stack">Hand-written weight ({m!.code.toLowerCase()})
              <input className="wp-input" inputMode="decimal" value={val} placeholder={live ? 'Leave empty to use the scale' : '0.000'} onChange={(e) => setVal(e.target.value.replace(/[^\d.]/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && print()} /></label>}
            <div className="weigh-total"><span>{qty ? qtyText(qty, m) : '—'}</span><b>{qty ? tk(Math.round(price * 100 * qty / m!.size) / 100) : ''}</b></div>
            <button className="primary big" disabled={!qty} onClick={print}>Print sticker</button>
            {err && <div className="err" role="alert">{err}</div>}
          </>}
          {done.length > 0 && <><h3>Printed now</h3>
            <table className="inner"><tbody>{done.map((l) => <tr key={l.id}><td className="mono">{l.barcode}</td><td>{l.name}</td><td>{l.weight}</td><td className="r">{tk(Number(l.amount))}</td>
              <td><button className="link" onClick={() => printLabel(labelHtml(l, r, shop))}>Print again</button></td></tr>)}</tbody></table></>}
        </div>
      </div>
    </>
  );
}

// ---------- Reports → Weighing ----------
type WeighReport = { hand: { cashier: string; lines: number; bills: number; amount: string }[]; measured: { lines: number; hand: number; stickers: number };
  labels: { id: number; code: string; name: string; quantity: number; amount: string; hand_written: boolean; printed_by: string; printed_at: string; expires_at: string | null; invoice_no: string | null; measure: { code: string; size: number } }[] };
export function WeighingReport() {
  const [p, setP] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [d, setD] = useState<WeighReport | null>(null);
  useEffect(() => { api<WeighReport>(`/reports/weighing?from=${p.from}&to=${p.to}`).then(setD).catch(() => setD(null)); }, [p.from, p.to]);
  const unsold = d?.labels.filter((l) => !l.invoice_no) ?? [];
  const gone = unsold.filter((l) => l.expires_at && new Date(l.expires_at) < new Date());
  return (
    <>
      <div className="spread page-head"><h1>Weighing</h1><PeriodPicker value={p} onChange={setP} /></div>
      {d && <>
        <div className="stat-row">
          <div className="card"><span className="muted">Weighed lines sold</span><b>{d.measured.lines}</b></div>
          <div className="card"><span className="muted">Hand-written</span><b>{d.measured.hand}</b><span className="muted">{d.measured.lines ? Math.round(d.measured.hand * 100 / d.measured.lines) : 0}% of weighed lines</span></div>
          <div className="card"><span className="muted">From stickers</span><b>{d.measured.stickers}</b></div>
          <div className="card"><span className="muted">Stickers printed, not sold</span><b>{unsold.length}</b><span className="muted">{gone.length} ran out without a sale</span></div>
        </div>
        <div className="card">
          <h2>Hand-written weights by cashier</h2>
          <p className="muted">A cashier with many more than others is worth a look: compare with the scale now and then.</p>
          <table><thead><tr><th>Cashier</th><th className="r">Lines</th><th className="r">Bills</th><th className="r">Amount</th></tr></thead>
            <tbody>{d.hand.map((h) => <tr key={h.cashier}><td>{h.cashier || 'Not named'}</td><td className="r">{h.lines}</td><td className="r">{h.bills}</td><td className="r">{tk(Number(h.amount))}</td></tr>)}</tbody></table>
          {!d.hand.length && <div className="empty">No hand-written weights in this period</div>}
        </div>
        <div className="card">
          <h2>Stickers printed and sold</h2>
          <p className="muted">From the Weigh &amp; label counter. A sticker never sold may be a bag that was never paid for.</p>
          <table><thead><tr><th>Sticker</th><th>Item</th><th className="r">Weight</th><th className="r">Amount</th><th>Printed</th><th>Sold on</th></tr></thead>
            <tbody>{d.labels.map((l) => <tr key={l.id}><td className="mono">{l.code}</td><td>{l.name}{l.hand_written && <span className="hand-tag">Hand-written</span>}</td>
              <td className="r">{qtyText(l.quantity, { ...l.measure, unit_id: 0, name: '', measure: 'weight' })}</td><td className="r">{tk(Number(l.amount))}</td>
              <td>{new Date(l.printed_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}{l.printed_by && ` · ${l.printed_by}`}</td>
              <td>{l.invoice_no ?? (l.expires_at && new Date(l.expires_at) < new Date() ? <span className="bad-text">Ran out, not sold</span> : <span className="muted">Not sold yet</span>)}</td></tr>)}</tbody></table>
          {!d.labels.length && <div className="empty">No stickers printed in this period</div>}
        </div>
      </>}
    </>
  );
}
