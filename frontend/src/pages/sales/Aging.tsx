import { useEffect, useState } from 'react';
import { api, day, tk, today } from '../../app/api';

type Kind = 'customer' | 'supplier';
type Bill = { doc_no: string; date: string; due_date: string; amount: number; remaining: number };
type Party = { id: number; name: string; phone: string; bills: Bill[]; advance: number; buckets: Record<string, number>; total: number };
type Report = { asOf: string; parties: Party[]; totals: Record<string, number>; overdue: number };
const columns = [['notDue', 'Not due yet'], ['days1to30', '1–30 days'], ['days31to60', '31–60 days'], ['days61to90', '61–90 days'], ['days90plus', '90+ days']] as const;
const money = (paisa: number) => paisa ? tk(paisa / 100) : '—';

export function Aging({ kind }: { kind: Kind }) {
  const [asOf, setAsOf] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [selected, setSelected] = useState<Party | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setReport(null);
    setError('');
    api<Report>(`/accounting/aging/${kind}?asOf=${asOf}`).then((data) => { if (active) setReport(data); })
      .catch(() => { if (active) setError('This report could not load. Check your connection and try again.'); });
    return () => { active = false; };
  }, [kind, asOf, retry]);
  const name = kind === 'customer' ? 'Who owes you' : 'What you owe';
  const route = kind === 'customer' ? 'customers' : 'suppliers';
  return <>
    <div className="spread page-head"><h1>{name}</h1><button disabled={!report} onClick={() => print()}>Print</button></div>
    <div className="row no-print"><label className="stack">As of<input type="date" value={asOf} max={today()} onChange={(e) => setAsOf(e.target.value)} /></label></div>
    {error && <div className="err">{error} <button onClick={() => setRetry(retry + 1)}>Try again</button></div>}
    {!report && !error && <p className="muted">Loading…</p>}
    {report && <>
      <div className="card aging-overdue"><span>Overdue</span>{report.overdue > 0 ? <strong className="bad-text">{money(report.overdue)}</strong> : <strong className="good-text">Nothing overdue</strong>}<span className="muted">as of {day(asOf)}</span></div>
      <div className="card aging-table-wrap"><table className="ledger pl aging-table"><thead><tr><th>{kind === 'customer' ? 'Customer' : 'Supplier'}</th>
        {columns.map(([key, label]) => <th className="r" key={key}>{label}</th>)}<th className="r">Total unpaid</th><th className="r">Advance</th></tr></thead>
        <tbody>{report.parties.map((party) => <tr key={party.id}><td><button className="link balance-amount" onClick={() => setSelected(party)}>{party.name}</button><div className="muted">{party.phone}</div></td>
          {columns.map(([key]) => <td className="r" key={key}>{money(party.buckets[key])}</td>)}<td className="r">{money(party.total)}</td><td className="r">{money(party.advance)}</td></tr>)}</tbody>
        <tfoot><tr className="sub"><td>Totals</td>{columns.map(([key]) => <td className="r" key={key}>{money(report.totals[key])}</td>)}
          <td className="r">{money(report.totals.total)}</td><td className="r">{money(report.totals.advance)}</td></tr></tfoot></table>
        {!report.parties.length && <div className="empty">No unpaid bills or advances on this date</div>}
      </div>
    </>}
    {selected && <div className="backdrop" onClick={() => setSelected(null)}><div className="modal aging-detail" role="dialog" aria-modal="true" aria-label={`${selected.name} unpaid bills`} onClick={(e) => e.stopPropagation()}>
      <div className="spread"><h2>{selected.name}</h2><button onClick={() => setSelected(null)}>Close</button></div>
      <p className="muted">Unpaid on {day(asOf)} · <a href={`#${route}/${selected.id}`}>Open full statement</a></p>
      <table className="ledger pl"><thead><tr><th>Document</th><th>Due</th><th className="r">Bill</th><th className="r">Still unpaid</th></tr></thead><tbody>
        {selected.bills.filter((bill) => bill.remaining).map((bill) => <tr key={bill.doc_no}><td>{bill.doc_no}</td><td>{day(bill.due_date)}</td><td className="r">{money(bill.amount)}</td><td className="r">{money(bill.remaining)}</td></tr>)}
      </tbody></table>
      {selected.advance > 0 && <p>Advance held · {money(selected.advance)}</p>}
      <div className="row end no-print"><button onClick={() => print()}>Print</button><a className="button" target="_blank" rel="noreferrer" href={`https://wa.me/${selected.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hello ${selected.name}, as of ${day(asOf)} the unpaid balance is ${money(selected.total)}. Please check your statement with us.`)}`}>WhatsApp draft</a></div>
    </div></div>}
  </>;
}
