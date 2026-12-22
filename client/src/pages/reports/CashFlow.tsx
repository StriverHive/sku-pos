import { useEffect, useRef, useState } from 'react';
import { api, day, tk, today } from '../../app/api';

type Period = { from: string; to: string };
type Group = 'trading' | 'owner' | 'transfers' | 'other';
type Line = { key: string; label: string; group: Group; order: number; paisa: number };
type Totals = { start: number; in: number; out: number; other: number; end: number; difference: number };
type Account = Totals & { id: number; name: string };
type Snapshot = { lines: Line[]; subtotals: Record<Group, number>; totals: Totals; accounts: Account[] };
type Report = { period: Period; previous: Period; current: Snapshot; comparison: Snapshot };
type Detail = { key: string; label: string; period: Period; account: string };
type Entry = { id: number; entry_date: string; doc_no: string; memo: string; account: string; paisa: number };

const sections = [
  { key: 'trading', title: 'From running the shop', subtotal: 'Net cash from trading' },
  { key: 'owner', title: 'Owner and loans', subtotal: 'Net money from the owner and lenders' },
  { key: 'transfers', title: 'Moves between accounts' },
  { key: 'other', title: 'Other changes to the balance' },
] as const;

const amount = (paisa: number) => paisa < 0 ? '−' + tk(-paisa / 100) : tk(paisa / 100);
const range = ({ from, to }: Period) => from === to ? day(from) : day(from) + ' – ' + day(to);
const differenceLabel = (difference: number) => 'Difference of ' + tk(Math.abs(difference) / 100);

