import { useEffect, useState } from 'react';
import { api, day, tk, today } from '../../app/api';

type Period = { from: string; to: string };
type Movement = { debit: number; credit: number };
type Closing = { closingDebit: number; closingCredit: number };
type Account = Movement & Closing & { id: number; code: string; name: string; opening: number; hasActivityOrBalance: boolean };
type Summary = { accounts: Account[]; totals: Movement & Closing; difference: number };
type Party = { id: number; name: string; phone: string };
type LedgerLine = Movement & {
  id: number; date: string; entry_no: number; doc_no: string; party: string | null;
  note: string; reverses: number | null; balance: number;
};
type History = Movement & { opening: number; closing: number; entries: LedgerLine[]; more: boolean };

const amount = (paisa: number) => tk(paisa / 100);
const tableAmount = (paisa: number) => paisa ? amount(paisa) : '—';
const balance = (paisa: number) => paisa ? amount(Math.abs(paisa)) + (paisa < 0 ? ' Cr' : ' Dr') : '—';
const signedBalance = (paisa: number) => paisa < 0 ? '−' + amount(-paisa) : tableAmount(paisa);
const dateRange = (period: Period) => day(period.from) + ' – ' + day(period.to);
const previousDate = (from: string) => {
  const date = new Date(from + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - 1);
  return day(date.toISOString().slice(0, 10));
};

