import { useEffect, useRef, useState } from 'react';
import { api, day, tk, today } from '../../app/api';

const sections = [
  { key: 'has', title: 'What the shop has', total: 'Total the shop has', rows: [
    ['money', 'Cash & bank'], ['stock', 'Stock at cost'], ['customers', 'Customers owe you'],
    ['supplierAdvances', 'Advances paid to suppliers'], ['staff', 'Staff advances'],
    ['otherAssets', 'Other'], ['otherAssetReductions', 'Other reductions'],
  ] },
  { key: 'owes', title: 'What the shop owes', total: 'Total the shop owes', rows: [
    ['suppliers', 'Suppliers'], ['customerAdvances', 'Customer advances'], ['expenses', 'Expenses still to pay'],
    ['vat', 'VAT to pay'], ['loans', 'Loans to repay'], ['unbilled', 'Goods received, bill still to come'],
    ['otherLiabilities', 'Other'], ['otherLiabilityReductions', 'Other reductions'],
  ] },
  { key: 'owner', title: 'Owner’s share', total: 'Total owner’s share', rows: [
    ['capital', 'Money put in'], ['drawings', 'Money taken out'], ['retained', 'Profit from past years'], ['profit', 'Profit this year'],
    ['otherEquity', 'Other'], ['otherEquityReductions', 'Other reductions'],
  ] },
] as const;

type Snapshot = { amounts: Record<string, number>; totals: Record<string, number>; difference: number };
type Report = { asOf: string; previous: string; current: Snapshot; comparison: Snapshot };
type Detail = { row: string; label: string; date: string };
type MoneyAccount = { id: number; name: string; paisa: number };
type Entry = { id: number; entry_date: string; doc_no: string; memo: string; account: string; party: string | null; cancelled: boolean; paisa: number };
type Details = { accounts: MoneyAccount[] } | { entries: Entry[]; more: boolean };

const amount = (paisa: number) => paisa < 0 ? '−' + tk(-paisa / 100) : tk(paisa / 100);

export function BalanceSheet() {
  const [date, setDate] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState<Detail | null>(null);
  useEffect(() => {
    let active = true;
    setReport(null);
    setError('');
    if (date) api<Report>('/accounting/balance-sheet?asOf=' + date)
      .then((result) => { if (active) setReport(result); })
      .catch(() => { if (active) setError('The balance sheet could not load. Check your connection and try again.'); });
    return () => { active = false; };
  }, [date, retry]);

  const current = report?.asOf === date ? report : null;
  const value = (paisa: number, row: string, label: string, asOf: string) => paisa === 0 ? '—' : (
    <button className="link balance-amount" aria-label={label + ', ' + amount(paisa) + ', as of ' + day(asOf)}
      onClick={() => setDetail({ row, label, date: asOf })}>{amount(paisa)}</button>
  );
  const status = (difference: number) => difference === 0
    ? <span className="good-text">Balanced</span>
    : <span className="bad-text">Out of balance by {tk(Math.abs(difference) / 100)}</span>;

  return (
    <>
      <div className="spread page-head"><h1>Balance sheet</h1>
        <button className="primary no-print" disabled={!current} onClick={() => print()}>Print</button>
      </div>
      <div className="row no-print balance-date">
        <label className="stack">As of<input type="date" value={date} max={today()} onChange={(event) => setDate(event.target.value)} /></label>
        {!current && <span className="muted">Print is available when the report loads</span>}
      </div>
      {error && <div className="err" role="alert">{error} <button onClick={() => setRetry(retry + 1)}>Try again</button></div>}
      {!current && !error && <p className="muted" role="status">{date ? 'Loading balance sheet…' : 'Choose a date to see the balance sheet'}</p>}
      {current && <div className="card balance-report">
        <table className="ledger pl balance-table">
          <thead><tr><th scope="col">Account</th><th scope="col" className="r">As of {day(current.asOf)}</th>
            <th scope="col" className="r">As of {day(current.previous)}<div className="muted">Previous month end</div></th></tr></thead>
          {sections.map((section) => <tbody key={section.key}>
            <tr><th colSpan={3} scope="rowgroup">{section.title}</th></tr>
            {section.rows.map(([key, label]) => {
              const now = current.current.amounts[key] ?? 0, previous = current.comparison.amounts[key] ?? 0;
              return (now || previous) ? <tr key={key}>
                <td className="indent">{label}</td><td className="r">{value(now, key, label, current.asOf)}</td>
                <td className="r">{value(previous, key, label, current.previous)}</td>
              </tr> : null;
            })}
            <tr className="sub"><td>{section.total}</td><td className="r">{amount(current.current.totals[section.key])}</td>
              <td className="r">{amount(current.comparison.totals[section.key])}</td></tr>
          </tbody>)}
          <tfoot><tr className="grand"><th scope="row">Balance check</th>
            <td className="r">{status(current.current.difference)}</td><td className="r">{status(current.comparison.difference)}</td>
          </tr></tfoot>
        </table>
      </div>}
      {detail && <BalanceDetails detail={detail} close={() => setDetail(null)} />}
    </>
  );
}

