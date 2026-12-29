// Re-order suggestions (Setup → Features): Buying → What to buy, its Setup card, the Dashboard card and
// Reports → Suggested vs ordered. The server works out every number; this page shows why and makes draft orders.
import { useEffect, useMemo, useState } from 'react';
import { api, qtyText, tk, today, type Category, type Measure } from '../../app/api';
import { Row as SetRow, Segmented } from '../setup/Rules';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';

export type ReorderRules = { lookback: number; recent: 'off' | 'mild' | 'strong'; skip_out: boolean; safety_days: number; lead_days: number; gap_days: number;
  new_days: number; slow_week: number; round: 'always' | 'half'; shelf_pct: number; dashboard: boolean };
type Status = 'urgent' | 'due' | 'new' | 'slow' | 'ok';
type Sug = { variant_id: number; sku: string; product_name: string; options: string; supplier_id: number | null; supplier: string | null; category_id: number;
  variant_unit_id: number; pack: number; unit: string; measure: Measure | null; stock: number; on_order: number; unit_price: number; mode: string; skipped: boolean; due_today: boolean;
  speed: number; days_left: number | null; base_qty: number; qty: number; status: Status; why: string };
type Supplier = { id: number; name: string; phone: string; lead_days: number | null; order_days: number[] | null; min_order: number };
type Data = { warehouse_id: number | null; warehouses: { id: number; name: string }[]; rows: Sug[]; suppliers: Supplier[]; rules: ReorderRules;
  boosts: { id: number; name: string; boost_pct: number; boost_until: string }[]; skips: { id: number; variant_id: number; product_name: string; sku: string; until: string; reason: string; skipped_by: string }[] };

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUS: Record<Status, [string, string, string]> = {
  urgent: ['Order today', 'out', 'Runs out before a delivery could arrive'], due: ['To order', 'low', 'Below what it needs until the next delivery'],
  slow: ['Slow seller', '', 'Sells under the slow limit a week: fixed min / max'], new: ['New item', 'unknown', 'Too little sales history'], ok: ['Enough', '', 'Has enough until the next delivery'] };
