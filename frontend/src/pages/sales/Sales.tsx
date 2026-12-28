import { ask, withPin } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, apiAll, iso, payLabel, tk, type Sale, today } from '../../app/api';
import { ReceiptModal } from '../../components/Receipt';


export function Sales({ sub = '' }: { sub?: string }) {
  const [day, setDay] = useState(today());
  const [sales, setSales] = useState<Sale[]>([]);
  const [open, setOpen] = useState<Sale | null>(null);
  const [err, setErr] = useState('');
  const load = () => apiAll<Sale>(`/sales?date=${day}`).then(setSales);
  useEffect(() => { load(); }, [day]);
  // #sales/INV-2026-00123 (from Search) opens that bill on its day.
  useEffect(() => { if (sub) api<Sale>(`/sales/find/${encodeURIComponent(sub)}`).then((s) => { setDay(iso(new Date(s.created_at))); setOpen(s); }); }, [sub]);

  const cancel = async (id: number, no: string) => {
    if (!await ask(`Cancel ${no}? Its items go back into stock.`)) return;
    try { if (await withPin((approval) => api(`/sales/${id}/void`, { approval })) === null) return; load(); } catch (e) { setErr((e as Error).message); }
  };

  const live = sales.filter((s) => !s.voided_at);
  // Money in per method, split bills counted part by part.
  const byMethod = new Map<string, number>();
  for (const s of live) for (const p of s.payments ?? []) byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + Number(p.amount));
  const top = [...byMethod].sort((a, b) => b[1] - a[1]).slice(0, 3);

  return (
    <>
      <div className="spread"><h1>Bills</h1>
        <input type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} /></div>
      <div className="grid4">
        <div className="card stat"><div className="label">Total</div><div className="value">{tk(live.reduce((t, s) => t + s.total, 0))}</div>
          <div className="muted">{live.length} bills{sales.length > live.length && `, ${sales.length - live.length} cancelled`}</div></div>
        {top.map(([m, v]) => <div key={m} className="card stat"><div className="label">{m}</div><div className="value">{tk(v)}</div></div>)}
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
              <td title={s.payments && s.payments.length > 1 ? s.payments.map((p) => `${p.method} ${tk(Number(p.amount))}`).join(' + ') : undefined}>{payLabel(s.payment_method)}</td>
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
