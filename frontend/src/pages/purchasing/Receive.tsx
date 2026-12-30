import { ask } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, ApiError, packs, tk, type Grn, type Supplier, type Variant } from '../../app/api';
import { BatchRows, batchPayload, batchProblem, newBatch, PriceCheck, type BatchRow, type PriceItem } from '../inventory/Batches';
import { GRNDoc } from '../../components/Docs';
import { useStore } from '../../components/StorePicker';
import { SplitTable, splitItems, splitPayload, splitTooMuch, type SplitState } from './Split';
import { PrintLabels, useLabels, type PrintItem } from '../inventory/Labels';

type Line = { v: Variant; unitId: number; qty: number; cost: string; batches: BatchRow[] };

export const QuickPurchase = () => <Receive part="quick" />;
export const GoodsReceived = () => <Receive part="list" />;

function Receive({ part }: { part: 'quick' | 'list' }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Variant[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [supplier, setSupplier] = useState(0);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [lowOnly, setLowOnly] = useState(false);
  const [grns, setGrns] = useState<Grn[]>([]);
  const [printGrn, setPrintGrn] = useState<Grn | null>(null);
  const loadGrns = () => api<Grn[]>('/receipts').then(setGrns);
  useEffect(() => { loadGrns(); }, []);
  const cancelGrn = async (g: Grn) => {
    if (!await ask(`Cancel ${g.grn_no}? Its stock is taken back out.`)) return;
    try { await api(`/receipts/${g.id}/void`, {}); loadGrns(); search(); } catch (e) { setMsg({ err: (e as Error).message }); }
  };
  useEffect(() => { api<Supplier[]>('/suppliers').then(setSuppliers); }, []);
  const [bill, setBill] = useState('');
  const [store, , storePick] = useStore('Into');
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [check, setCheck] = useState<{ items: PriceItem[]; min: number; waits?: boolean } | null>(null);
  // Labels for a delivery: one sticker per piece that arrived.
  const L = useLabels();
  const [labels, setLabels] = useState<PrintItem[] | null>(null);
  const [lastId, setLastId] = useState<number | null>(null);
  const deliveryLabels = async (rid: number) => {
    try {
      const items = await api<PrintItem[]>(`/labels/receipt/${rid}`);
      if (!items.length) return setMsg({ err: 'Nothing in this delivery needs a sticker (items sold by weight are weighed instead)' });
      setLabels(items);
    } catch (e) { setMsg({ err: (e as Error).message }); }
  };

  const search = () => api<Variant[]>(`/variants?q=${encodeURIComponent(q)}`).then(setFound).catch(() => {});
  useEffect(() => { const t = setTimeout(search, 200); return () => clearTimeout(t); }, [q]);

  const add = (v: Variant) => {
    const big = [...v.units].sort((a, b) => b.quantity - a.quantity)[0];
    setLines((l) => [...l, { v, unitId: big.id, qty: 1, cost: String(+(v.cost_price * big.quantity).toFixed(2)), batches: [newBatch()] }]);
  };
  const set = (i: number, p: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const unit = (l: Line) => l.v.units.find((u) => u.id === l.unitId)!;
  const total = lines.reduce((s, l) => s + l.qty * Number(l.cost || 0), 0);

  const batchErr = lines.some((l) => l.v.track_batch && batchProblem(l.batches, l.qty));
  const [split, setSplit] = useState<SplitState>({});
  const items = splitItems(lines.map((l) => { const u = unit(l); return { variant_id: l.v.id, name: `${l.v.product_name} ${l.v.options}`.trim(), base: l.qty * u.quantity,
    pack: u.quantity, unit: u.unit, base_unit: l.v.units.find((x) => x.quantity === 1)?.unit ?? 'pcs' }; }));
  const tooMuch = splitTooMuch(items, split);
  const save = async (prices?: { variant_unit_id: number; selling_price: number }[]) => {
    setMsg({}); setCheck(null);
    try {
      const r = await api<{ id: number; grn_no: string }>('/quick-purchases', { supplier_id: supplier || undefined, bill_no: bill, warehouse_id: store || undefined,
        confirm_price: !!prices, prices: prices ?? [], split: splitPayload(split),
        lines: lines.map((l) => ({ variant_unit_id: l.unitId, quantity: l.qty, unit_cost: l.cost === '' ? undefined : Number(l.cost),
          batches: l.v.track_batch ? batchPayload(l.batches, l.qty) : undefined })) });
      setMsg({ ok: `Saved as ${r.grn_no}: ${lines.length} line(s), ${tk(total)}` }); setLastId(r.id); loadGrns();
      setLines([]); setBill(''); setSupplier(0); setSplit({}); search();
    } catch (e) {
      if (e instanceof ApiError && e.data.price_check) return setCheck({ items: e.data.price_check, min: e.data.min_margin, waits: e.data.waits });
      setMsg({ err: (e as Error).message });
    }
  };

  return (
    <>
    {part === 'quick' && <div className="cols">
      <div className="card">
        <h1>Quick purchase</h1>
        <p className="muted" style={{ marginTop: -8 }}>For goods bought and brought in at once (local market, a walk-in supplier). For a normal supplier delivery, use <button className="link" onClick={() => { location.hash = 'purchase-orders'; }}>Purchase orders → Receive goods</button>.</p>
        <div className="row">
          <input autoFocus className="grow" placeholder="Find product or SKU" value={q} onChange={(e) => setQ(e.target.value)} />
          <label><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Only items that need reorder</label>
        </div>
        <table>
          <thead><tr><th>Product</th><th>SKU</th><th className="r">In stock</th><th /></tr></thead>
          <tbody>{found.filter((v) => !lowOnly || v.stock_quantity <= v.reorder_level).map((v) => (
            <tr key={v.id}>
              <td>{v.product_name}<div className="muted">{v.options}</div></td>
              <td className="mono">{v.sku}</td>
              <td className="r"><span className={'badge ' + (v.stock_quantity === 0 ? 'out' : v.stock_quantity <= v.reorder_level ? 'low' : '')}>{v.stock_quantity}</span>
                <div className="muted">{packs(v.stock_quantity, v.units)}</div></td>
              <td><button onClick={() => add(v)}>Add</button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>

      <div className="card">
        <h2>Bought items</h2>
        <div className="row"><select className="grow" value={supplier} onChange={(e) => setSupplier(Number(e.target.value))}>
          <option value={0}>Supplier…</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <input placeholder="Bill no." value={bill} onChange={(e) => setBill(e.target.value)} style={{ width: 100 }} /></div>
        {storePick}
        {lines.map((l, i) => {
          const u = unit(l);
          return (
            <div key={i} style={{ borderBottom: '1px solid var(--line)', padding: '6px 0' }}>
              <div>{l.v.product_name} <span className="muted">{l.v.options}</span></div>
              <div className="row">
                <input className="num" type="number" min={1} value={l.qty} onChange={(e) => set(i, { qty: Math.max(1, Number(e.target.value)) })} />
                <select value={l.unitId} onChange={(e) => {
                  const nu = l.v.units.find((x) => x.id === Number(e.target.value))!;
                  set(i, { unitId: nu.id, cost: String(+(l.v.cost_price * nu.quantity).toFixed(2)) });
                }}>
                  {l.v.units.map((x) => <option key={x.id} value={x.id}>{x.unit}{x.quantity > 1 ? ` of ${x.quantity}` : ''}</option>)}
                </select>
                cost each <input className="num" type="number" value={l.cost} onChange={(e) => set(i, { cost: e.target.value })} />
                <button onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Remove" className="icon-btn">×</button>
              </div>
              <div className="muted">
                Adds {l.qty * u.quantity} {l.v.units.find((x) => x.quantity === 1)?.unit ?? 'pcs'}
                {u.quantity > 1 && l.cost !== '' && ` · ${tk(Number(l.cost) / u.quantity)} each`}
              </div>
              {l.v.track_batch && <BatchRows rows={l.batches} total={l.qty} onChange={(b) => set(i, { batches: b })} />}
            </div>
          );
        })}
        <div className="row total" style={{ marginTop: 12 }}>Total <span style={{ marginLeft: 'auto' }}>{tk(total)}</span></div>
        <button className="primary" style={{ width: '100%' }} disabled={!lines.length || batchErr || tooMuch} onClick={() => save()}>Save delivery</button>
        {tooMuch && <div className="bad-text">More is shared out than arrived</div>}
        {batchErr && <div className="muted">Enter the expiry dates first</div>}
        {check && <PriceCheck items={check.items} min={check.min} waits={check.waits} onCancel={() => setCheck(null)} onSave={(p) => save(p)} />}
        {msg.err && <div className="err">{msg.err}</div>}
        {msg.ok && <div className="ok">{msg.ok}{L && lastId && <> <button onClick={() => deliveryLabels(lastId)}>Print labels for what arrived</button></>}</div>}
      </div>
    </div>}
    {part === 'quick' && <SplitTable from={store} items={items} value={split} onChange={setSplit} />}
    {part === 'list' && <><h1>Goods received</h1>
    <p className="muted">Every delivery that went into stock, from purchase orders and quick purchases. Cancelling one takes its stock back out.</p>
    <div className="card flush">
      <table>
        <thead><tr><th>Number</th><th>Order</th><th>Date</th><th>Supplier</th><th>Items</th><th className="r">Total</th><th>By</th><th /></tr></thead>
        <tbody>{grns.map((g) => (
          <tr key={g.id} className={g.voided_at ? 'void' : ''}>
            <td className="mono">{g.grn_no}</td>
            <td className="mono">{g.po_no}{g.is_quick && <div className="muted">quick</div>}</td>
            <td>{new Date(g.created_at).toLocaleDateString('en-GB')}</td>
            <td>{g.supplier ?? '—'}{g.bill_no && <div className="muted">delivery note {g.bill_no}</div>}</td>
            <td>{g.lines.slice(0, 3).map((l, i) => <div key={i}>{l.quantity} {l.unit} {l.name}</div>)}{g.lines.length > 3 && <div className="muted">+{g.lines.length - 3} more</div>}</td>
            <td className="r">{tk(g.total)}</td>
            <td>{g.prepared_by}</td>
            <td>{g.voided_at ? <span className="badge out">Cancelled</span> : <><span className="row tight"><button onClick={() => setPrintGrn(g)}>Print</button>{L && <button onClick={() => deliveryLabels(g.id)}>Labels</button>}<button className="danger" onClick={() => cancelGrn(g)}>Cancel</button></span></>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div></>}
    {labels && <PrintLabels items={labels} reason="received" onClose={() => setLabels(null)} />}
    {part === 'list' && msg.err && <div className="err">{msg.err}</div>}
    {printGrn && <GRNDoc grn={printGrn} onClose={() => setPrintGrn(null)} />}
    </>
  );
}
