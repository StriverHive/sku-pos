import { ask, askText } from '../../components/Dialog';
import { useEffect, useMemo, useState } from 'react';
import { api, apiAll, day, packs, tk, type Grn, type PO, type POStatus, type POSummary, type Supplier, type Variant, today, shift } from '../../app/api';
import { GRNDoc, PODoc, StatusBadge } from '../../components/Docs';
import { useStore } from '../../components/StorePicker';
import { SplitTable, splitItems, splitPayload, splitTooMuch, type SplitState } from './Split';
import { BatchRows, batchPayload, batchProblem, newBatch, PriceCheck, type BatchRow, type PriceItem } from '../inventory/Batches';

type View = { kind: 'list' } | { kind: 'edit'; po?: PO; prefill?: { supplier_id: number | null; lines: Draft[] } } | { kind: 'view'; id: number } | { kind: 'receive'; id: number };
type Draft = { variant_unit_id: number; quantity: number; unit_price: number; label: string; units: { id: number; label: string; pack: number }[]; cost: number };

// The screen lives in the address (#purchase-orders/view/12), so Back and refresh keep your place.
// A prefilled new order (from low stock) is carried in memory; on refresh it opens empty.
let carry: Extract<View, { kind: 'edit' }> | null = null;
const go = (v: View) => {
  if (v.kind === 'edit') carry = v;
  location.hash = 'purchase-orders' + (v.kind === 'list' ? '' : v.kind === 'edit' ? (v.po ? `/edit/${v.po.id}` : '/new') : `/${v.kind}/${v.id}`);
};

export function Purchasing({ sub }: { sub: string }) {
  const [kind, idStr] = sub.split('/');
  const id = Number(idStr);
  if (kind === 'new') return <Editor key="new" prefill={carry?.prefill} go={go} />;
  if (kind === 'edit' && id) return <EditById id={id} />;
  if (kind === 'view' && id) return <Detail key={id} id={id} go={go} />;
  if (kind === 'receive' && id) return <Receive key={id} id={id} go={go} />;
  return <List go={go} />;
}

function EditById({ id }: { id: number }) {
  const [po, setPo] = useState<PO | null>(carry?.po?.id === id ? carry.po : null);
  useEffect(() => { if (!po) api<PO>(`/purchase-orders/${id}`).then(setPo); }, [id]);
  return po ? <Editor po={po} go={go} /> : <p className="muted">Loading…</p>;
}

// ---------- list ----------
const FILTERS: [string, string][] = [['open', 'Open'], ['draft', 'Draft'], ['sent', 'Sent'], ['partial', 'Partly received'], ['received', 'Received'], ['closed', 'Closed short'], ['cancelled', 'Cancelled'], ['all', 'All']];

function List({ go }: { go: (v: View) => void }) {
  const [filter, setFilter] = useState('open');
  const [rows, setRows] = useState<POSummary[]>([]);
  const [suggest, setSuggest] = useState(false);
  useEffect(() => { api<POSummary[]>(`/purchase-orders?status=${filter}`).then(setRows); }, [filter]);
  const now = today();

  return (
    <>
      <div className="spread page-head"><h1>Purchase orders</h1>
        <div className="row" style={{ margin: 0 }}>
          <button onClick={() => setSuggest(true)}>Order from low stock</button>
          <button className="primary" onClick={() => go({ kind: 'edit' })}>New purchase order</button>
        </div>
      </div>
      <div className="steps" style={{ marginBottom: 12 }}>
        How it works: <b>1. Order</b> (send the PO to the supplier) → <b>2. Receive</b> (count what arrived; only that goes into stock) → <b>3. Done</b> when everything has come, or close it if the rest won't come.
      </div>
      <div style={{ marginBottom: 8 }}>
        {FILTERS.map(([k, l]) => <span key={k} className={'chip' + (filter === k ? ' on' : '')} onClick={() => setFilter(k)}>{l}</span>)}
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <table>
          <thead><tr><th>Order</th><th>Supplier</th><th>Ordered</th><th>Expected</th><th className="r">Items</th><th className="r">Value</th><th>Received</th><th>Status</th></tr></thead>
          <tbody>{rows.map((r) => {
            const late = r.expected_date && r.expected_date.slice(0, 10) < now && ['sent', 'partial'].includes(r.status);
            return (
              <tr key={r.id} className="click" onClick={() => go({ kind: 'view', id: r.id })}>
                <td className="mono">{r.po_no}<div className="muted">{r.prepared_by}</div></td>
                <td>{r.supplier}</td>
                <td>{day(r.created_at)}</td>
                <td>{day(r.expected_date)}{late && <div><span className="badge out">Late</span></div>}</td>
                <td className="r">{r.items}</td>
                <td className="r">{tk(r.total)}</td>
                <td><Progress got={r.received_qty} of={r.ordered_qty} /></td>
                <td><StatusBadge s={r.status} /></td>
              </tr>
            );
          })}</tbody>
        </table>
        {rows.length === 0 && <div className="empty"><b>No purchase orders here</b><span className="muted">Try another filter, or start one with New purchase order.</span></div>}
      </div>
      {suggest && <Suggest close={() => setSuggest(false)} pick={(prefill) => go({ kind: 'edit', prefill })} />}
    </>
  );
}

