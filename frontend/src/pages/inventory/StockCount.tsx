import { useEffect, useMemo, useState } from 'react';
import { api, apiAll, tk, type Variant } from '../../app/api';
import { withApproval } from '../../components/Dialog';
import { HistoryModal } from './History';
import { showDate, toIso } from './Batches';

// Batch-tracked items are counted batch by batch, so the right expiry date goes up or down. Counts are per store.
type CountRow = { key: string; v: Variant; batch?: NonNullable<Variant['batches']>[number]; sys: number; extra?: number };
const rowsOf = (v: Variant, store: number): CountRow[] => {
  const bs = v.batches?.filter((b) => b.warehouse_id === store) ?? [];
  return v.track_batch && bs.length ? bs.map((b) => ({ key: `${v.id}:${b.id}`, v, batch: b, sys: b.quantity }))
    : [{ key: `${v.id}:`, v, sys: v.stores?.find((x) => x.warehouse_id === store)?.quantity ?? 0 }];
};
type Store = { id: number; name: string; is_active: boolean };

const REASONS = ['Count correction', 'Damaged', 'Expired', 'Lost / stolen', 'Found', 'Own use / sample'];
type Adj = { id: number; adj_no: string; reason: string; note: string; prepared_by: string; created_at: string;
  lines: { name: string; sku: string; before: number; change: number; value: number }[] };

