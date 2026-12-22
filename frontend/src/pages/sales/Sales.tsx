import { useEffect, useState } from 'react';
import { api, payLabel, tk, type Sale } from '../../app/api';
import { ReceiptModal } from '../../components/Receipt';

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function Sales() {
  const [day, setDay] = useState(isoDay(new Date()));
  const [sales, setSales] = useState<Sale[]>([]);
  const [open, setOpen] = useState<Sale | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Sale[]>(`/sales?date=${day}`).then(setSales);
  useEffect(() => { load(); }, [day]);

  const cancel = async (id: number, no: string) => {
    if (!confirm(`Cancel ${no}? Its items go back into stock.`)) return;
    try { await api(`/sales/${id}/void`, {}); load(); } catch (e) { setErr((e as Error).message); }
  };

  const live = sales.filter((s) => !s.voided_at);
  const by = (m: string) => live.filter((s) => s.payment_method === m).reduce((t, s) => t + s.total, 0);

  return (
    <>
      <div className="spread"><h1>Sales history</h1>
        <input type="date" value={day} max={isoDay(new Date())} onChange={(e) => setDay(e.target.value)} /></div>
      <div className="grid4">
        <div className="card stat"><div className="label">Total</div><div className="value">{tk(live.reduce((t, s) => t + s.total, 0))}</div>
          <div className="muted">{live.length} bills{sales.length > live.length && `, ${sales.length - live.length} cancelled`}</div></div>
        {['Cash', 'Mobile', 'Card'].map((m) => <div key={m} className="card stat"><div className="label">{payLabel(m)}</div><div className="value">{tk(by(m))}</div></div>)}
      </div>
      {err && <div className="err">{err}</div>}
      <div className="card">
        <table>
          <thead><tr><th>Invoice</th><th>Time</th><th>Items</th><th>Paid by</th><th className="r">Total</th><th /></tr></thead>
          <tbody>{sales.map((s) => (
            <tr key={s.id} className={'click ' + (s.voided_at ? 'void' : '')} onClick={() => setOpen(s)}>
              <td className="mono">{s.invoice_no}{s.prepared_by && <div className="muted">{s.prepared_by}</div>}</td>
              <td>{new Date(s.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</td>
              <td>{s.lines.map((l, i) => <div key={i}>{l.quantity} {l.unit} · {l.name} <span className="muted">{l.options}</span></div>)}</td>
              <td>{payLabel(s.payment_method)}</td>
              <td className="r">{tk(s.total)}{s.discount > 0 && <div className="muted">disc. {tk(s.discount)}</div>}
                {s.credit > 0 && <div className="muted">{tk(s.credit)} by returned items</div>}</td>
              <td onClick={(e) => e.stopPropagation()}>
                {s.voided_at ? <span className="badge out">Cancelled</span>
                  : s.returned_amount > 0 ? <span className="badge low">Returned {tk(s.returned_amount)}</span>
                  : s.exchange_of ? <span className="badge">Exchange for {s.exchange_of}</span>
                  : <button onClick={() => cancel(s.id, s.invoice_no)}>Cancel</button>}
              </td>
            </tr>
          ))}</tbody>
        </table>
        {sales.length === 0 && <p className="muted">No sales on this day.</p>}
      </div>
      {open && <ReceiptModal sale={open} onClose={() => setOpen(null)} />}
    </>
  );
}