const day = (d: string) => new Date(d.slice(0, 10) + 'T00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const plusDays = (n: number) => { const d = new Date(today() + 'T12:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const listed = (r: Sug) => r.qty > 0 && !r.skipped && r.status !== 'ok';

export function WhatToBuy() {
  const [store, setStore] = useState<number | null>(null);
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [show, setShow] = useState<'order' | 'urgent' | 'all' | 'skipped'>('order');
  const [supplier, setSupplier] = useState(0);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [pick, setPick] = useState<Set<number>>(new Set());
  const [terms, setTerms] = useState<Supplier | null>(null);
  const [skip, setSkip] = useState<Sug | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const load = () => api<Data>(`/reorder${store ? `?warehouse_id=${store}` : ''}`).then((x) => {
    setD(x); setErr('');
    setQty(Object.fromEntries(x.rows.map((r) => [r.variant_id, String(r.qty)])));
    setPick(new Set(x.rows.filter(listed).map((r) => r.variant_id)));
  }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [store]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api<Category[]>('/categories').then(setCats).catch(() => {}); }, []);
  const groups = useMemo(() => {
    if (!d) return [];
    const test = { order: listed, urgent: (r: Sug) => listed(r) && r.status === 'urgent', all: (r: Sug) => !r.skipped, skipped: (r: Sug) => r.skipped }[show];
    const rows = d.rows.filter(test).filter((r) => !supplier || r.supplier_id === supplier);
    const m = new Map<number, Sug[]>();
    for (const r of rows) { const k = r.supplier_id ?? 0; if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
    return [...m.entries()].map(([k, rs]) => ({ s: d.suppliers.find((x) => x.id === k) ?? null, rows: rs }));
  }, [d, show, supplier]);
  if (!d) return err ? <><h1>What to buy</h1><div className="err">{err}</div></> : null;
  const n = (r: Sug) => Number(qty[r.variant_id]) || 0;
  const chosen = d.rows.filter((r) => pick.has(r.variant_id) && n(r) > 0 && r.supplier_id);
  const make = async () => {
    setErr(''); setMsg('');
    try {
      const made = await api<{ po_no: string }[]>('/reorder/orders', { warehouse_id: d.warehouse_id, lines: chosen.map((r) => ({ variant_unit_id: r.variant_unit_id, quantity: n(r), suggested_qty: r.qty })) });
      setMsg(`Draft order${made.length === 1 ? '' : 's'} ${made.map((m) => m.po_no).join(', ')} made. Check and send them in Buying → Purchase orders.`);
      load();
    } catch (e) { setErr((e as Error).message); }
  };
  const count = { order: d.rows.filter(listed).length, urgent: d.rows.filter((r) => listed(r) && r.status === 'urgent').length, all: d.rows.filter((r) => !r.skipped).length, skipped: d.rows.filter((r) => r.skipped).length };
  return (
    <>
      <div className="spread page-head"><h1>What to buy</h1>
        <span className="row tight">
          {d.warehouses.length > 1 && <select aria-label="Store" value={d.warehouse_id ?? ''} onChange={(e) => setStore(Number(e.target.value))}>
            {d.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}
          <select aria-label="Supplier" value={supplier} onChange={(e) => setSupplier(Number(e.target.value))}>
            <option value={0}>Every supplier</option>{d.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <span data-tip={chosen.length ? 'One draft order per supplier. Nothing is sent' : 'Tick items with a quantity first'}>
            <button className="primary" disabled={!chosen.length} onClick={make}>Make draft orders{chosen.length ? ` (${chosen.length})` : ''}</button></span>
        </span></div>
      <p className="muted">Worked out from the last {d.rules.lookback} days of sales{d.rules.skip_out ? ' (sold-out days left out)' : ''}, each supplier's delivery and order days, and {d.rules.safety_days} days of safety stock. Change the rules in <a href="#features">Setup → Features</a>.</p>
      {err && <div className="err" role="alert">{err}</div>}
      {msg && <div className="ok" role="status">{msg}</div>}
      <div className="row">
        {([['order', 'To order'], ['urgent', 'Running out'], ['all', 'Every item'], ['skipped', 'Skipped']] as const).map(([k, t]) => (
          <span key={k} className={'chip' + (show === k ? ' on' : '')} onClick={() => setShow(k)}>{t} ({count[k]})</span>))}
      </div>
      <Boosts d={d} cats={cats} reload={load} setErr={setErr} />
      {groups.length === 0 && <div className="card"><p className="muted" style={{ margin: 0 }}>{show === 'order' ? 'Nothing to order: every item has enough until its next delivery.' : 'Nothing here.'}</p></div>}
      {groups.map(({ s, rows }) => {
        const total = rows.filter((r) => pick.has(r.variant_id)).reduce((t, r) => t + n(r) * r.unit_price, 0);
        const due = s && (!s.order_days?.length || s.order_days.includes(new Date(today() + 'T12:00').getDay()));
        return (
          <div key={s?.id ?? 0} className="card flush" style={{ marginBottom: 16 }}>
            <div className="spread" style={{ padding: '12px 16px' }}>
              <span><b>{s?.name ?? 'No usual supplier'}</b>{' '}
                {s ? <span className="muted">· delivery {s.lead_days ?? `${d.rules.lead_days} (default)`} days · {s.order_days?.length ? `orders on ${s.order_days.map((x) => DAYS[x]).join(', ')}` : 'any day'}{Number(s.min_order) > 0 && ` · min order ${tk(Number(s.min_order))}`}</span>
                  : <span className="muted">· set a usual supplier on these products to order them</span>}
                {s && due && <span className="badge low" style={{ marginLeft: 8 }}>Order day today</span>}</span>
              <span className="row tight">{s && <><b>{tk(total)}</b>{Number(s.min_order) > 0 && total > 0 && total < Number(s.min_order) && <span className="warn-text">below the minimum</span>}
                <button onClick={() => setTerms(s)}>Ordering terms</button></>}</span>
            </div>
            <table>
              <thead><tr><th /><th>Item</th><th>Why</th><th className="r">In stock</th><th className="r">On order</th><th className="r">Sells a day</th><th>Order</th><th className="r">Cost</th><th /></tr></thead>
              <tbody>{rows.map((r) => {
                const [label, cls, tip] = STATUS[r.status];
                return <tr key={r.variant_id}>
                  <td><input type="checkbox" aria-label={`Order ${r.product_name} ${r.options}`} disabled={!r.supplier_id} checked={pick.has(r.variant_id)}
                    onChange={() => setPick((p) => { const x = new Set(p); if (x.has(r.variant_id)) x.delete(r.variant_id); else x.add(r.variant_id); return x; })} /></td>
                  <td><b>{r.product_name}</b> <span className="muted">{r.options}</span><div className="muted mono">{r.sku}</div></td>
                  <td style={{ maxWidth: 340 }}><span className={'badge ' + cls} data-tip={tip}>{label}</span><div className="muted" style={{ fontSize: 12 }}>{r.why}</div></td>
                  <td className="r">{qtyText(r.stock, r.measure)}{r.days_left !== null && <div className={'muted' + (r.status === 'urgent' ? ' bad-text' : '')}>{r.days_left < 100 ? `${Math.round(r.days_left * 10) / 10} days` : 'plenty'}</div>}</td>
                  <td className="r">{r.on_order ? qtyText(r.on_order, r.measure) : '—'}</td>
                  <td className="r">{r.speed ? qtyText(Math.round(r.speed * 10) / 10, r.measure) : '—'}</td>
                  <td><span className="row tight"><input className="num" aria-label="Quantity to order" value={qty[r.variant_id] ?? ''} onChange={(e) => setQty((q) => ({ ...q, [r.variant_id]: e.target.value.replace(/\D/g, '') }))} />
                    <span className="muted">{r.unit}{r.pack > 1 && ` of ${qtyText(r.pack, r.measure)}`}</span></span>
                    {n(r) !== r.qty && <div className="muted" style={{ fontSize: 12 }}>suggested {r.qty}</div>}</td>
                  <td className="r">{tk(n(r) * r.unit_price)}</td>
                  <td>{!r.skipped && <button className="link" onClick={() => setSkip(r)} data-tip="Leave it out until a date">Skip</button>}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        );
      })}
      {show === 'skipped' && d.skips.length > 0 && <div className="card flush"><table>
        <thead><tr><th>Item</th><th>Until</th><th>Why</th><th>By</th><th /></tr></thead>
        <tbody>{d.skips.map((k) => <tr key={k.id}><td>{k.product_name} <span className="muted mono">{k.sku}</span></td><td>{day(k.until)}</td><td>{k.reason}</td><td>{k.skipped_by}</td>
          <td><button className="link" onClick={() => api(`/reorder/skips/${k.id}/remove`, {}).then(load).catch((e) => setErr(e.message))}>Suggest again</button></td></tr>)}</tbody>
      </table></div>}
      {terms && <Terms s={terms} close={(ok) => { setTerms(null); if (ok) load(); }} />}
      {skip && <Skip r={skip} store={d.warehouse_id} close={(ok) => { setSkip(null); if (ok) load(); }} />}
    </>
  );
}

// "Expect more sales" on a category: Eid, Ramadan, winter, a school term.
function Boosts({ d, cats, reload, setErr }: { d: Data; cats: Category[]; reload: () => void; setErr: (s: string) => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ cat: 0, pct: '50', until: plusDays(14) });
  const save = (category_id: number, pct: number, until: string | null) => api('/reorder/boost', { category_id, pct, until }).then(() => { reload(); setF((x) => ({ ...x, cat: 0 })); }).catch((e) => setErr(e.message));
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="spread"><span><b>Expect more sales</b> <span className="muted">· for a festival or season, on a category and its sub-categories</span></span>
        <button className="link" onClick={() => setOpen(!open)}>{open ? 'Close' : d.boosts.length ? `${d.boosts.length} running · change` : 'Add'}</button></div>
      {d.boosts.length > 0 && <div className="row" style={{ marginTop: 8 }}>{d.boosts.map((b) => <span key={b.id} className="chip on">{b.name} {b.boost_pct > 0 ? '+' : ''}{b.boost_pct}% until {day(b.boost_until)}
        {' '}<button className="link" aria-label={`Remove ${b.name}`} onClick={() => save(b.id, 0, null)}>×</button></span>)}</div>}
      {open && <div className="row" style={{ marginTop: 8 }}>
        <select aria-label="Category" value={f.cat} onChange={(e) => setF({ ...f, cat: Number(e.target.value) })}>
          <option value={0}>Pick a category…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <input className="num" aria-label="Percent more" value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value.replace(/[^\d-]/g, '') })} />% more until
        <input type="date" aria-label="Until" value={f.until} min={today()} onChange={(e) => setF({ ...f, until: e.target.value })} />
        <span data-tip={f.cat ? undefined : 'Pick a category first'}><button disabled={!f.cat || !Number(f.pct)} onClick={() => save(f.cat, Number(f.pct), f.until)}>Save</button></span>
        <span className="muted">Use a minus number to expect less, e.g. -30 after the season</span>
      </div>}
    </div>
  );
}

function Terms({ s, close }: { s: Supplier; close: (ok: boolean) => void }) {
  const [lead, setLead] = useState(s.lead_days === null ? '' : String(s.lead_days));
  const [days, setDays] = useState<number[]>(s.order_days ?? []);
  const [min, setMin] = useState(String(Number(s.min_order) || ''));
  const [err, setErr] = useState('');
  const save = () => api(`/suppliers/${s.id}/terms`, { lead_days: lead === '' ? null : Number(lead), order_days: days.length ? days : null, min_order: Number(min) || 0 })
    .then(() => close(true)).catch((e) => setErr(e.message));
  return (
    <div className="backdrop" onClick={() => close(false)}>
      <div className="modal" role="dialog" aria-label="Ordering terms" onClick={(e) => e.stopPropagation()}>
        <h2>Ordering terms · {s.name}</h2>
        <div className="row"><span style={{ width: 170 }}>Delivery takes</span><input className="num" aria-label="Delivery days" value={lead} placeholder="default" onChange={(e) => setLead(e.target.value.replace(/\D/g, ''))} /> days after ordering</div>
        <div className="row"><span style={{ width: 170 }}>You order on</span>{DAYS.map((n, i) => <label key={i} className="row tight"><input type="checkbox" checked={days.includes(i)}
          onChange={(e) => setDays(e.target.checked ? [...days, i].sort() : days.filter((x) => x !== i))} />{n}</label>)}</div>
        <p className="muted" style={{ marginTop: -4 }}>No day ticked = any day. Ordering twice a week means each order only needs to last 3–4 days.</p>
        <div className="row"><span style={{ width: 170 }}>Smallest order</span><input className="num" aria-label="Smallest order" value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d.]/g, ''))} /> <span className="muted">0 = none</span></div>
        {err && <div className="err">{err}</div>}
        <div className="row end"><button onClick={() => close(false)}>Cancel</button><button className="primary" onClick={save}>Save</button></div>
      </div>
    </div>
  );
}

