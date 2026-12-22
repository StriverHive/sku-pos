// B5: match a bank / bKash / card statement with the books, and follow cheques.
import { ask, askText } from '../../components/Dialog';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, day, today, tk, type Account, cur } from '../../app/api';

type Line = { doc_type: string; doc_id: number; reversal: boolean; entry_date: string; doc_no: string; memo: string; amount: number };
type Rec = { id: number; rec_no: string; account_id: number; statement_date: string; statement_balance: number; ticked: number; prepared_by: string; undone_at: string | null };
type State = { account: Account; upTo: string; last: Rec | null; cleared: number; book: number; lines: Line[] };
const key = (l: Line) => `${l.doc_type}:${l.doc_id}:${l.reversal}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function Reconcile({ id }: { id: number }) {
  const [to, setTo] = useState(today());
  const [stmt, setStmt] = useState('');
  const [s, setS] = useState<State | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<Rec[]>([]);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = () => {
    api<State>(`/reconcile/${id}?to=${to}`).then((x) => { setS(x); setTicked(new Set()); });
    api<Rec[]>(`/reconciliations?account_id=${id}`).then(setHistory);
  };
  useEffect(load, [id, to]);

  const tickedSum = useMemo(() => r2((s?.lines ?? []).filter((l) => ticked.has(key(l))).reduce((t, l) => t + l.amount, 0)), [s, ticked]);
  if (!s) return null;
  const matched = r2(s.cleared + tickedSum);
  const diff = stmt === '' ? null : r2(Number(stmt) - matched);
  const toggle = (l: Line) => setTicked((t) => { const n = new Set(t); if (n.has(key(l))) n.delete(key(l)); else n.add(key(l)); return n; });
  const all = s.lines.length > 0 && ticked.size === s.lines.length;
  const latest = history.find((h) => !h.undone_at);
  const why = stmt === '' ? 'Type the balance from the statement' : diff !== 0 ? 'The difference must be 0' : '';

  const save = async () => {
    setMsg({});
    try {
      const r = await api<Rec>('/reconciliations', { account_id: id, statement_date: to, statement_balance: Number(stmt),
        keys: s.lines.filter((l) => ticked.has(key(l))).map(({ doc_type, doc_id, reversal }) => ({ doc_type, doc_id, reversal })) });
      setMsg({ ok: `Saved ${r.rec_no}: ${s.account.name} matches the statement of ${day(to)}` }); setStmt(''); load();
    } catch (e) { setMsg({ err: e instanceof ApiError ? e.message : (e as Error).message }); }
  };

  return (
    <>
      <div className="spread page-head"><h1>Match statement · {s.account.name}</h1>
        <div className="row tight no-print"><button onClick={() => { location.hash = `accounts/${id}`; }}>Account history</button><button onClick={() => { location.hash = 'accounts'; }}>Back to cash &amp; bank</button></div></div>
      <div className="cols">
        <div className="card flush">
          <div className="spread pad"><span><b>Entries not yet on a statement</b> <span className="muted">up to {day(to)}</span></span>
            {s.lines.length > 0 && <label className="row tight"><input type="checkbox" checked={all} onChange={() => setTicked(all ? new Set() : new Set(s.lines.map(key)))} /> Tick all</label>}</div>
          <table className="recon-table">
            <thead><tr><th style={{ width: 40 }} /><th>Date</th><th>Document</th><th>What</th><th className="r">In</th><th className="r">Out</th></tr></thead>
            <tbody>{s.lines.map((l) => (
              <tr key={key(l)} className={'click' + (ticked.has(key(l)) ? ' picked' : '')} onClick={() => toggle(l)}>
                <td><input type="checkbox" aria-label={`Tick ${l.doc_no}`} checked={ticked.has(key(l))} onChange={() => toggle(l)} onClick={(e) => e.stopPropagation()} /></td>
                <td>{day(l.entry_date)}</td>
                <td className="mono">{l.doc_no}{l.reversal && <div className="muted">cancelled</div>}</td>
                <td className="muted">{l.memo}</td>
                <td className="r">{l.amount > 0 ? tk(l.amount) : ''}</td>
                <td className="r">{l.amount < 0 ? tk(-l.amount) : ''}</td>
              </tr>))}</tbody>
          </table>
          {s.lines.length === 0 && <div className="empty">Everything up to {day(to)} is already matched</div>}
        </div>

        <div>
          <div className="card">
            <h2>The statement</h2>
            <div className="pair">
              <label className="stack">Statement date<input type="date" max={today()} value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
              <label className="stack">Balance on the statement ({cur()})<input autoFocus className="num" inputMode="decimal" value={stmt} onChange={(e) => setStmt(e.target.value)} /></label>
            </div>
            <table className="ledger pl"><tbody>
              <tr><td>Matched before{s.last && <span className="muted"> (to {day(s.last.statement_date)})</span>}</td><td className="r">{tk(s.cleared)}</td></tr>
              <tr><td>Ticked now ({ticked.size})</td><td className="r">{tickedSum < 0 ? '−' : ''}{tk(Math.abs(tickedSum))}</td></tr>
              <tr className="sub"><td>Matched total</td><td className="r">{tk(matched)}</td></tr>
              <tr><td>Statement says</td><td className="r">{stmt === '' ? '—' : tk(Number(stmt))}</td></tr>
              <tr className="grand"><td>Difference</td><td className={'r ' + (diff === 0 ? 'good-text' : diff === null ? '' : 'bad-text')}>{diff === null ? '—' : diff === 0 ? 'Matches' : tk(diff)}</td></tr>
            </tbody></table>
            {msg.ok && <div className="ok">{msg.ok}</div>}{msg.err && <div className="err" role="alert">{msg.err}</div>}
            <button className="primary big" style={{ marginTop: 8 }} disabled={!!why} onClick={save}>Save matching</button>
            {why && <div className="muted">{why}</div>}
            <p className="muted">The books say {s.account.name} holds {tk(s.book)} today. A charge or profit on the statement that is not in the list? Add it first (Expenses, bank fees; or Owner in / out), then it appears here.</p>
          </div>
          <div className="card">
            <h2>Matched statements</h2>
            {history.map((h) => (
              <div key={h.id} className={'spread list-row' + (h.undone_at ? ' void' : '')}>
                <span><span className="mono">{h.rec_no}</span> · {day(h.statement_date)}<div className="muted">{h.ticked} entries{h.prepared_by && ` · ${h.prepared_by}`}{h.undone_at && ' · undone'}</div></span>
                <span className="row tight"><b>{tk(Number(h.statement_balance))}</b>
                  {h === latest && <button className="link" onClick={async () => {
                    if (!await ask(`Undo ${h.rec_no}? Its entries go back to the not-matched list.`)) return;
                    try { await api(`/reconciliations/${h.id}/undo`, {}); load(); } catch (e) { setMsg({ err: (e as Error).message }); }
                  }}>Undo</button>}</span>
              </div>))}
            {history.length === 0 && <div className="muted">Not matched yet. Start with your latest statement.</div>}
          </div>
        </div>
      </div>
    </>
  );
}

type Cheque = { doc_type: 'supplier_payment' | 'customer_receipt'; doc_id: number; direction: 'in' | 'out'; doc_no: string; party: string; amount: number;
  cheque_no: string; created_at: string; status: 'waiting' | 'cleared' | 'bounced' | 'cancelled'; bounced_on: string | null; bounce_note: string | null };
const plural = (n: number) => `${n} cheque${n === 1 ? '' : 's'}`;
const STATUS = { waiting: ['Waiting for the bank', 'low'], cleared: ['Cleared', 'ok'], bounced: ['Bounced', 'out'], cancelled: ['Cancelled', ''] } as const;

export function Cheques() {
  const [list, setList] = useState<Cheque[]>([]);
  const [show, setShow] = useState<'waiting' | 'all'>('waiting');
  const [err, setErr] = useState('');
  const load = () => api<Cheque[]>('/cheques').then(setList);
  useEffect(() => { load(); }, []);
  const waiting = list.filter((c) => c.status === 'waiting');
  const sum = (d: 'in' | 'out') => waiting.filter((c) => c.direction === d).reduce((t, c) => t + Number(c.amount), 0);
  const rows = show === 'waiting' ? waiting : list;
  return (
    <>
      <div className="spread page-head"><h1>Cheques</h1><button className="no-print" onClick={() => { location.hash = 'accounts'; }}>Back to cash &amp; bank</button></div>
      <div className="grid4" style={{ gridTemplateColumns: 'repeat(2, 1fr)', marginBottom: 16 }}>
        <div className="card stat"><div className="label">Cheques received, not yet in the bank</div><div className="value">{tk(sum('in'))}</div><div className="muted">{plural(waiting.filter((c) => c.direction === 'in').length)} from customers</div></div>
        <div className="card stat"><div className="label">Cheques given, not yet paid by the bank</div><div className="value">{tk(sum('out'))}</div><div className="muted">{plural(waiting.filter((c) => c.direction === 'out').length)} to suppliers · keep this much in the bank</div></div>
      </div>
      <div className="card flush">
        <div className="spread pad">
          <div className="row tight" role="tablist">
            {(['waiting', 'all'] as const).map((k) => <button key={k} role="tab" aria-selected={show === k} className={show === k ? 'primary' : ''} onClick={() => setShow(k)}>{k === 'waiting' ? 'Waiting' : 'All cheques'}</button>)}
          </div>
          <span className="muted">A cheque clears when you tick it on a bank statement (Match statement)</span>
        </div>
        {err && <div className="err pad" role="alert">{err}</div>}
        <table>
          <thead><tr><th>Date</th><th>Document</th><th>Cheque no.</th><th>From / to</th><th className="r">Amount</th><th>Status</th><th /></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.doc_type + c.doc_id}>
              <td>{day(c.created_at)}</td>
              <td className="mono">{c.doc_no}</td>
              <td>{c.cheque_no}</td>
              <td>{c.direction === 'in' ? `From ${c.party}` : `To ${c.party}`}</td>
              <td className="r">{c.direction === 'in' ? '+ ' : '− '}{tk(Number(c.amount))}</td>
              <td><span className={'badge ' + STATUS[c.status][1]}>{STATUS[c.status][0]}</span>{c.bounce_note && <div className="muted">{c.bounce_note}</div>}</td>
              <td className="r">{c.status === 'waiting' && <button className="link" style={{ color: 'var(--bad)' }} onClick={async () => {
                const note = await askText(`${c.cheque_no || c.doc_no} bounced?\n\nThe ${c.direction === 'in' ? 'payment from ' + c.party + ' is cancelled and they owe the money again' : 'payment to ' + c.party + ' is cancelled and you owe them again'}.\n\nReason (e.g. insufficient funds):`);
                if (note === null) return;
                setErr('');
                try { await api('/cheques/bounce', { doc_type: c.doc_type, doc_id: c.doc_id, note }); load(); } catch (e) { setErr((e as Error).message); }
              }}>Bounced</button>}</td>
            </tr>))}</tbody>
        </table>
        {rows.length === 0 && <div className="empty">{show === 'waiting' ? 'No cheques waiting' : 'No cheques yet'}<span className="muted">Supplier payments by cheque and customer payments marked as a cheque show here</span></div>}
      </div>
    </>
  );
}
