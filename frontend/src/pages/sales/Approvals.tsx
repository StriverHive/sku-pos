// Sales → Approvals at the till: every manager approval, recorded removal and wrong PIN of a period.
import { useEffect, useState } from 'react';
import { api, tk, today } from '../../app/api';

type Row = { id: number; action: string; status: 'approved' | 'recorded' | 'denied'; value: number; doc_no: string | null; detail: string;
  reason: string; requested_by: string; created_at: string; till: string | null; branch: string | null };
type Cashier = { cashier: string; n: number; value: number };
type Total = { action: string; status: Row['status']; n: number; value: number };
const ACTION: Record<string, string> = {
  remove_item: 'Item removed', clear_bill: 'Bill cleared', void_sale: 'Sale cancelled', discount: 'Big discount',
  delete_hold: 'Held bill deleted', close_unpaid: 'Drawer closed with unpaid bills', void_payment: 'Customer payment cancelled', credit_over: 'Credit over the limit', expired: 'Expired goods sold', refund: 'Refund',
  age_check: 'Age check: confirmed', age_refused: 'Age check: refused', restricted_sale: 'Restricted item sold', restricted_refused: 'Restricted item refused',
};
const STATUS = { approved: 'PIN given', recorded: 'Recorded', denied: 'Wrong PIN' } as const;

export function ApprovalsReport() {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [only, setOnly] = useState('');
  const [data, setData] = useState<{ rows: Row[]; totals: Total[]; cashiers?: Cashier[] } | null>(null);
  useEffect(() => { api<{ rows: Row[]; totals: Total[]; cashiers?: Cashier[] }>(`/till-guard/report?from=${from}&to=${to}`).then(setData); }, [from, to]);
  const CANCELLED = ['clear_bill', 'delete_hold', 'close_unpaid'];
  const CHECKS = ['age_check', 'age_refused', 'restricted_sale', 'restricted_refused'];
  const rows = (data?.rows ?? []).filter((r) => !only || (only === 'cancelled' ? CANCELLED.includes(r.action) : only === 'checks' ? CHECKS.includes(r.action) : r.action === only));
  const byAction = Object.keys(ACTION).map((a) => ({ a, t: (data?.totals ?? []).filter((t) => t.action === a) })).filter((x) => x.t.length);
  return (
    <>
      <div className="spread page-head"><h1>Approvals at the till</h1>
        <div className="row tight">
          <label className="row tight">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="row tight">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <select value={only} onChange={(e) => setOnly(e.target.value)} aria-label="Action">
            <option value="">All actions</option><option value="cancelled">Cancelled bills</option><option value="checks">Restricted items</option>{Object.entries(ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </div></div>
      {byAction.length > 0 && (
        <div className="card">
          <table className="ledger pl"><tbody>{byAction.map(({ a, t }) => (
            <tr key={a}><td>{ACTION[a]}</td>
              <td className="r">{t.map((x) => <span key={x.status} className={x.status === 'denied' ? 'bad-text' : ''} style={{ marginLeft: 16 }}>
                {STATUS[x.status]}: {x.n}{Number(x.value) > 0 && ` · ${tk(Number(x.value))}`}</span>)}</td></tr>))}</tbody></table>
        </div>
      )}
      {(data?.cashiers ?? []).length > 0 && (
        <div className="card">
          <h2>Cancelled bills by cashier</h2>
          <table className="ledger pl"><tbody>{data!.cashiers!.map((c) => (
            <tr key={c.cashier}><td>{c.cashier || 'No name'}</td><td className="r">{c.n} bill{c.n > 1 ? 's' : ''}</td><td className="r"><b>{tk(Number(c.value))}</b></td></tr>))}</tbody></table>
        </div>
      )}
      <div className="card">
        {rows.length === 0 ? <div className="empty">Nothing in this period. Turn approvals on in Setup → Rules → Manager approval at the till</div> : (
          <table className="ledger pl">
            <thead><tr><th>When</th><th>Action</th><th>Bill</th><th>What</th><th className="r">Amount</th><th>Result</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td>{new Date(r.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                  <div className="muted">{[r.branch, r.till, r.requested_by].filter(Boolean).join(' · ')}</div></td>
                <td>{ACTION[r.action] ?? r.action}</td>
                <td className="mono">{r.doc_no ?? <span className="muted">Not saved</span>}</td>
                <td>{r.detail}{r.reason && <div className="muted">{r.reason}</div>}</td>
                <td className="r">{Number(r.value) > 0 ? tk(Number(r.value)) : ''}</td>
                <td className={r.status === 'denied' ? 'bad-text' : ''}>{STATUS[r.status]}</td>
              </tr>))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}
