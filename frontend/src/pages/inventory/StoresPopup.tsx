// Products → Stores: one item in every store (zeros too), what is on the way, batches per store, value at cost,
// and "Move stock", which opens New transfer with the item and the sending store filled in.
import { useEffect, useState } from 'react';
import { api, packs, qtyText, tk, type Variant } from '../../app/api';
import { NewTransfer } from './Transfers';

type Data = { min: number; cost: number; moving: { id: number; trf_no: string; from_name: string; to_name: string; quantity: number }[];
  stores: { id: number; name: string; branch: string | null; quantity: number; batches: { expiry_date: string | null; quantity: number }[] | null }[] };
const exp = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { month: '2-digit', year: 'numeric' }) : 'not known');

export function StoresPopup({ v, close }: { v: Variant; close: (changed: boolean) => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [move, setMove] = useState<number | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { api<Data>(`/variants/${v.id}/stores`).then(setD).catch(() => {}); }, [v.id]);
  const m = v.measure;
  const amount = (n: number) => m ? qtyText(n, m) : <>{n}{v.units.some((u) => u.quantity > 1) && n > 0 && <span className="muted"> ({packs(n, v.units)})</span>}</>;
  if (move !== null && d) return <NewTransfer stores={d.stores.map((s) => ({ id: s.id, name: s.name, branch_id: null, is_active: true }))} start={{ v, from: move }}
    onClose={() => setMove(null)} onSaved={() => { setMove(null); setMsg('Transfer requested. Send it from Stock → Transfers.'); }} />;
  const onWay = d?.moving.reduce((t, x) => t + Number(x.quantity), 0) ?? 0;
  const total = (d?.stores.reduce((t, s) => t + Number(s.quantity), 0) ?? 0) + onWay;
  return (
    <div className="backdrop" onClick={() => close(!!msg)}>
      <div className="modal wide" role="dialog" aria-label="Stock by location" onClick={(e) => e.stopPropagation()}>
        <div className="spread"><div><h2 style={{ margin: 0 }}>Stock by location</h2><div className="muted">{v.product_name} · {v.options}</div></div><span className="muted mono">{v.sku}</span></div>
        {msg && <div className="ok" role="status">{msg}</div>}
        {!d ? <p className="muted">Loading…</p> : <table style={{ marginTop: 12 }}>
          <thead><tr><th>Location</th><th>Type</th><th className="r">In stock</th><th>Status</th><th className="r">Value at cost</th><th /></tr></thead>
          <tbody>
            {[...d.stores].sort((a, b) => Number(!a.branch) - Number(!b.branch)).map((s) => {
              const q = Number(s.quantity);
              return <tr key={s.id}>
                <td><b>{s.name}</b>{s.batches && s.batches.length > 0 && v.track_batch &&
                  <div className="muted" style={{ fontSize: 12 }}>{s.batches.map((b) => `Expiry ${exp(b.expiry_date)}: ${b.quantity}`).join(' · ')}</div>}</td>
                <td>{s.branch ? <span data-tip={s.branch}>Shop</span> : <span className="muted">Warehouse</span>}</td>
                <td className="r">{amount(q)}</td>
                <td>{q <= 0 ? <span className="badge out">Out of stock</span> : q <= d.min ? <span className="badge low" data-tip={`At or below the minimum of ${d.min}`}>Low</span> : ''}</td>
                <td className="r">{tk(Math.round(q * d.cost * 100) / 100)}</td>
                <td className="r">{q > 0 && d.stores.length > 1 && <button onClick={() => setMove(s.id)} data-tip="New transfer from this store">Move stock</button>}</td>
              </tr>;
            })}
            {d.moving.map((x) => <tr key={x.id}><td><b>On the way</b><div className="muted" style={{ fontSize: 12 }}>{x.from_name} → {x.to_name}</div></td>
              <td className="mono muted">{x.trf_no}</td><td className="r">{amount(Number(x.quantity))}</td><td><span className="badge">Can't be sold yet</span></td>
              <td className="r">{tk(Math.round(Number(x.quantity) * d.cost * 100) / 100)}</td><td /></tr>)}
            <tr><td><b>Total</b></td><td /><td className="r"><b>{amount(total)}</b></td><td /><td className="r"><b>{tk(Math.round(total * d.cost * 100) / 100)}</b></td><td /></tr>
          </tbody>
        </table>}
        <div className="row end" style={{ marginTop: 12 }}><button onClick={() => close(!!msg)}>Close</button></div>
      </div>
    </div>
  );
}
