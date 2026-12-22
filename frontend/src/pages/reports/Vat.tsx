// B7: VAT summary. VAT collected on sales, VAT paid on supplier bills, what was paid to the government, month by month.
import { useEffect, useState } from 'react';
import { api, day, tk, type Account, cur } from '../../app/api';

type Row = { month: string; output: number; input: number; net: number; paid: number; due: number };
type Summary = { from: string; to: string; rows: Row[]; owed_now: number; account_id: number; vat_percent: number };
type Payment = { id: number; pay_no: string; period: string; amount: string; account: string; challan: string; note: string; prepared_by: string; created_at: string; voided_at: string | null };
const ym = (offset = 0) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + offset); return d.toLocaleDateString('en-CA').slice(0, 7); };
const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const signed = (n: number) => (n < 0 ? '−' : '') + tk(Math.abs(n));

export function Vat() {
  const [from, setFrom] = useState(ym(-5));
  const [to, setTo] = useState(ym());
  const [s, setS] = useState<Summary | null>(null);
  const [pays, setPays] = useState<Payment[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [period, setPeriod] = useState(ym(-1));
  const [amount, setAmount] = useState('');
  const [acc, setAcc] = useState(0);
  const [challan, setChallan] = useState('');
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = () => {
    api<Summary>(`/vat?from=${from}&to=${to}`).then(setS).catch((e) => setMsg({ err: e.message }));
    api<Payment[]>('/vat-payments').then(setPays);
  };
  useEffect(load, [from, to]);
  useEffect(() => { api<Account[]>('/accounts?kind=money').then((a) => { setAccounts(a); setAcc(a.find((x) => x.money_type === 'bank')?.id ?? a[0]?.id ?? 0); }); }, []);
  if (!s) return msg.err ? <div className="err">{msg.err}</div> : null;

  const sum = (k: keyof Omit<Row, 'month'>) => s.rows.reduce((t, r) => t + r[k], 0);
  const n = Number(amount) || 0;
  const why = n <= 0 ? 'Enter the amount paid' : !acc ? 'Choose where the money came from' : '';
  const pay = async () => {
    setMsg({});
    try {
      const p = await api<Payment>('/vat-payments', { period, amount: n, account_id: acc, challan });
      setMsg({ ok: `Saved ${p.pay_no}: ${tk(n)} VAT for ${monthName(period)}` }); setAmount(''); setChallan(''); load();
    } catch (e) { setMsg({ err: (e as Error).message }); }
  };

  return (
    <>
      <div className="spread page-head"><h1>VAT</h1>
        <div className="row tight no-print">
          <label className="row tight">From<input type="month" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <label className="row tight">to<input type="month" value={to} min={from} max={ym()} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
          <button onClick={() => print()}>Print</button>
        </div></div>
      <div className="cols report-cols">
        <div className="card flush">
          <table className="ledger">
            <thead><tr><th>Month</th><th className="r">VAT on sales</th><th className="r">VAT on purchases</th><th className="r">To pay</th><th className="r">Paid</th><th className="r">Still due</th></tr></thead>
            <tbody>{s.rows.map((r) => (
              <tr key={r.month}><td>{monthName(r.month)}</td><td className="r">{r.output ? signed(r.output) : '—'}</td><td className="r">{r.input ? signed(r.input) : '—'}</td>
                <td className="r">{r.net ? signed(r.net) : '—'}</td><td className="r">{r.paid ? tk(r.paid) : '—'}</td>
                <td className={'r ' + (r.due > 0 ? 'bad-text' : '')}>{r.due ? signed(r.due) : '—'}</td></tr>))}</tbody>
            <tfoot><tr className="grand"><td>Total</td><td className="r">{signed(sum('output'))}</td><td className="r">{signed(sum('input'))}</td>
              <td className="r">{signed(sum('net'))}</td><td className="r">{tk(sum('paid'))}</td><td className="r">{signed(sum('due'))}</td></tr></tfoot>
          </table>
          <p className="muted pad">VAT on purchases is taken off what you owe (input VAT). A negative "to pay" means you paid more VAT on purchases than you collected; it is carried forward.
            Sales VAT is {s.vat_percent}% (Setup → Shop details).</p>
        </div>

        <div className="no-print">
          <div className="card">
            <div className="muted">VAT to pay, all months</div>
            <div className="total">{signed(s.owed_now)}</div>
            <button className="link" onClick={() => { location.hash = `accounts/${s.account_id}`; }}>See every VAT entry</button>
          </div>
          <div className="card">
            <h2>Record a VAT payment</h2>
            <div className="pair">
              <label className="stack">For the month<input type="month" value={period} max={ym()} onChange={(e) => e.target.value && setPeriod(e.target.value)} /></label>
              <label className="stack">Amount ({cur()})<input className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
              <label className="stack">Paid from<select value={acc} onChange={(e) => setAcc(Number(e.target.value))}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
              <label className="stack">Payment reference<input value={challan} maxLength={50} placeholder="tax payment or e-payment no." onChange={(e) => setChallan(e.target.value)} /></label>
            </div>
            {(() => { const due = s.rows.find((r) => r.month === period)?.due; return due && due > 0 ? <button className="link" onClick={() => setAmount(String(due))}>Still due for {monthName(period)}: {tk(due)}</button> : null; })()}
            {msg.ok && <div className="ok">{msg.ok}</div>}{msg.err && <div className="err" role="alert">{msg.err}</div>}
            <button className="primary" style={{ marginTop: 8 }} disabled={!!why} onClick={pay}>Save payment</button>
            {why && <div className="muted">{why}</div>}
          </div>
          <div className="card">
            <h2>Payments</h2>
            {pays.map((p) => (
              <div key={p.id} className={'spread list-row' + (p.voided_at ? ' void' : '')}>
                <span><span className="mono">{p.pay_no}</span> · {monthName(p.period)}
                  <div className="muted">{day(p.created_at)} · {p.account}{p.challan && ` · ${p.challan}`}{p.voided_at && ' · cancelled'}</div></span>
                <span className="row tight"><b>{tk(Number(p.amount))}</b>
                  {!p.voided_at && <button className="link" onClick={async () => {
                    if (!confirm(`Cancel ${p.pay_no}? The money goes back to ${p.account}.`)) return;
                    try { await api(`/vat-payments/${p.id}/void`, {}); load(); } catch (e) { setMsg({ err: (e as Error).message }); }
                  }}>Cancel</button>}</span>
              </div>))}
            {pays.length === 0 && <div className="muted">No VAT paid yet.</div>}
          </div>
        </div>
      </div>
    </>
  );
}