export function CashFlow() {
  const [period, setPeriod] = useState<Period>(() => {
    const to = today();
    return { from: to.slice(0, 8) + '01', to };
  });
  const [account, setAccount] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [result, setResult] = useState<{ report: Report; request: string } | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState<Detail | null>(null);
  const dateError = !period.from || !period.to ? 'Choose a start and end date.'
    : period.to < period.from ? 'The end date is before the start date. Choose a later end date.'
    : period.to > today() ? 'The end date is in the future. Choose today or an earlier date.' : '';
  const query = new URLSearchParams(period);
  if (account) query.set('account', account);
  const request = query.toString();

  useEffect(() => {
    let active = true;
    setError('');
    if (!dateError) api<Report>('/accounting/cash-flow?' + request).then((report) => {
      if (!active) return;
      setResult({ report, request });
      setAccounts(report.current.accounts);
    }).catch(() => { if (active) setError('Cash flow could not load. Check your connection and try again.'); });
    return () => { active = false; };
  }, [request, dateError, retry]);

  const report = !dateError && result?.request === request ? result.report : null;
  return <>
    <div className="spread page-head"><h1>Cash flow</h1><button className="primary no-print"
      disabled={!report} onClick={() => print()}>Print</button></div>
    <div className="row cash-flow-filters no-print">
      <label className="stack">From<input type="date" value={period.from} max={today()}
        onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></label>
      <label className="stack">To<input type="date" value={period.to} max={today()}
        onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></label>
      <label className="stack">Money account<select value={account} onChange={(e) => setAccount(e.target.value)}>
        <option value="">All money accounts</option>
        {accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      {!report && <span className="muted">Print is available when the report loads</span>}
    </div>
    {dateError && <div className="err" role="alert">{dateError}</div>}
    {error && <div className="err" role="alert">{error} <button onClick={() => setRetry(retry + 1)}>Try again</button></div>}
    {!report && !dateError && !error && <p className="muted" role="status">Loading cash flow…</p>}
    {report && <>
      <FlowSummary report={report} account={account} open={setDetail} />
      <AccountBalances accounts={report.current.accounts} period={report.period} />
    </>}
    {detail && <FlowDetails detail={detail} close={() => setDetail(null)} />}
  </>;
}

function FlowSummary({ report, account, open }: { report: Report; account: string; open: (detail: Detail) => void }) {
  const { current, comparison } = report;
  const rows = [...new Map([...current.lines, ...comparison.lines].map((row) => [row.key, row])).values()]
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  const values = [new Map(current.lines.map((r) => [r.key, r.paisa])), new Map(comparison.lines.map((r) => [r.key, r.paisa]))];
  const actualAccounts = current.accounts.filter((a) => String(a.id) === account);
  const check = (snapshot: Snapshot) => snapshot.totals.difference !== 0
    ? <span className="bad-text">{differenceLabel(snapshot.totals.difference)}</span>
    : <span className="good-text">Matches the books</span>;
  const totalRow = (label: string, now: number, before: number, className = 'sub') => <tr className={className}>
    <td>{label}</td><td className="r">{amount(now)}</td><td className="r">{amount(before)}</td>
  </tr>;
  return <div className="card balance-report cash-flow-summary">
    <table className="ledger pl balance-table">
      <thead><tr><th scope="col">{actualAccounts[0]?.name ?? 'All money accounts'}</th>
        <th scope="col" className="r">{range(report.period)}</th>
        <th scope="col" className="r">{range(report.previous)}<div className="muted">Previous period</div></th></tr></thead>
      <tbody>{totalRow('Money at the start', current.totals.start, comparison.totals.start)}</tbody>
      {sections.map((section) => {
        const lines = rows.filter((row) => row.group === section.key && values.some((period) => period.get(row.key)));
        if (!lines.length && section.key !== 'trading') return null;
        return <tbody key={section.key}>
          <tr><th scope="rowgroup" colSpan={3}>{section.title}</th></tr>
          {lines.map((row) => <tr key={row.key}><td className="indent">{row.label}</td>{values.map((period, i) => {
            const dateRange = i === 0 ? report.period : report.previous;
            const value = period.get(row.key) ?? 0;
            return <td key={dateRange.from} className="r">{value === 0 ? '—' : <button className="link balance-amount"
              aria-label={row.label + ', ' + amount(value) + ', ' + range(dateRange)}
              onClick={() => open({ key: row.key, label: row.label, period: dateRange, account })}>{amount(value)}</button>}</td>;
          })}</tr>)}
          {!lines.length && <tr><td colSpan={3} className="muted">No shop payments in these periods. Choose other dates to look for activity.</td></tr>}
          {'subtotal' in section && totalRow(section.subtotal, current.subtotals[section.key], comparison.subtotals[section.key])}
        </tbody>;
      })}
      <tfoot>
        {totalRow('Change in money', current.totals.in - current.totals.out + current.totals.other,
          comparison.totals.in - comparison.totals.out + comparison.totals.other)}
        {totalRow('Money at the end', current.totals.end, comparison.totals.end, 'cash-flow-ending')}
        <tr><th scope="row">Balance check</th><td className="r">{check(current)}</td><td className="r">{check(comparison)}</td></tr>
      </tfoot>
    </table>
  </div>;
}

function AccountBalances({ accounts, period }: { accounts: Account[]; period: Period }) {
  const showOther = accounts.some((a) => a.other !== 0);
  return <div className="card balance-report cash-flow-accounts">
    <div className="spread"><h2>Money by account</h2><span className="muted">{range(period)}</span></div>
    <table className="ledger pl">
      <thead><tr><th scope="col">Account</th><th scope="col" className="r">Start</th><th scope="col" className="r">In</th>
        <th scope="col" className="r">Out</th>{showOther && <th scope="col" className="r">Other</th>}<th scope="col" className="r">End</th></tr></thead>
      <tbody>{accounts.map((a) => <tr key={a.id}><td>{a.name}</td><td className="r">{amount(a.start)}</td>
        <td className="r">{amount(a.in)}</td><td className="r">{amount(a.out)}</td>
        {showOther && <td className="r">{amount(a.other)}</td>}<td className="r">{amount(a.end)}
          {a.difference !== 0 && <div className="bad-text">{differenceLabel(a.difference)}</div>}</td></tr>)}</tbody>
    </table>
  </div>;
}

function FlowDetails({ detail, close }: { detail: Detail; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ entries: Entry[]; more: boolean } | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    setError(false);
    const params = new URLSearchParams({ ...detail.period, key: detail.key, offset: String(page * 50) });
    if (detail.account) params.set('account', detail.account);
    api<NonNullable<typeof data>>('/accounting/cash-flow/details?' + params)
      .then((result) => { if (active) setData(result); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [detail, page, retry]);
  const move = (next: number) => { setData(null); setPage(next); };
  return <dialog ref={dialog} className="modal balance-dialog no-print" aria-labelledby="flow-detail-title" onClose={close}>
    <div className="spread"><h2 id="flow-detail-title">{detail.label}</h2><button onClick={() => dialog.current?.close()}>Close</button></div>
    <p className="muted">{range(detail.period)}</p>
    {error ? <div className="err" role="alert">The details could not load. Check your connection and try again. <button onClick={() => setRetry(retry + 1)}>Try again</button></div>
      : !data ? <p role="status">Loading details…</p>
      : <>
        <table className="ledger pl">
          <thead><tr><th scope="col">Date</th><th scope="col">Document</th><th scope="col">Money account</th><th scope="col" className="r">Change</th></tr></thead>
          <tbody>{data.entries.map((entry) => <tr key={entry.id}><td>{day(entry.entry_date)}</td>
            <td>{entry.doc_no}<div className="muted">{entry.memo}</div></td><td>{entry.account}</td>
            <td className="r">{amount(entry.paisa)}</td></tr>)}</tbody>
        </table>
        {data.entries.length === 0 && <p className="empty">No entries in this period. Choose other dates to look for activity.</p>}
        {(page > 0 || data.more) && <div className="row end">
          {page > 0 && <button onClick={() => move(page - 1)}>Previous page</button>}
          {data.more && <button onClick={() => move(page + 1)}>Next page</button>}
        </div>}
      </>}
  </dialog>;
}