const Progress = ({ got, of }: { got: number; of: number }) => (
  <div style={{ minWidth: 90 }}>
    <div style={{ height: 6, background: '#eef0f3', borderRadius: 3 }}><div style={{ width: `${of ? Math.min(100, (got / of) * 100) : 0}%`, height: 6, background: 'var(--accent)', borderRadius: 3 }} /></div>
    <span className="muted">{got} of {of}</span>
  </div>
);

// ---------- "order from low stock" ----------
type Sug = { variant_id: number; sku: string; product_name: string; options: string; supplier_id: number | null; supplier: string | null;
  stock_quantity: number; reorder_level: number; on_order: number; variant_unit_id: number; pack: number; unit: string; quantity: number; unit_price: number; cost_price: number };

function Suggest({ close, pick }: { close: () => void; pick: (p: { supplier_id: number | null; lines: Draft[] }) => void }) {
  const [rows, setRows] = useState<Sug[] | null>(null);
  useEffect(() => { api<Sug[]>('/purchase-orders/suggest').then(setRows); }, []);
  const groups = useMemo(() => {
    const m = new Map<string, Sug[]>();
    for (const r of rows ?? []) { const k = r.supplier ?? 'No usual supplier set'; m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.entries()];
  }, [rows]);

  return (
    <div className="backdrop" onClick={close}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="spread"><h2>Order from low stock</h2><button onClick={close}>Close</button></div>
        <p className="muted">Items at or below their reorder level that are not already on order, grouped by their usual supplier. Quantities refill to twice the reorder level, in whole packs.</p>
        {!rows ? <p className="muted">Loading…</p> : groups.length === 0 ? <p className="ok">Nothing needs ordering right now.</p> : groups.map(([name, list]) => (
          <div key={name} className="card">
            <div className="spread"><b>{name}</b>
              <button className="primary" onClick={() => pick({ supplier_id: list[0].supplier_id, lines: list.map((s) => ({
                variant_unit_id: s.variant_unit_id, quantity: s.quantity, unit_price: s.unit_price, cost: s.cost_price,
                label: `${s.product_name} ${s.options}`.trim(), units: [{ id: s.variant_unit_id, label: s.unit, pack: s.pack }] })) })}>
                Create order ({list.length} items)
              </button>
            </div>
            {list.map((s) => (
              <div key={s.variant_id} className="spread muted" style={{ fontSize: 13 }}>
                <span>{s.product_name} {s.options}: {s.stock_quantity} left (reorder at {s.reorder_level})</span>
                <span>order {s.quantity} {s.unit}{s.pack > 1 && ` of ${s.pack}`}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- create / edit a draft ----------
const unitsOf = (v: Variant) => v.units.map((u) => ({ id: u.id, label: u.unit + (u.quantity > 1 ? ` of ${u.quantity}` : ''), pack: u.quantity }));
const isoIn = (days: number) => shift({ days });

function Editor({ po, prefill, go }: { po?: PO; prefill?: { supplier_id: number | null; lines: Draft[] }; go: (v: View) => void }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [all, setAll] = useState<Variant[]>([]);
  const [supplier, setSupplier] = useState<number>(po?.supplier_id ?? prefill?.supplier_id ?? 0);
  const [expected, setExpected] = useState(po?.expected_date?.slice(0, 10) ?? '');
  const [note, setNote] = useState(po?.note ?? '');
  const [lines, setLines] = useState<Draft[]>(prefill?.lines ?? []);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [browse, setBrowse] = useState(false);
  const [flash, setFlash] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Supplier[]>('/suppliers').then(setSuppliers);
    apiAll<Variant>('/variants?q=').then((vs) => {
      setAll(vs);
      // Give prefilled / existing lines their full unit list.
      const find = (vuId: number) => vs.find((v) => v.units.some((u) => u.id === vuId));
      if (po) setLines(po.lines.map((l) => { const v = find(l.variant_unit_id); return { variant_unit_id: l.variant_unit_id, quantity: l.quantity, unit_price: l.unit_price,
        cost: l.cost_price, label: `${l.product_name} ${l.options}`.trim(), units: v ? unitsOf(v) : [{ id: l.variant_unit_id, label: l.unit, pack: l.pack }] }; }));
      else setLines((ls) => ls.map((l) => { const v = find(l.variant_unit_id); return v ? { ...l, units: unitsOf(v) } : l; }));
    });
  }, [po]);

  const t = q.trim().toLowerCase();
  const found = t ? all.filter((v) => v.is_active && `${v.product_name} ${v.options} ${v.sku}`.toLowerCase().includes(t)).slice(0, 8) : [];

  // Add items. An item already on the order gets its quantity raised instead of a second line.
  const addMany = (items: { v: Variant; unitId?: number; qty?: number }[]) => {
    setLines((ls) => {
      const out = [...ls];
      for (const { v, unitId, qty = 1 } of items) {
        const i = out.findIndex((l) => v.units.some((u) => u.id === l.variant_unit_id));
        if (i >= 0) { out[i] = { ...out[i], quantity: out[i].quantity + qty }; continue; }
        const u = v.units.find((x) => x.id === unitId) ?? v.units[v.units.length - 1];
        out.push({ variant_unit_id: u.id, quantity: qty, unit_price: Math.round(v.cost_price * u.quantity * 100) / 100, cost: v.cost_price,
          label: `${v.product_name} ${v.options}`.trim(), units: unitsOf(v) });
      }
      return out;
    });
    const first = items.find((x) => x.v.supplier_id);
    if (!supplier && first) setSupplier(first.v.supplier_id!);
    setFlash(items.length === 1 ? `Added ${items[0].v.product_name} ${items[0].v.options}`.trim() : `Added ${items.length} items`);
  };

  // Enter: an exact barcode or SKU is a scan (adds that pack size); otherwise add the highlighted result.
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, found.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Escape') setQ('');
    else if (e.key === 'Enter') {
      e.preventDefault();
      const code = q.trim();
      const scanned = all.find((v) => v.sku.toLowerCase() === code.toLowerCase() || v.units.some((u) => u.barcode === code));
      if (scanned) addMany([{ v: scanned, unitId: scanned.units.find((u) => u.barcode === code)?.id }]);
      else if (found[hi]) addMany([{ v: found[hi] }]);
      else { setFlash(`Nothing matches "${code}"`); return; }
      setQ(''); setHi(0);
    }
  };

  const mine = all.filter((v) => v.is_active && v.supplier_id === supplier && !lines.some((l) => v.units.some((u) => u.id === l.variant_unit_id)));
  const set = (i: number, p: Partial<Draft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const kept = lines.filter((l) => l.quantity > 0);
  const total = kept.reduce((s, l) => s + l.quantity * l.unit_price, 0);
  const dearer = kept.filter((l) => { const u = l.units.find((x) => x.id === l.variant_unit_id); return l.cost > 0 && l.unit_price > l.cost * (u?.pack ?? 1) * 1.005; }).length;
  const why = !supplier && !kept.length ? 'Choose a supplier and add at least one item' : !supplier ? 'Choose a supplier' : !kept.length ? 'Add at least one item with a quantity' : '';

  const save = async (send: boolean) => {
    setErr(''); setBusy(true);
    try {
      const body = { supplier_id: supplier, expected_date: expected || null, note, send,
        lines: kept.map((l) => ({ variant_unit_id: l.variant_unit_id, quantity: l.quantity, unit_price: l.unit_price })) };
      const r = await api<PO>(po ? `/purchase-orders/${po.id}` : '/purchase-orders', body);
      go({ kind: 'view', id: r.id });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <>
      <div className="spread page-head"><h1>{po ? `Edit ${po.po_no}` : 'New purchase order'}</h1><button onClick={() => go(po ? { kind: 'view', id: po.id } : { kind: 'list' })}>Back</button></div>
      <div className="card">
        <div className="form-grid">
          <label className="stack">Supplier
            <select value={supplier} onChange={(e) => setSupplier(Number(e.target.value))}>
              <option value={0}>Choose supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <div className="stack">
            <label htmlFor="po-date">Deliver by (optional)</label>
            <div className="row tight">
              <input id="po-date" type="date" value={expected} min={isoIn(0)} onChange={(e) => setExpected(e.target.value)} />
              {([['Tomorrow', 1], ['In 3 days', 3], ['In 1 week', 7]] as const).map(([l, d]) => (
                <button key={l} type="button" className={'chip' + (expected === isoIn(d) ? ' on' : '')} onClick={() => setExpected(isoIn(d))}>{l}</button>
              ))}
            </div>
          </div>
          <label className="stack wide">Note to supplier (optional)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </div>
      </div>

      <div className="card">
        <div className="spread" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>Items</h2>
          <div className="row tight">
            {supplier > 0 && <button disabled={!mine.length} title={mine.length ? '' : 'All of this supplier\'s items are already on the order'}
              onClick={() => addMany(mine.map((v) => ({ v, qty: 0 })))}>Add this supplier's items ({mine.length})</button>}
            <button onClick={() => setBrowse(true)}>Browse products</button>
          </div>
        </div>
        <div style={{ position: 'relative' }}>
          <input autoFocus style={{ width: '100%' }} aria-label="Add item" placeholder="Scan a barcode, or type a name or SKU and press Enter"
            value={q} onChange={(e) => { setQ(e.target.value); setHi(0); setFlash(''); }} onKeyDown={onKey} />
          {found.length > 0 && (
            <div className="dropdown" role="listbox">
              {found.map((v, i) => (
                <div key={v.id} role="option" aria-selected={i === hi} className={'spread option' + (i === hi ? ' hi' : '')}
                  onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); addMany([{ v }]); setQ(''); }}>
                  <span>{v.product_name} <span className="muted">{v.options}</span></span>
                  <span className="muted">in stock {packs(v.stock_quantity, v.units)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="muted" aria-live="polite" style={{ minHeight: 20, marginTop: 4 }}>{flash || 'Use ↑ ↓ to choose, Enter to add. Scanning an item again adds one more.'}</div>

        {lines.length === 0 ? (
          <div className="empty">
            <b>No items yet</b>
            <span className="muted">Scan or search above, browse the product list, or pick a supplier and add their usual items.</span>
          </div>
        ) : (
          <table className="lines">
            <thead><tr><th>Item</th><th>Unit</th><th className="r">Quantity</th><th className="r">Price per unit</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>{lines.map((l, i) => (
              <tr key={l.variant_unit_id} className={l.quantity === 0 ? 'zero' : ''}>
                <td>{l.label}{l.quantity === 0 && <div className="muted">Quantity 0: left out when saved</div>}</td>
                <td><select value={l.variant_unit_id} onChange={(e) => {
                  const u = l.units.find((x) => x.id === Number(e.target.value))!;
                  set(i, { variant_unit_id: u.id, unit_price: Math.round(l.cost * u.pack * 100) / 100 });
                }}>{l.units.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}</select></td>
                <td className="r"><input className="num" inputMode="numeric" aria-label={`Quantity of ${l.label}`} value={l.quantity}
                  onChange={(e) => set(i, { quantity: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></td>
                <td className="r"><input className="num" inputMode="decimal" aria-label={`Price of ${l.label}`} value={l.unit_price} onChange={(e) => set(i, { unit_price: Number(e.target.value) || 0 })} /></td>
                <td className="r num-cell">{tk(l.quantity * l.unit_price)}</td>
                <td className="r"><button className="icon-btn" aria-label={`Remove ${l.label}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>×</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
        <div className="spread totals">
          <span className="muted">{kept.length} item{kept.length === 1 ? '' : 's'}{lines.length > kept.length && ` · ${lines.length - kept.length} at 0 left out`}{dearer > 0 && <span className="warn-text" data-tip="Their selling price is checked when the goods arrive"> · {dearer} item{dearer === 1 ? ' costs' : 's cost'} more than last time</span>}</span>
          <span className="total">{tk(total)}</span>
        </div>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          {why && <span className="muted">{why}</span>}
          <button disabled={!!why || busy} onClick={() => save(false)}>Save as draft</button>
          <button className="primary" disabled={!!why || busy} onClick={() => save(true)}>Save and mark as sent</button>
        </div>
      </div>
      {browse && <Browse all={all} close={() => setBrowse(false)} add={(vs) => { addMany(vs.map((v) => ({ v }))); setBrowse(false); }} />}
    </>
  );
}

// Pick many products at once: filter by category, tick, add.
function Browse({ all, close, add }: { all: Variant[]; close: () => void; add: (vs: Variant[]) => void }) {
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const active = all.filter((v) => v.is_active);
  const cats = [...new Set(active.map((v) => v.category_name))].sort();
  const t = q.trim().toLowerCase();
  const shown = active.filter((v) => (!cat || v.category_name === cat) && (!t || `${v.product_name} ${v.options} ${v.sku}`.toLowerCase().includes(t)));
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = shown.length > 0 && shown.every((v) => picked.has(v.id));

  return (
    <div className="backdrop" onClick={close}>
      <div className="modal" role="dialog" aria-label="Browse products" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
        <div className="spread"><h2 style={{ margin: 0 }}>Browse products</h2><button onClick={close}>Close</button></div>
        <div className="row" style={{ margin: '12px 0' }}>
          <input className="grow" placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select>
        </div>
        <div style={{ maxHeight: '55vh', overflow: 'auto' }}>
          <table>
            <thead><tr>
              <th style={{ width: 32 }}><input type="checkbox" aria-label="Select all shown" checked={allOn}
                onChange={() => setPicked((p) => { const n = new Set(p); shown.forEach((v) => (allOn ? n.delete(v.id) : n.add(v.id))); return n; })} /></th>
              <th>Item</th><th>Category</th><th className="r">In stock</th></tr></thead>
            <tbody>{shown.map((v) => (
              <tr key={v.id} className="click" onClick={() => toggle(v.id)}>
                <td><input type="checkbox" aria-label={`${v.product_name} ${v.options}`} checked={picked.has(v.id)} onChange={() => toggle(v.id)} onClick={(e) => e.stopPropagation()} /></td>
                <td>{v.product_name} <span className="muted">{v.options}</span></td>
                <td className="muted">{v.category_name}</td>
                <td className="r"><span className={'badge ' + (v.stock_quantity === 0 ? 'out' : v.stock_quantity <= v.reorder_level ? 'low' : '')}>{packs(v.stock_quantity, v.units)}</span></td>
              </tr>
            ))}</tbody>
          </table>
          {shown.length === 0 && <p className="muted">No products match.</p>}
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <span className="muted">{picked.size} selected</span>
          <button className="primary" disabled={!picked.size} onClick={() => add(active.filter((v) => picked.has(v.id)))}>Add {picked.size || ''} item{picked.size === 1 ? '' : 's'}</button>
        </div>
      </div>
    </div>
  );
}

// ---------- one order ----------
function Detail({ id, go }: { id: number; go: (v: View) => void }) {
  const [po, setPo] = useState<PO | null>(null);
  const [err, setErr] = useState('');
  const [print, setPrint] = useState(false);
  const [grn, setGrn] = useState<Grn | null>(null);
  const load = () => api<PO>(`/purchase-orders/${id}`).then(setPo);
  useEffect(() => { load(); }, [id]);
  if (!po) return null;
  const act = async (path: string, body: object = {}) => { setErr(''); try { setPo(await api<PO>(`/purchase-orders/${id}/${path}`, body)); } catch (e) { setErr((e as Error).message); } };
  const total = po.lines.reduce((s, l) => s + l.quantity * l.unit_price, 0);
  const s = po.status;
  const canCancel = (s === 'draft' || s === 'sent') && !po.receipts.some((r) => !r.voided_at);

  return (
    <>
      <div className="spread"><h1>{po.po_no} <StatusBadge s={s} /></h1><button onClick={() => go({ kind: 'list' })}>All orders</button></div>
      <div className="card">
        <div className="spread" style={{ alignItems: 'flex-start' }}>
          <div>
            <div><b>{po.supplier}</b> <span className="muted">{po.supplier_phone}</span></div>
            <div className="muted">Ordered {day(po.created_at)}{po.prepared_by && ` by ${po.prepared_by}`} · deliver by {day(po.expected_date)}{!!po.advance && <> · <span className="badge blue">Advance paid {tk(po.advance)}</span></>}</div>
            {po.note && <div className="muted">Note: {po.note}</div>}
            {s === 'closed' && <div className="muted">Closed {day(po.closed_at)}{po.close_reason && `: ${po.close_reason}`}</div>}
          </div>
          <div className="row" style={{ margin: 0, justifyContent: 'flex-end' }}>
            <button onClick={() => setPrint(true)}>Print order</button>
            {s === 'draft' && <button onClick={() => go({ kind: 'edit', po })}>Edit</button>}
            {s === 'draft' && <button className="primary" onClick={() => act('send')}>Mark as sent</button>}
            {(s === 'sent' || s === 'partial') && <button className="primary" onClick={() => go({ kind: 'receive', id })}>Receive goods</button>}
            {s === 'partial' && <button onClick={async () => { const r = await askText('Close this order and stop waiting for the rest? Reason:', 'Supplier cannot send the rest'); if (r !== null) act('close', { reason: r }); }}>Close (rest not coming)</button>}
            {canCancel && <button onClick={async () => await ask(`Cancel ${po.po_no}?`) && act('cancel')}>Cancel order</button>}
          </div>
        </div>
        {err && <div className="err">{err}</div>}
        <table style={{ marginTop: 12 }}>
          <thead><tr><th>Item</th><th className="r">Ordered</th><th className="r">Received</th><th className="r">Rejected</th><th className="r">Still due</th><th className="r">Price</th><th className="r">Amount</th></tr></thead>
          <tbody>{po.lines.map((l) => {
            const due = Math.max(0, l.quantity - l.received_qty);
            return (
              <tr key={l.id}>
                <td>{l.product_name} <span className="muted">{l.options}</span><div className="mono muted">{l.sku}</div></td>
                <td className="r">{l.quantity} {l.unit}</td>
                <td className="r">{l.received_qty}{l.received_qty > l.quantity && <div><span className="badge low">+{l.received_qty - l.quantity} extra</span></div>}</td>
                <td className="r">{l.rejected_qty || ''}</td>
                <td className="r">{['closed', 'cancelled'].includes(s) ? <span className="muted">{due ? `${due} not coming` : ''}</span> : due || <span className="ok">✓</span>}</td>
                <td className="r">{tk(l.unit_price)}</td>
                <td className="r">{tk(l.quantity * l.unit_price)}</td>
              </tr>
            );
          })}</tbody>
          <tfoot><tr><td colSpan={6} className="r"><b>Order total</b></td><td className="r"><b>{tk(total)}</b></td></tr></tfoot>
        </table>
      </div>

      <div className="card">
        <h2>Deliveries against this order</h2>
        {po.receipts.length === 0 && <p className="muted">Nothing received yet.</p>}
        {po.receipts.map((r) => (
          <div key={r.id} className="spread" style={{ borderBottom: '1px solid var(--line)', padding: '6px 0' }}>
            <span className={r.voided_at ? 'void' : ''}><span className="mono">{r.grn_no}</span> · {day(r.created_at)}{r.bill_no && ` · delivery note ${r.bill_no}`}{r.prepared_by && ` · ${r.prepared_by}`}</span>
            <span className="row" style={{ margin: 0 }}>
              {r.voided_at ? <span className="badge out">Cancelled</span> : <>
                <button onClick={async () => setGrn(await api<Grn>(`/receipts/${r.id}`))}>Print</button>
                <button onClick={async () => { if (!await ask(`Cancel ${r.grn_no}? Its goods are taken back out of stock.`)) return;
                  try { await api(`/receipts/${r.id}/void`, {}); load(); } catch (e) { setErr((e as Error).message); } }}>Cancel</button>
              </>}
            </span>
          </div>
        ))}
      </div>
      {print && <PODoc po={po} onClose={() => setPrint(false)} />}
      {grn && <GRNDoc grn={grn} onClose={() => setGrn(null)} />}
    </>
  );
}

// ---------- receive goods against an order ----------
const REJECT = ['Crushed / broken', 'Expired / near expiry', 'Wrong item', 'Leaking', 'Other'];
type Row = { arrived: string; damaged: string; reason: string; price: string; batches: BatchRow[] };

function Receive({ id, go }: { id: number; go: (v: View) => void }) {
  const [store, , storePick] = useStore('Into');
  const [po, setPo] = useState<PO | null>(null);
  const [rows, setRows] = useState<Record<number, Row>>({});
  const [challan, setChallan] = useState('');
  const [err, setErr] = useState('');
  const [ask, setAsk] = useState<{ msg: string; over: { po_line_id: number; ordered: number; total: number; extra: number }[] } | null>(null);
  const [done, setDone] = useState<Grn | null>(null);
  const [check, setCheck] = useState<{ items: PriceItem[]; min: number; over: boolean; waits?: boolean } | null>(null);
  const [split, setSplit] = useState<SplitState>({});

  useEffect(() => {
    api<PO>(`/purchase-orders/${id}`).then((p) => {
      setPo(p);
      setRows(Object.fromEntries(p.lines.map((l) => [l.id, { arrived: String(Math.max(0, l.quantity - l.received_qty)), damaged: '', reason: REJECT[0], price: String(l.unit_price), batches: [newBatch()] }])));
    });
  }, [id]);
  if (!po) return null;

  const n = (s: string) => Number(s) || 0;
  const set = (lid: number, p: Partial<Row>) => setRows((r) => ({ ...r, [lid]: { ...r[lid], ...p } }));
  const accepted = (lid: number) => Math.max(0, n(rows[lid]?.arrived) - n(rows[lid]?.damaged));
  const value = po.lines.reduce((s, l) => s + accepted(l.id) * n(rows[l.id]?.price), 0);
  const bad = po.lines.some((l) => n(rows[l.id]?.damaged) > n(rows[l.id]?.arrived));
  const batchErr = po.lines.some((l) => l.track_batch && rows[l.id] && batchProblem(rows[l.id].batches, accepted(l.id)));
  const items = splitItems(po.lines.map((l) => ({ variant_id: l.variant_id, name: `${l.product_name} ${l.options}`.trim(), base: accepted(l.id) * l.pack, pack: l.pack, unit: l.unit, base_unit: l.base_unit })));
  const tooMuch = splitTooMuch(items, split);

  // The server asks in turn: over-delivery first, then the price check. Each yes is resent with the earlier ones.
  const submit = async (confirm_over = false, prices?: { variant_unit_id: number; selling_price: number }[]) => {
    setErr('');
    const lines = po.lines.map((l) => ({ po_line_id: l.id, accepted: accepted(l.id), rejected: n(rows[l.id].damaged),
      reject_reason: rows[l.id].reason, unit_cost: n(rows[l.id].price),
      batches: l.track_batch && accepted(l.id) > 0 ? batchPayload(rows[l.id].batches, accepted(l.id)) : undefined }));
    const r = await fetch(`/api/purchase-orders/${id}/receive`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-name': encodeURIComponent(localStorage.getItem('pos-user') ?? '') },
      body: JSON.stringify({ challan_no: challan, warehouse_id: store || undefined, confirm_over, confirm_price: !!prices, prices: prices ?? [], lines, split: splitPayload(split) }) });
    const body = await r.json();
    setAsk(null); setCheck(null);
    if (r.status === 409 && body.price_check) return setCheck({ items: body.price_check, min: body.min_margin, over: confirm_over, waits: body.waits });
    if (r.status === 409 && body.confirm) return setAsk({ msg: body.error, over: body.over });
    if (!r.ok) return setErr(body.error ?? 'Could not save');
    setDone(await api<Grn>(`/receipts/${body.receipt.id}`));
  };

  return (
    <>
      <div className="spread"><h1>Receive goods: {po.po_no}</h1><button onClick={() => go({ kind: 'view', id })}>Back</button></div>
      <div className="card">
        <div className="row">
          <b>{po.supplier}</b>
          <input placeholder="Supplier's delivery note no." value={challan} onChange={(e) => setChallan(e.target.value)} />
          {storePick}
          <span className="muted grow">Count what came off the truck. Damaged items are not taken into stock; send them back with the truck.</span>
        </div>
        <table>
          <thead><tr><th>Item</th><th className="r">Ordered</th><th className="r">Still due</th><th>Arrived</th><th>Damaged / rejected</th><th className="r">Into stock</th><th>Price per unit</th></tr></thead>
          <tbody>{po.lines.map((l) => {
            const r = rows[l.id]; if (!r) return null;
            const due = Math.max(0, l.quantity - l.received_qty);
            const acc = accepted(l.id);
            const over = l.received_qty + acc - l.quantity;
            const priceChanged = n(r.price) !== l.unit_price;
            return (
              <tr key={l.id}>
                <td>{l.product_name} <span className="muted">{l.options}</span><div className="muted">{l.unit}{l.pack > 1 && ` of ${l.pack}`}</div></td>
                <td className="r">{l.quantity}</td>
                <td className="r">{due}</td>
                <td><input className="num" inputMode="numeric" value={r.arrived} onChange={(e) => set(l.id, { arrived: e.target.value.replace(/\D/g, '') })} /></td>
                <td><input className="num" inputMode="numeric" value={r.damaged} placeholder="0" onChange={(e) => set(l.id, { damaged: e.target.value.replace(/\D/g, '') })} />
                  {n(r.damaged) > 0 && <select value={r.reason} onChange={(e) => set(l.id, { reason: e.target.value })}>{REJECT.map((x) => <option key={x}>{x}</option>)}</select>}</td>
                <td className="r"><b>{acc}</b>
                  {over > 0 && <div><span className="badge low">{over} extra</span></div>}
                  {acc < due && acc + n(r.damaged) < due && <div className="muted">{due - acc} still due</div>}</td>
                <td className={priceChanged ? 'changed' : ''}><input className="num" inputMode="decimal" value={r.price} onChange={(e) => set(l.id, { price: e.target.value })} />
                  {priceChanged && <div className="muted">ordered at {tk(l.unit_price)}</div>}
                  {l.track_batch && acc > 0 && <BatchRows rows={r.batches} total={acc} onChange={(b) => set(l.id, { batches: b })} />}</td>
              </tr>
            );
          })}</tbody>
        </table>
        <div className="spread total" style={{ marginTop: 10 }}>Value going into stock <span>{tk(value)}</span></div>
        <SplitTable from={store} items={items} value={split} onChange={setSplit} />
        {bad && <div className="err">Damaged can't be more than what arrived.</div>}
        {err && <div className="err">{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
          {batchErr && <span className="muted">Enter the expiry dates first</span>}
          {tooMuch && <span className="bad-text">More is shared out than arrived</span>}
          <button className="primary" disabled={bad || batchErr || tooMuch} onClick={() => submit()}>Save goods receipt</button>
        </div>
      </div>

      {ask && (
        <div className="backdrop">
          <div className="modal" style={{ maxWidth: 480 }}>
            <h2>More than ordered</h2>
            <p>{ask.msg}</p>
            {ask.over.map((o) => { const l = po.lines.find((x) => x.id === o.po_line_id)!; return (
              <div key={o.po_line_id} className="spread"><span>{l.product_name} {l.options}</span><span>ordered {o.ordered}, receiving {o.total}: <b>{o.extra} extra</b></span></div>); })}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button onClick={() => setAsk(null)}>No, change the numbers</button>
              <button className="primary" onClick={() => submit(true)}>Yes, accept the extra</button>
            </div>
          </div>
        </div>
      )}
      {check && <PriceCheck items={check.items} min={check.min} waits={check.waits} onCancel={() => setCheck(null)} onSave={(prices) => submit(check.over, prices)} />}
      {done && <GRNDoc grn={done} onClose={() => go({ kind: 'view', id })} />}
    </>
  );
}

export type { POStatus };