// Shelf count: type what is really on the shelf; the system posts the difference with a reason.
export function StockCount({ sub = '' }: { sub?: string }) {
  const [all, setAll] = useState<Variant[]>([]);
  const [q, setQ] = useState(sub);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState(REASONS[0]);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [list, setList] = useState<Adj[]>([]);
  const [hist, setHist] = useState<Variant | null>(null);
  const [stores, setStores] = useState<Store[]>([]);
  const [store, setStore] = useState(0);
  useEffect(() => { api<{ warehouses: Store[]; tills: { warehouse_id: number }[] }>('/structure').then((x) => {
    const open = x.warehouses.filter((w) => w.is_active); setStores(open); setStore(x.tills[0]?.warehouse_id ?? open[0]?.id ?? 0);
  }); }, []);
  // Batches found on the shelf that the system does not know: variant id → rows of { expiry, batch no, count }.
  const [found, setFound] = useState<Record<number, { expiry: string; batch_no: string }[]>>({});
  const withNew = (v: Variant): CountRow[] => [...rowsOf(v, store), ...(found[v.id] ?? []).map((_, n) => ({ key: `${v.id}:new${n}`, v, sys: 0, extra: n }))];
  const load = () => { apiAll<Variant>('/variants?q=').then(setAll); api<Adj[]>('/adjustments').then(setList); };
  useEffect(load, []);

  const t = q.trim().toLowerCase();
  const shown = useMemo(() => all.filter((v) => !t || `${v.product_name} ${v.options} ${v.sku}`.toLowerCase().includes(t)).slice(0, 60), [all, t]);
  const diffs = all.flatMap(withNew).filter((r) => counts[r.key] !== undefined && counts[r.key] !== '' && Number(counts[r.key]) !== r.sys);
  const value = diffs.reduce((s, r) => s + (Number(counts[r.key]) - r.sys) * r.v.cost_price, 0);

  const save = async () => {
    setMsg({});
    try {
      const a = await withApproval((approval) => api<{ adj_no: string }>('/adjustments', { reason, note, warehouse_id: store, approval,
        lines: diffs.map((r) => ({ variant_id: r.v.id, batch_id: r.batch?.id, counted: Number(counts[r.key]),
        ...(r.extra !== undefined ? { batch_no: found[r.v.id][r.extra].batch_no.trim() || undefined, expiry: toIso(found[r.v.id][r.extra].expiry) || null } : {}) })) }));
      if (!a) return;
      setMsg({ ok: `Saved as ${a.adj_no}` }); setCounts({}); setFound({}); setNote(''); load();
    } catch (e) { setMsg({ err: (e as Error).message }); }
  };

  return (
    <>
      <div className="spread page-head"><h1>Stock count</h1><button className="link" onClick={() => { location.hash = 'products'; }}>Back to products</button></div>
      <div className="cols">
        <div className="card">
          <p className="muted" style={{ marginTop: 0 }}>Count what is really on the shelf and type it in. Only items whose count differs are changed. Every change is kept in the stock history.</p>
          {stores.length > 1 && <label className="row tight">Counting in
            <select value={store} onChange={(e) => { setStore(Number(e.target.value)); setCounts({}); setFound({}); }}>
              {stores.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>}
          <input className="grow" style={{ width: '100%', marginBottom: 8 }} placeholder="Find product or SKU" value={q} onChange={(e) => setQ(e.target.value)} />
          <table>
            <thead><tr><th>Product</th><th className="r">System says</th><th>Counted</th><th className="r">Difference</th><th /></tr></thead>
            <tbody>{shown.flatMap(withNew).map(({ key, v, batch, sys, extra }, i, arr) => {
              const last = i === arr.length - 1 || arr[i + 1].v.id !== v.id;
              const nb = extra !== undefined ? found[v.id][extra] : null;
              const setNb = (p: Partial<{ expiry: string; batch_no: string }>) => setFound((f) => ({ ...f, [v.id]: f[v.id].map((x, j) => (j === extra ? { ...x, ...p } : x)) }));
              const c = counts[key];
              const d = c === undefined || c === '' ? 0 : Number(c) - sys;
              const first = i === 0 || arr[i - 1].v.id !== v.id;
              return (
                <tr key={key}>
                  <td>{first ? <>{v.product_name} <div className="muted">{v.options} <span className="mono">{v.sku}</span></div></> : null}
                    {batch && <div className="muted">Batch <span className="mono">{batch.batch_no}</span> · {showDate(batch.expiry_date)}{batch.expired && <> <span className="badge expired">Expired</span></>}</div>}
                    {nb && <div className="row tight">New batch
                      <input aria-label="Expiry date" placeholder="Expiry 03/2027" value={nb.expiry} onChange={(e) => setNb({ expiry: e.target.value })} style={{ width: 120 }} />
                      <input aria-label="Batch no." placeholder="Batch no." value={nb.batch_no} onChange={(e) => setNb({ batch_no: e.target.value })} style={{ width: 90 }} /></div>}
                    {v.track_batch && last && <button className="link" onClick={() => setFound((f) => ({ ...f, [v.id]: [...(f[v.id] ?? []), { expiry: '', batch_no: '' }] }))}>+ Batch not listed</button>}</td>
                  <td className="r">{sys} {v.units[0]?.unit}</td>
                  <td><input className="num" inputMode="numeric" aria-label={`Counted ${v.product_name}${batch ? ` batch ${batch.batch_no}` : ''}`} value={c ?? ''} placeholder={String(sys)}
                    onChange={(e) => setCounts((x) => ({ ...x, [key]: e.target.value.replace(/\D/g, '') }))} /></td>
                  <td className="r" style={{ color: d > 0 ? 'var(--accent)' : d < 0 ? 'var(--bad)' : undefined, fontWeight: d ? 600 : undefined }}>{d > 0 ? '+' : ''}{d || ''}</td>
                  <td>{first && <button className="link" onClick={() => setHist(v)}>History</button>}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>

        <div className="card">
          <h2>Adjustment</h2>
          {diffs.length === 0 ? <p className="muted">Type a count that differs from the system.</p> : (
            <>
              {diffs.map((r) => {
                const d = Number(counts[r.key]) - r.sys;
                return <div key={r.key} className="spread"><span>{r.v.product_name} {r.v.options}{r.batch && <span className="muted"> · {r.batch.batch_no}</span>}</span><b style={{ color: d > 0 ? 'var(--accent)' : 'var(--bad)' }}>{d > 0 ? '+' : ''}{d}</b></div>;
              })}
              <div className="spread" style={{ marginTop: 8 }}>Value at cost <b>{tk(Math.round(value))}</b></div>
              <div className="row" style={{ marginTop: 10 }}>Reason
                <select className="grow" value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select></div>
              <input style={{ width: '100%', marginBottom: 8 }} placeholder="Note (optional), e.g. 2 bottles broken in the fridge" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="primary big" onClick={save}>Save adjustment</button>
            </>
          )}
          {msg.err && <div className="err">{msg.err}</div>}
          {msg.ok && <div className="ok">{msg.ok}</div>}
        </div>
      </div>

      <div className="card">
        <h2>Past adjustments</h2>
        <table>
          <thead><tr><th>Number</th><th>Date</th><th>Reason</th><th>Items</th><th className="r">Value</th><th>By</th></tr></thead>
          <tbody>{list.map((a) => (
            <tr key={a.id}>
              <td className="mono">{a.adj_no}</td>
              <td>{new Date(a.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</td>
              <td>{a.reason}{a.note && <div className="muted">{a.note}</div>}</td>
              <td>{a.lines.map((l, i) => <div key={i}>{l.name} <span className="muted">{l.before} → {l.before + l.change}</span></div>)}</td>
              <td className="r">{tk(a.lines.reduce((s, l) => s + l.value, 0))}</td>
              <td>{a.prepared_by}</td>
            </tr>
          ))}</tbody>
        </table>
        {list.length === 0 && <p className="muted">No adjustments yet.</p>}
      </div>
      {hist && <HistoryModal v={hist} onClose={() => setHist(null)} />}
    </>
  );
}
