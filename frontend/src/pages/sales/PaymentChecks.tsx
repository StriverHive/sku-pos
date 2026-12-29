// Sales → Payments to check: bKash / Nagad payments waiting to be ticked against the wallet's own merchant app.
// Turned on in Setup → Features → Customer payments ("Mobile payments to check").
import { useEffect, useState } from 'react';
import { api, tk } from '../../app/api';
import { ask, askText } from '../../components/Dialog';

type Row = { kind: 'sale' | 'receipt'; id: number; doc_no: string; method: string; amount: string; reference: string; created_at: string;
  prepared_by: string; customer: string | null; till: string | null; checked_by: string | null; checked_at: string | null };
const when = (s: string) => new Date(s).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export function PaymentChecks() {
  const [status, setStatus] = useState<'pending' | 'ok' | 'missing'>('pending');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = () => api<Row[]>(`/payment-checks?status=${status}`).then(setRows).catch((e) => setErr(e.message));
  useEffect(() => { setRows(null); load(); }, [status]);

  const mark = async (r: Row, ok: boolean) => {
    setErr(''); setMsg('');
    let note = '';
    if (!ok) {
      const what = r.kind === 'receipt' ? 'The payment is cancelled and the customer owes it again.'
        : r.customer ? `${tk(Number(r.amount))} moves to ${r.customer}'s Credit.` : `${tk(Number(r.amount))} is counted as the counter's shortage.`;
      const n = await askText(`${r.reference || r.doc_no} not in the ${r.method} app? ${what} Note (optional)`, '', { ok: 'Not received' });
      if (n === null) return;
      note = n;
    } else if (!(await ask(`${r.method} ${r.reference} for ${tk(Number(r.amount))} is in the app?`, { ok: 'Yes, received' }))) return;
    try {
      const out = await api<{ result: string }>('/payment-checks', { kind: r.kind, id: r.id, ok, note });
      setMsg(ok ? `${r.doc_no}: checked` : `${r.doc_no}: ${out.result}`);
      load();
    } catch (e) { setErr((e as Error).message); }
  };

  const total = (rows ?? []).reduce((t, r) => t + Number(r.amount), 0);
  return (
    <>
      <div className="spread page-head">
        <div><h1>Payments to check</h1><div className="muted">Tick each bKash or Nagad payment once you see it in the wallet's merchant app</div></div>
        <div className="row tight" role="tablist" aria-label="Status">
          {([['pending', 'Waiting'], ['ok', 'Checked'], ['missing', 'Not received']] as const).map(([k, l]) =>
            <button key={k} role="tab" aria-selected={status === k} className={status === k ? 'chip on' : 'chip'} onClick={() => setStatus(k)}>{l}</button>)}
        </div>
      </div>
      {msg && <div className="ok" role="status">{msg}</div>}
      {err && <div className="err" role="alert">{err}</div>}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {rows && rows.length > 0 && <table>
          <thead><tr><th>When</th><th>Bill / payment</th><th>Method</th><th>Reference</th><th>Customer</th><th>Counter</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.kind + r.id}>
              <td>{when(r.created_at)}</td>
              <td className="mono">{r.doc_no}<div className="muted">{r.kind === 'sale' ? 'Bill' : 'Customer payment'}</div></td>
              <td>{r.method}</td>
              <td className="mono">{r.reference || '—'}</td>
              <td>{r.customer ?? 'Walk-in'}</td>
              <td>{r.till ?? 'Back office'}<div className="muted">{r.prepared_by}</div></td>
              <td className="r">{tk(Number(r.amount))}</td>
              <td className="r">{status === 'pending'
                ? <div className="row tight end">
                    <button onClick={() => mark(r, true)} data-tip="Seen in the merchant app">Received</button>
                    <button className="link danger" onClick={() => mark(r, false)} data-tip="Not in the merchant app">Not received</button>
                  </div>
                : <span className="muted">{r.checked_by} · {r.checked_at && when(r.checked_at)}</span>}</td>
            </tr>))}</tbody>
          <tfoot><tr><td colSpan={6}>{rows.length} payment{rows.length > 1 ? 's' : ''}</td><td className="r"><b>{tk(total)}</b></td><td /></tr></tfoot>
        </table>}
        {rows && rows.length === 0 && <div className="empty" style={{ padding: 24 }}>
          {status === 'pending' ? 'Nothing waiting. New bKash and Nagad payments show here when "Mobile payments to check" is on (Setup → Features).' : 'Nothing here yet'}
        </div>}
      </div>
    </>
  );
}