export function Accountant() {
  const [period, setPeriod] = useState<Period>(() => {
    const date = today();
    return { from: date.slice(0, 8) + '01', to: date };
  });
  const [tab, setTab] = useState<'summary' | 'history'>('summary');
  const [hide, setHide] = useState(true);
  const [pick, setPick] = useState(0);
  const [party, setParty] = useState('');
  const [page, setPage] = useState(0);
  const [summary, setSummary] = useState<{ key: string; data: Summary } | null>(null);
  const [history, setHistory] = useState<{ key: string; data: History } | null>(null);
  const [parties, setParties] = useState<{ account: number; list: Party[] } | null>(null);
  const [summaryError, setSummaryError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [partyError, setPartyError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [retry, setRetry] = useState(0);

  const invalid = !period.from || !period.to ? 'Choose a start and end date.'
    : period.from > period.to ? 'The end date is before the start date. Choose a later end date.'
    : period.to > today() ? 'Choose today or an earlier end date.' : '';
  const dates = new URLSearchParams(period).toString();
  const currentSummary = !invalid && summary?.key === dates ? summary.data : null;
  const accounts = summary?.data.accounts ?? [];
  const account = accounts.find((a) => a.id === pick) ?? accounts[0];
  const accountId = account?.id;
  const partyLabel = account?.code === '1500' ? 'Customer' : account?.code === '2000' ? 'Supplier' : '';
  const filter = new URLSearchParams(period);
  if (tab === 'history' && accountId) {
    filter.set('account', String(accountId));
    if (party && partyLabel) filter.set('party', party);
  }
  const exportQuery = filter.toString();
  const historyKey = exportQuery + '&offset=' + page * 50;
  const currentHistory = !invalid && history?.key === historyKey ? history.data : null;

  useEffect(() => {
    let active = true;
    setSummaryError('');
    if (!invalid) api<Summary>('/accounting/trial-balance?' + dates)
      .then((data) => { if (active) setSummary({ key: dates, data }); })
      .catch(() => { if (active) setSummaryError('The books summary could not load. Check your connection and try again.'); });
    return () => { active = false; };
  }, [dates, invalid, retry]);

  useEffect(() => {
    let active = true;
    setHistoryError('');
    if (tab === 'history' && accountId && !invalid) api<History>('/accounting/ledger?' + historyKey)
      .then((data) => { if (active) setHistory({ key: historyKey, data }); })
      .catch(() => { if (active) setHistoryError('The account history could not load. Check your connection and try again.'); });
    return () => { active = false; };
  }, [tab, accountId, historyKey, invalid, retry]);

  useEffect(() => {
    let active = true;
    setPartyError('');
    if (tab === 'history' && accountId && partyLabel) api<Party[]>('/accounting/ledger/parties?account=' + accountId)
      .then((list) => { if (active) setParties({ account: accountId, list }); })
      .catch(() => { if (active) setPartyError('Names could not load. Try again or view all entries for this account.'); });
    return () => { active = false; };
  }, [tab, accountId, partyLabel, retry]);

  const showAccount = (id: number) => { setPick(id); setParty(''); setPage(0); setTab('history'); };
  const ready = tab === 'summary' ? currentSummary : currentHistory;
  const error = tab === 'summary' ? summaryError : historyError || (!accountId ? summaryError : '');
  const download = async () => {
    setDownloadError('');
    try {
      const response = await fetch('/api/accounting/ledger.csv?' + exportQuery);
      if (!response.ok) throw new Error('CSV download failed');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'sku-pos-entries-' + period.from + '-to-' + period.to + '.csv';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setDownloadError('The CSV could not download. Check your connection and try again.');
    }
  };

  return <>
    <div className="page-head"><h1>For your accountant</h1></div>
    <div className="card accountant-workspace">
      <div className="accountant-toolbar no-print">
        <div className="accountant-tabs">
          <button aria-pressed={tab === 'summary'} onClick={() => setTab('summary')}>Books summary</button>
          <button aria-pressed={tab === 'history'} onClick={() => setTab('history')}>Account history</button>
        </div>
      <div className="accountant-filters">
      <label className="stack">From<input type="date" value={period.from} max={today()}
        onChange={(e) => { setPeriod({ ...period, from: e.target.value }); setPage(0); }} /></label>
      <label className="stack">To<input type="date" value={period.to} max={today()}
        onChange={(e) => { setPeriod({ ...period, to: e.target.value }); setPage(0); }} /></label>
      {tab === 'summary' ? <label className="accountant-switch">
        <input type="checkbox" role="switch" checked={hide} onChange={(e) => setHide(e.target.checked)} /> Hide accounts with no activity
      </label> : <>
        <label className="stack">Account<select value={accountId ?? ''} onChange={(e) => showAccount(Number(e.target.value))}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
        </select></label>
        {partyLabel && <label className="stack">{partyLabel}<select value={party} onChange={(e) => { setParty(e.target.value); setPage(0); }}>
          <option value="">All {partyLabel.toLowerCase()}s</option>
          {(parties && parties.account === accountId ? parties.list : []).map((p) => (
            <option key={p.id} value={p.id}>{p.name}{p.phone ? ' · ' + p.phone : ''}</option>
          ))}
        </select></label>}
      </>}
      </div>
        <div className="accountant-actions">
          <button disabled={!ready} onClick={() => print()}>Print</button>
          <button className="primary" disabled={!ready} onClick={download}>Download CSV</button>
        </div>
      </div>
    {invalid && <div className="err" role="alert">{invalid}</div>}
    {(error || partyError && tab === 'history') && <div className="err" role="alert">{error || partyError}
      {' '}<button onClick={() => setRetry(retry + 1)}>Try again</button></div>}
    {downloadError && <div className="err" role="alert">{downloadError}</div>}
    {!ready && !invalid && !error && <p className="muted" role="status">Loading report… Print and CSV are available when it loads.</p>}
    {tab === 'summary' && currentSummary && <BooksSummary data={currentSummary} period={period} hide={hide} open={showAccount} />}
    {tab === 'history' && currentHistory && account && <AccountHistory data={currentHistory} account={account} period={period}
      partyName={(parties?.account === accountId ? parties?.list : [])?.find((p) => String(p.id) === party)?.name}
      page={page} move={setPage} />}
    </div>
  </>;
}

function BooksSummary({ data, period, hide, open }: { data: Summary; period: Period; hide: boolean; open: (account: number) => void }) {
  const rows = hide ? data.accounts.filter((a) => a.hasActivityOrBalance) : data.accounts;
  return <section className="accountant-report">
    <div className="spread accountant-report-heading"><h2>Books summary</h2><span className="muted">{dateRange(period)}</span></div>
    <table className="ledger pl accountant-table">
      <thead><tr><th rowSpan={2} scope="col">Account</th><th rowSpan={2} scope="col" className="r">Previous close
        <div className="muted">{previousDate(period.from)}</div></th>
        <th colSpan={2} scope="colgroup" className="r">Entries in this period</th>
        <th colSpan={2} scope="colgroup" className="r">Closing balances</th></tr>
      <tr><th scope="col" className="r" title="Debit (Dr): money coming in, something the shop owns going up, or a cost">Debit</th><th scope="col" className="r" title="Credit (Cr): money going out, something the shop owes going up, or income">Credit</th>
        <th scope="col" className="r" title="Debit (Dr): money coming in, something the shop owns going up, or a cost">Debit</th><th scope="col" className="r" title="Credit (Cr): money going out, something the shop owes going up, or income">Credit</th></tr></thead>
      <tbody>{rows.map((a) => <tr key={a.id}>
        <td><button className="link balance-amount" onClick={() => open(a.id)}>{a.code} · {a.name}</button></td>
        <td className="r">{signedBalance(a.opening)}</td><td className="r">{tableAmount(a.debit)}</td><td className="r">{tableAmount(a.credit)}</td>
        <td className="r">{tableAmount(a.closingDebit)}</td><td className="r">{tableAmount(a.closingCredit)}</td>
      </tr>)}</tbody>
      <tfoot>
        <tr className="sub"><td colSpan={2}>Totals for all accounts</td><td className="r">{tableAmount(data.totals.debit)}</td>
          <td className="r">{tableAmount(data.totals.credit)}</td><td className="r">{tableAmount(data.totals.closingDebit)}</td>
          <td className="r">{tableAmount(data.totals.closingCredit)}</td></tr>
        <tr><th scope="row" colSpan={4}>Balance check</th><td colSpan={2} className="r">
          {data.difference === 0 ? <span className="good-text">Books balance</span>
            : <span className="bad-text">Out of balance by {amount(Math.abs(data.difference))}</span>}</td></tr>
      </tfoot>
    </table>
    {!rows.length && <p className="empty">No accounts had entries in this period. Change the dates or show all accounts.</p>}
    {hide && rows.length < data.accounts.length && <p className="muted accountant-note">{data.accounts.length - rows.length} accounts had no entries or balance</p>}
  </section>;
}

function AccountHistory({ data, account, period, partyName, page, move }: {
  data: History; account: Account; period: Period; partyName?: string; page: number; move: (page: number) => void;
}) {
  const showParty = account.code === '1500' || account.code === '2000' || data.entries.some((line) => line.party);
  return <section className="accountant-report">
    <div className="spread accountant-report-heading"><h2>{account.code} · {account.name}{partyName ? ' · ' + partyName : ''}</h2>
      <span className="muted">{dateRange(period)}</span></div>
    <dl className="accountant-balances">
      <div><dt>Starting balance</dt><dd>{balance(data.opening)}<small className="muted">{previousDate(period.from)}</small></dd></div>
      <div><dt>Debits in this period</dt><dd>{tableAmount(data.debit)}</dd></div>
      <div><dt>Credits in this period</dt><dd>{tableAmount(data.credit)}</dd></div>
      <div><dt>Closing balance</dt><dd>{balance(data.closing)}<small className="muted">{day(period.to)}</small></dd></div>
    </dl>
    <table className="ledger pl accountant-table accountant-history">
      <colgroup><col className="accountant-history-date" /><col className="accountant-history-entry" />
        <col className="accountant-history-document" /><col />
        {showParty && <col className="accountant-history-party" />}<col className="accountant-history-money" span={3} />
      </colgroup>
      <thead><tr><th scope="col">Date</th><th scope="col">Entry no</th><th scope="col">Document</th><th scope="col">Note</th>
        {showParty && <th scope="col">Customer or supplier</th>}
        <th scope="col" className="r" title="Debit (Dr): money coming in, something the shop owns going up, or a cost">Debit</th><th scope="col" className="r" title="Credit (Cr): money going out, something the shop owes going up, or income">Credit</th><th scope="col" className="r">Balance</th></tr></thead>
      <tbody>
        {data.entries.map((l) => <tr key={l.id}><td>{day(l.date)}</td><td className="mono">{l.entry_no}</td>
          <td className="mono">{l.doc_no}</td><td>{l.note || '—'}
            {l.reverses && <span className="muted"> · Cancels entry {l.reverses}</span>}</td>{showParty && <td>{l.party ?? '—'}</td>}
          <td className="r">{tableAmount(l.debit)}</td><td className="r">{tableAmount(l.credit)}</td><td className="r">{balance(l.balance)}</td></tr>)}
      </tbody>
    </table>
    {!data.entries.length && <p className="empty">No entries match these dates and filters. Change the dates or choose another account.</p>}
    {(page > 0 || data.more) && <div className="row end no-print">
      {page > 0 && <button onClick={() => move(page - 1)}>Previous page</button>}
      {data.more && <button onClick={() => move(page + 1)}>Next page</button>}
    </div>}
  </section>;
}