function Skip({ r, store, close }: { r: Sug; store: number | null; close: (ok: boolean) => void }) {
  const [until, setUntil] = useState(plusDays(7));
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const save = () => api('/reorder/skip', { variant_id: r.variant_id, warehouse_id: store, until, reason }).then(() => close(true)).catch((e) => setErr(e.message));
  return (
    <div className="backdrop" onClick={() => close(false)}>
      <div className="modal" role="dialog" aria-label="Skip item" onClick={(e) => e.stopPropagation()}>
        <h2>Leave out {r.product_name} {r.options}</h2>
        <div className="row"><span style={{ width: 120 }}>Until</span><input type="date" aria-label="Until" value={until} min={today()} onChange={(e) => setUntil(e.target.value)} /></div>
        <div className="row"><span style={{ width: 120 }}>Why</span><input className="grow" aria-label="Why" value={reason} placeholder="e.g. Supplier has none, line stopped" onChange={(e) => setReason(e.target.value)} /></div>
        <p className="muted">To stop it for good, set the product to "Don't re-order" in Products.</p>
        {err && <div className="err">{err}</div>}
        <div className="row end"><button onClick={() => close(false)}>Cancel</button>
          <span data-tip={reason.trim().length >= 2 ? undefined : 'Say why first'}><button className="primary" disabled={reason.trim().length < 2} onClick={save}>Skip</button></span></div>
      </div>
    </div>
  );
}

