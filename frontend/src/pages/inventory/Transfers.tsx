// Stock → Transfers: move stock between stores. Requested → sent (on the way) → received. Urgent ones are on top.
import { useEffect, useState } from 'react';
import { api, ApiError, type Variant } from '../../app/api';
import { ask, withApproval } from '../../components/Dialog';

type Line = { variant_id: number; name: string; sku: string; options: string; unit: string | null; quantity: number; sent_qty: number;
  received_qty: number; damaged_qty: number; available: number };
type Transfer = { id: number; trf_no: string; from_id: number; to_id: number; from_name: string; to_name: string; status: 'requested' | 'sent' | 'received' | 'cancelled';
  priority: 'normal' | 'urgent'; needed_by: string | null; note: string; requested_by: string; sent_by: string; received_by: string;
  requested_at: string; sent_at: string | null; received_at: string | null; late: boolean; receipt_id: number | null; lines: Line[] };
type Store = { id: number; name: string; branch_id: number | null; is_active: boolean };

const when = (d: string | null) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const STATUS = { requested: 'Requested', sent: 'On the way', received: 'Received', cancelled: 'Cancelled' };

export function Transfers() {
  const [list, setList] = useState<Transfer[] | null>(null);
  const [stores, setStores] = useState<Store[]>([]);
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [receiving, setReceiving] = useState<Transfer | null>(null);
  const [err, setErr] = useState('');
  const [fromGrn, setFromGrn] = useState(false);
  const load = () => api<Transfer[]>(`/stock-transfers${all ? '?status=all' : ''}`).then(setList);
  useEffect(() => { load(); }, [all]);
  useEffect(() => { api<{ warehouses: Store[] }>('/structure').then((s) => setStores(s.warehouses.filter((w) => w.is_active))); }, []);
  const act = async (fn: () => Promise<unknown>) => { setErr(''); try { await fn(); load(); } catch (e) { setErr((e as ApiError).message); } };
  const send = (t: Transfer) => act(() => withApproval((approval) => api(`/stock-transfers/${t.id}/send`, { approval })));
  const cancel = async (t: Transfer) => {
    if (await ask(t.status === 'sent' ? `Cancel ${t.trf_no}? The goods on the way go back to ${t.from_name}.` : `Cancel the request ${t.trf_no}?`))
      act(() => api(`/stock-transfers/${t.id}/cancel`, {}));
  };

  return (
    <>
      <div className="spread page-head">
        <div><h1>Transfers</h1><p className="muted">Move stock from one store to another. While it is on the way it still counts as yours, but neither store can sell it.</p></div>
        <button className="primary" disabled={stores.length < 2} onClick={() => setAdding(true)}>New transfer</button>
      </div>
      {stores.length < 2 && <div className="card muted">You have one store. Add a godown or another branch in Setup → Branches & counters to move stock between them.</div>}
      {err && <div className="err" role="alert">{err}</div>}
      <div className="row"><label className="row tight"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show finished ones too</label>
        <label className="row tight" data-tip="Shares of a delivery sent on to a branch"><input type="checkbox" checked={fromGrn} onChange={(e) => setFromGrn(e.target.checked)} /> Only from deliveries</label></div>
      {list && !list.length && <div className="card muted">{all ? 'No transfers yet.' : 'Nothing waiting. Finished transfers show with "Show finished ones too".'}</div>}
      {list?.filter((t) => !fromGrn || t.receipt_id).map((t) => (
        <div key={t.id} className={'card' + (t.status === 'cancelled' ? ' void' : '')}>
          <div className="spread">
            <div>
              <h2 style={{ margin: 0 }}>{t.from_name} → {t.to_name} <span className="muted mono">{t.trf_no}</span></h2>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                <span className={'badge' + (t.status === 'sent' ? ' blue' : t.status === 'received' ? ' green' : '')}>{STATUS[t.status]}</span>{' '}
                {t.priority === 'urgent' && <span className="badge out">Urgent</span>}{' '}
                {t.late && <span className="badge out">Late</span>}{' '}
                Asked {when(t.requested_at)}{t.requested_by && ` by ${t.requested_by}`}
                {t.needed_by && ` · needed by ${when(t.needed_by)}`}
                {t.sent_at && ` · sent ${when(t.sent_at)}`}{t.received_at && ` · received ${when(t.received_at)}`}
              </p>
              {t.note && <p style={{ margin: '4px 0 0' }}>{t.note}</p>}
            </div>
            <div className="row tight" style={{ margin: 0 }}>
              {t.status === 'requested' && <button className="primary" onClick={() => send(t)}>Send</button>}
              {t.status === 'sent' && <button className="primary" onClick={() => setReceiving(t)}>Receive</button>}
              {(t.status === 'requested' || t.status === 'sent') && <button onClick={() => cancel(t)}>Cancel</button>}
            </div>
          </div>
          <table style={{ marginTop: 8 }}>
            <thead><tr><th>Item</th><th className="r">Asked</th>{t.status === 'requested' ? <th className="r">In {t.from_name}</th> : <th className="r">Sent</th>}
              {t.status === 'received' && <><th className="r">Good</th><th className="r">Broken</th></>}</tr></thead>
            <tbody>{t.lines.map((l) => (
              <tr key={l.variant_id}>
                <td>{l.name}{l.options && <span className="muted"> {l.options}</span>}</td>
                <td className="r num-cell">{l.quantity} {l.unit}</td>
                {t.status === 'requested'
                  ? <td className={'r num-cell' + (l.available < l.quantity ? ' warn-text' : '')}>{l.available}</td>
                  : <td className="r num-cell">{l.sent_qty}</td>}
                {t.status === 'received' && <><td className="r num-cell">{l.received_qty}</td><td className="r num-cell">{l.damaged_qty || ''}</td></>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      {adding && <NewTransfer stores={stores} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}
      {receiving && <Receive t={receiving} onClose={() => setReceiving(null)} onSaved={() => { setReceiving(null); load(); }} />}
    </>
  );
}

/** start: opened from a product's Stores popup ("Move stock"): the item and the sending store are filled in. */
export function NewTransfer({ stores, onClose, onSaved, start }: { stores: Store[]; onClose: () => void; onSaved: () => void; start?: { v: Variant; from: number; to?: number } }) {
  const [f, setF] = useState({ from_id: start?.from ?? stores[1]?.id ?? 0, to_id: start?.to ?? stores.find((x) => x.id !== start?.from)?.id ?? stores[0]?.id ?? 0, priority: 'normal', needed_by: '', note: '' });
  const [lines, setLines] = useState<{ v: Variant; quantity: number }[]>(start ? [{ v: start.v, quantity: 1 }] : []);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Variant[]>([]);
  const [err, setErr] = useState('');
  useEffect(() => {
    const t = setTimeout(() => (q.trim() ? api<Variant[]>(`/variants?q=${encodeURIComponent(q.trim())}`).then((l) => setFound(l.slice(0, 8))) : setFound([])), 200);
    return () => clearTimeout(t);
  }, [q]);
  const inStore = (v: Variant, id: number) => v.stores?.find((s) => s.warehouse_id === id)?.quantity ?? 0;
  const save = async () => {
    setErr('');
    try {
      await api('/stock-transfers', { ...f, needed_by: f.needed_by ? new Date(f.needed_by).toISOString() : null, lines: lines.map((l) => ({ variant_id: l.v.id, quantity: l.quantity })) });
      onSaved();
    } catch (e) { setErr((e as ApiError).message); }
  };
  const pick = (k: 'from_id' | 'to_id', label: string) => (
    <label className="stack">{label}<select value={f[k]} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })}>
      {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
  );
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="New transfer" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>New transfer</h2>
        <div className="pair">{pick('from_id', 'From')}{pick('to_id', 'To')}</div>
        <div className="pair">
          <label className="stack">How soon<select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
            <option value="normal">Normal</option><option value="urgent">Urgent</option></select></label>
          <label className="stack">Needed by (optional)<input type="datetime-local" value={f.needed_by} onChange={(e) => setF({ ...f, needed_by: e.target.value })} /></label>
        </div>
        <label className="stack">Note<input value={f.note} maxLength={200} placeholder="For example: customer waiting, wedding order" onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <label className="stack">Add items<input value={q} placeholder="Name, SKU or barcode" onChange={(e) => setQ(e.target.value)} /></label>
        {found.map((v) => (
          <div key={v.id} className="list-row spread">
            <span>{v.product_name} <span className="muted">{v.options}</span> <span className="muted">· {inStore(v, f.from_id)} in the sending store</span></span>
            <button className="link" onClick={() => { if (!lines.some((l) => l.v.id === v.id)) setLines([...lines, { v, quantity: 1 }]); setQ(''); }}>Add</button>
          </div>
        ))}
        {lines.length > 0 && (
          <table style={{ marginTop: 8 }}>
            <thead><tr><th>Item</th><th className="r">Available</th><th className="r">Quantity</th><th /></tr></thead>
            <tbody>{lines.map((l, i) => (
              <tr key={l.v.id}>
                <td>{l.v.product_name} <span className="muted">{l.v.options}</span></td>
                <td className="r num-cell">{inStore(l.v, f.from_id)}</td>
                <td className="r"><input type="number" min={1} value={l.quantity} style={{ width: 80 }} aria-label={`Quantity of ${l.v.product_name}`}
                  onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} /></td>
                <td className="r"><button className="icon-btn" aria-label={`Remove ${l.v.product_name}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
        <p className="muted">Quantities are in single pieces (bottles, packs), not cartons.</p>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row ask-actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!lines.length} onClick={save}>Request transfer</button></div>
      </div>
    </div>
  );
}

function Receive({ t, onClose, onSaved }: { t: Transfer; onClose: () => void; onSaved: () => void }) {
  const lines = t.lines.filter((l) => l.sent_qty > 0);
  const [got, setGot] = useState<Record<number, { received: number; damaged: number }>>(Object.fromEntries(lines.map((l) => [l.variant_id, { received: l.sent_qty, damaged: 0 }])));
  const [err, setErr] = useState('');
  const save = async () => {
    setErr('');
    try { await api(`/stock-transfers/${t.id}/receive`, { lines: lines.map((l) => ({ variant_id: l.variant_id, ...got[l.variant_id] })) }); onSaved(); }
    catch (e) { setErr((e as ApiError).message); }
  };
  // Typing "broken" lowers "good", so the two always make what was sent.
  const broken = (l: Line, n: number) => { const d = Math.min(Math.max(0, n || 0), l.sent_qty); setGot({ ...got, [l.variant_id]: { received: l.sent_qty - d, damaged: d } }); };
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label={`Receive ${t.trf_no}`} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Receive {t.trf_no} at {t.to_name}</h2>
        <p className="muted">Count what arrived. Broken items are written off as damaged; the good ones go into {t.to_name}.</p>
        <table>
          <thead><tr><th>Item</th><th className="r">Sent</th><th className="r">Broken</th><th className="r">Good</th></tr></thead>
          <tbody>{lines.map((l) => (
            <tr key={l.variant_id}>
              <td>{l.name} <span className="muted">{l.options}</span></td>
              <td className="r num-cell">{l.sent_qty}</td>
              <td className="r"><input type="number" min={0} max={l.sent_qty} value={got[l.variant_id].damaged} style={{ width: 70 }} aria-label={`Broken ${l.name}`}
                onChange={(e) => broken(l, Number(e.target.value))} /></td>
              <td className="r num-cell"><b>{got[l.variant_id].received}</b></td>
            </tr>
          ))}</tbody>
        </table>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row ask-actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={save}>Receive</button></div>
      </div>
    </div>
  );
}