function BalanceDetails({ detail, close }: { detail: Detail; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [account, setAccount] = useState<MoneyAccount | null>(null);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Details | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    setData(null);
    setError(false);
    const params = new URLSearchParams({ asOf: detail.date, row: detail.row, offset: String(page * 50) });
    if (account) params.set('account', String(account.id));
    api<Details>('/accounting/balance-sheet/details?' + params)
      .then((result) => { if (active) setData(result); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [detail, account, page, retry]);
  const selectAccount = (next: MoneyAccount | null) => { setData(null); setPage(0); setAccount(next); };
  return <dialog ref={dialog} className="modal balance-dialog no-print" aria-labelledby="balance-detail-title" onClose={close}>
    <div className="spread"><h2 id="balance-detail-title">{account?.name ?? detail.label}</h2><button onClick={() => dialog.current?.close()}>Close</button></div>
    <p className="muted">As of {day(detail.date)}</p>
    {account && <button className="link balance-amount" onClick={() => selectAccount(null)}>Back to cash &amp; bank</button>}
    {error ? <div className="err" role="alert">The details could not load. Check your connection and try again. <button onClick={() => setRetry(retry + 1)}>Try again</button></div>
      : !data ? <p role="status">Loading details…</p>
      : 'accounts' in data ? <table className="ledger pl balance-table">
        <thead><tr><th scope="col">Money account</th><th scope="col" className="r">Balance</th></tr></thead>
        <tbody>{data.accounts.map((item) => <tr key={item.id}><td>{item.name}</td>
          <td className="r"><button className="link balance-amount" aria-label={item.name + ', ' + amount(item.paisa)}
            onClick={() => selectAccount(item)}>{amount(item.paisa)}</button></td></tr>)}</tbody>
      </table> : <>
        <table className="ledger pl balance-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Document</th><th scope="col">Account</th><th scope="col" className="r">Amount</th></tr></thead>
          <tbody>{data.entries.map((entry) => <tr key={entry.id}>
            <td>{day(entry.entry_date)}</td><td>{entry.doc_no}<div className="muted">{entry.memo}</div></td>
            <td>{entry.account}{entry.party && <div className="muted">{entry.party}</div>}</td>
            <td className="r">{amount(entry.paisa)}</td>
          </tr>)}</tbody>
        </table>
        {data.entries.length === 0 && <p className="empty">No entries for this date. Choose a later date to look for more.</p>}
        {(page > 0 || data.more) && <div className="row end">
          {page > 0 && <button onClick={() => { setData(null); setPage(page - 1); }}>Previous page</button>}
          {data.more && <button onClick={() => { setData(null); setPage(page + 1); }}>Next page</button>}
        </div>}
      </>}
  </dialog>;
}