// ---------- Setup → Features → Re-order suggestions ----------
export function ReorderCard({ r, set }: { r: ReorderRules; set: (p: Partial<ReorderRules>) => void }) {
  return <>
    <SetRow label="Look back over" hint="Days of sales used to work out how fast each item sells" rec="28 days">
      <Segmented label="Look back over" value={r.lookback} onChange={(v) => set({ lookback: v })} options={[[14, '14 days'], [28, '28 days'], [56, '56 days'], [90, '90 days']]}
        tips={{ 14: 'Follows changes fast, jumpier', 28: 'Most shops', 56: 'Steadier', 90: 'Slow-moving shops' }} />
    </SetRow>
    <SetRow label="Recent days count more" hint="The last 7 days weigh more, so a sudden rise shows quickly" rec="Mild">
      <Segmented label="Recent days count more" value={r.recent} onChange={(v) => set({ recent: v })} options={[['off', 'Off'], ['mild', 'Mild (×2)'], ['strong', 'Strong (×4)']]} />
    </SetRow>
    <SetRow label="Leave out sold-out days" hint="A week with no stock does not mean nobody wants it" rec="On">
      <Segmented label="Leave out sold-out days" value={r.skip_out} onChange={(v) => set({ skip_out: v })} options={[[true, 'On'], [false, 'Off']]} />
    </SetRow>
    <SetRow label="Safety stock" hint="Extra days of stock for surprises: a late delivery, a busy day" rec="3 days">
      <Segmented label="Safety stock" value={r.safety_days} onChange={(v) => set({ safety_days: v })} options={[[0, 'None'], [2, '2 days'], [3, '3 days'], [5, '5 days'], [7, '7 days'], [14, '14 days']]} />
    </SetRow>
    <SetRow label="Delivery takes" hint="For suppliers without their own (set in What to buy → Ordering terms)" rec="3 days">
      <Segmented label="Default delivery days" value={r.lead_days} onChange={(v) => set({ lead_days: v })} options={[[1, '1 day'], [2, '2 days'], [3, '3 days'], [7, '7 days'], [14, '14 days'], [30, '30 days']]} />
    </SetRow>
    <SetRow label="You order every" hint="For suppliers without order days. Each order lasts until the next one arrives" rec="Week">
      <Segmented label="Default order gap" value={r.gap_days} onChange={(v) => set({ gap_days: v })} options={[[1, 'Day'], [3, '3 days'], [7, 'Week'], [14, '2 weeks']]} />
    </SetRow>
    <SetRow label="New items" hint="Until then there are too few sales: its min is used, or you decide" rec="14 days">
      <Segmented label="New items for" value={r.new_days} onChange={(v) => set({ new_days: v })} options={[[7, '7 days'], [14, '14 days'], [30, '30 days']]} />
    </SetRow>
    <SetRow label="Slow sellers" hint="Selling fewer a week than this (phones, big sizes): ordered by their min and max" rec="1 a week">
      <Segmented label="Slow below" value={r.slow_week} onChange={(v) => set({ slow_week: v })} options={[[0.5, '½ a week'], [1, '1 a week'], [2, '2 a week']]} />
    </SetRow>
    <SetRow label="Round to whole packs" hint="Suppliers sell cartons" rec="Always up">
      <Segmented label="Round to packs" value={r.round} onChange={(v) => set({ round: v })} options={[['always', 'Always up'], ['half', 'Only above half a pack']]} />
    </SetRow>
    <SetRow label="Short-life items" hint="Milk, bread, eggs: never order more than this part of what sells before it expires (from past batches)" rec="80%">
      <Segmented label="Short-life limit" value={r.shelf_pct} onChange={(v) => set({ shelf_pct: v })} options={[[60, '60%'], [80, '80%'], [100, '100%']]} />
    </SetRow>
    <SetRow label="Running-out card" hint="On the Dashboard: items that will run out before a delivery" rec="On">
      <Segmented label="Running-out card" value={r.dashboard} onChange={(v) => set({ dashboard: v })} options={[[true, 'On'], [false, 'Off']]} />
    </SetRow>
    <SetRow label="Pages" hint="The list, and orders made by themselves">
      <span className="row tight"><a href="#what-to-buy">Buying → What to buy</a> · <a href="#automations">Setup → Automations</a></span>
    </SetRow>
  </>;
}

