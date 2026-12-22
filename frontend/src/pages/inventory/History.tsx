import { useEffect, useState } from 'react';
import { showDate } from './Batches';
import { api, apiPage, tk, type Variant } from '../../app/api';

type Move = { id: number; change: number; balance_after: number; reason: string; doc_no: string; unit_cost: number; avg_cost_after: number; prepared_by: string; created_at: string;
  batch_no?: string | null; expiry_date?: string | null };

const LABEL: Record<string, string> = {
  receipt: 'Goods received', receipt_void: 'Delivery cancelled', sale: 'Sold', sale_void: 'Sale cancelled',
  return: 'Customer return', supplier_return: 'Returned to supplier', supplier_return_void: 'Return to supplier cancelled', adjustment: 'Stock count / adjustment',
};

type AnyMove = Move & { sku: string; product_name: string };

// Inventory → Stock history: every movement of every item, newest first, 100 at a time.
export function StockHistory() {
  const [rows, setRows] = useState<AnyMove[] | null>(null);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const path = `/movements?q=${encodeURIComponent(q.trim())}`;
  useEffect(() => {
    const t = setTimeout(() => apiPage<AnyMove>(path).then((p) => { setRows(p.rows); setTotal(p.total); }), 250);
    return () => clearTimeout(t);
  }, [path]);
  const more = () => apiPage<AnyMove>(path, rows?.length ?? 0).then((p) => { setRows((r) => [...(r ?? []), ...p.rows]); setTotal(p.total); });
  const shown = rows ?? [];
  return (
    <>
      <h1>Stock history</h1>
      <p className="muted">Every stock change, newest first. Open a product to see its full history.</p>
      <input style={{ width: 320, marginBottom: 12 }} placeholder="Filter by product, SKU or document" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="card flush">
        {!rows ? <p className="muted pad">Loading…</p> : shown.length === 0 ? <p className="muted pad">No stock movements match.</p> : (
          <table>
            <thead><tr><th>Date</th><th>Item</th><th>What happened</th><th>Document</th><th className="r">In / out</th><th className="r">Stock after</th><th>By</th></tr></thead>
            <tbody>{shown.map((m) => (
              <tr key={m.id}>
                <td>{new Date(m.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</td>
                <td>{m.product_name}<div className="mono muted">{m.sku}</div></td>
                <td>{LABEL[m.reason] ?? m.reason}{m.batch_no && <div className="muted">Batch <span className="mono">{m.batch_no}</span> · {showDate(m.expiry_date ?? null)}</div>}</td>
                <td className="mono">{m.doc_no}</td>
                <td className={'r num-cell ' + (m.change > 0 ? 'up' : 'down')}>{m.change > 0 ? '+' : ''}{m.change}</td>
                <td className="r num-cell">{m.balance_after}</td>
                <td>{m.prepared_by}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {rows && rows.length > 0 && (
        <div className="row" style={{ marginTop: 12 }}>
          <span className="muted">Showing {rows.length.toLocaleString()} of {total.toLocaleString()}</span>
          {rows.length < total && <button onClick={more}>Show 100 more</button>}
        </div>
      )}
    </>
  );
}

// Every change to one variant's stock, newest first. The "Stock after" column always ends at today's stock.
export function HistoryModal({ v, onClose }: { v: Variant; onClose: () => void }) {
  const [rows, setRows] = useState<Move[] | null>(null);
  useEffect(() => { api<Move[]>(`/variants/${v.id}/movements`).then(setRows); }, [v.id]);
  const unit = v.units[0]?.unit ?? 'pcs';

  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 900 }} onClick={(e) => e.stopPropagation()}>
        <div className="spread">
          <h2>Stock history: {v.product_name} {v.options}</h2>
          <button onClick={onClose}>Close</button>
        </div>
        <div className="row muted"><span className="mono">{v.sku}</span> · now {v.stock_quantity} {unit} · average cost {tk(v.cost_price)} each</div>
        {!rows ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="muted">No stock movements yet.</p> : (
          <div style={{ maxHeight: '65vh', overflow: 'auto' }}>
            <table>
              <thead><tr><th>Date</th><th>What happened</th><th>Document</th><th className="r">In / out</th><th className="r">Stock after</th><th className="r">Cost each</th><th className="r">Avg cost after</th><th>By</th></tr></thead>
              <tbody>{rows.map((m) => (
                <tr key={m.id}>
                  <td>{new Date(m.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td>{LABEL[m.reason] ?? m.reason}{m.batch_no && <div className="muted">Batch <span className="mono">{m.batch_no}</span> · {showDate(m.expiry_date ?? null)}</div>}</td>
                  <td className="mono">{m.doc_no}</td>
                  <td className="r" style={{ color: m.change > 0 ? 'var(--accent)' : 'var(--bad)', fontWeight: 600 }}>{m.change > 0 ? '+' : ''}{m.change}</td>
                  <td className="r">{m.balance_after}</td>
                  <td className="r">{tk(+m.unit_cost.toFixed(2))}</td>
                  <td className="r">{tk(+m.avg_cost_after.toFixed(2))}</td>
                  <td>{m.prepared_by}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