/** Dashboard: items running out before their delivery, and items to order. */
export function RunningOutCard() {
  const [s, setS] = useState<{ urgent: number; due: number } | null>(null);
  useEffect(() => { api<{ urgent: number; due: number } | null>('/reorder/summary').then(setS).catch(() => {}); }, []);
  if (!s || !(s.urgent + s.due)) return null;
  return (
    <div className="card stat click" onClick={() => { location.hash = 'what-to-buy'; }} data-tip="Buying → What to buy">
      <div className="label">To buy</div>
      <div className={'value' + (s.urgent ? ' bad-text' : '')}>{s.urgent + s.due} items</div>
      <div className="muted">{s.urgent ? `${s.urgent} run out before a delivery could arrive` : 'below what they need until the next delivery'}</div>
    </div>
  );
}

// ---------- Reports → Suggested vs ordered ----------
type RepLine = { id: number; po_no: string; status: string; created_at: string; prepared_by: string; automation: string | null; supplier: string; product_name: string; sku: string;
  unit: string; suggested_qty: number; quantity: number; received_qty: number; unit_price: number };
export function ReorderReport() {
  const [p, setP] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [rows, setRows] = useState<RepLine[]>([]);
  const [only, setOnly] = useState(false);
  useEffect(() => { api<RepLine[]>(`/reorder/report?from=${p.from}&to=${p.to}`).then(setRows).catch(() => {}); }, [p]);
  const off = (r: RepLine) => r.suggested_qty ? Math.round((r.quantity - r.suggested_qty) / r.suggested_qty * 100) : 100;
  const big = (r: RepLine) => Math.abs(off(r)) >= 30;
  const shown = only ? rows.filter(big) : rows;
  return (
    <>
      <div className="spread page-head"><h1>Suggested vs ordered</h1><PeriodPicker value={p} onChange={setP} /></div>
      <p className="muted">Order lines made from What to buy or by an automation: what the system suggested and what was ordered. Big differences are worth a look: a mistake, or ordering for a friend.</p>
      <div className="row"><span className={'chip' + (!only ? ' on' : '')} onClick={() => setOnly(false)}>All ({rows.length})</span>
        <span className={'chip' + (only ? ' on' : '')} onClick={() => setOnly(true)}>30% or more off ({rows.filter(big).length})</span></div>
      <div className="card flush"><table>
        <thead><tr><th>Order</th><th>Supplier</th><th>Item</th><th className="r">Suggested</th><th className="r">Ordered</th><th className="r">Difference</th><th className="r">Received</th><th>By</th></tr></thead>
        <tbody>{shown.map((r) => <tr key={r.id}><td className="mono">{r.po_no}<div className="muted">{new Date(r.created_at).toLocaleDateString('en-GB')} · {r.status}</div></td>
          <td>{r.supplier}</td><td>{r.product_name} <span className="muted mono">{r.sku}</span></td>
          <td className="r">{r.suggested_qty} {r.unit}</td><td className="r">{r.quantity}</td>
          <td className={'r' + (big(r) ? ' warn-text' : '')}>{off(r) > 0 ? '+' : ''}{off(r)}%</td><td className="r">{r.received_qty}</td>
          <td>{r.automation ? <>Automation<div className="muted">{r.automation}</div></> : r.prepared_by}</td></tr>)}</tbody>
      </table>{shown.length === 0 && <p className="muted" style={{ padding: 16 }}>No suggested orders in this period.</p>}</div>
    </>
  );
}
