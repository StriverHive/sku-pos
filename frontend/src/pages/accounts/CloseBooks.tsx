// B6: close months (nothing can be posted into them any more) and close the year (profit moves to the owner's share).
import { ask, managerPin } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, day, tk } from '../../app/api';

type Log = { id: number; action: 'close' | 'reopen' | 'year'; locked_to: string; reason: string; prepared_by: string; created_at: string };
type Year = { year_end: string; profit: string | null; prepared_by: string | null; created_at: string | null };
type State = {
  locked_to: string | null; months: string[]; open: string[]; to: string | null;
  checks: { blockers: string[]; warnings: string[] } | null;
  years: Year[]; next_year_end: string; last_year_closed: string | null; log: Log[];
};
type Check = { ok: boolean; checks: { name: string; ok: boolean }[] };
const month = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const ACTION = { close: 'Closed up to', reopen: 'Reopened, now closed up to', year: 'Year closed' };

export function CloseBooks() {
  const [to, setTo] = useState('');
  const [s, setS] = useState<State | null>(null);
  const [books, setBooks] = useState<Check | null>(null);
  const [reopen, setReopen] = useState('');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = () => {
    api<State>(`/close${to ? `?to=${to}` : ''}`).then((x) => { setS(x); if (!to && x.to) setTo(x.to); });
    api<Check>('/accounting/check').then(setBooks);
  };
  useEffect(load, [to]);
  if (!s) return null;

  const run = async (path: string, body: Record<string, unknown>, ok: string) => {
    setMsg({});
    const pin = path === '/close' ? '' : await managerPin(); // reopening a month and closing a year need the PIN
    if (pin === null) return;
    try { await api(path, pin ? { ...body, pin } : body); setMsg({ ok }); setReason(''); setReopen(''); setTo(''); load(); } catch (e) { setMsg({ err: (e as Error).message }); }
  };
  const blockers = [...(books && !books.ok ? ['The books check does not pass. Open Reports → Profit & Loss to see which check fails'] : []), ...(s.checks?.blockers ?? [])];
  const why = !s.to ? 'Every finished month is already closed' : blockers.length ? 'Fix the red items first' : '';
  const closed = s.months.filter((d) => s.locked_to && d <= s.locked_to && (!s.last_year_closed || d > s.last_year_closed));
  const canYear = (y: Year) => !y.created_at && !!s.locked_to && s.locked_to >= y.year_end;

  return (
    <>
      <div className="spread page-head"><h1>Lock past months</h1>
        <span className="muted">{s.locked_to ? <>Books closed up to <b>{day(s.locked_to)}</b></> : 'No month closed yet'}</span></div>
      {msg.ok && <div className="ok">{msg.ok}</div>}{msg.err && <div className="err" role="alert">{msg.err}</div>}
      <div className="cols report-cols">
        <div>
          <div className="card">
            <h2>Close a month</h2>
            <p className="muted">After closing, nothing dated in that month or before can be added, changed or cancelled. Its reports stay exactly as they are. A late correction is entered with today's date.</p>
            {s.open.length > 0 && <label className="stack">Close up to the end of
              <select value={to} onChange={(e) => setTo(e.target.value)}>
                {s.open.map((d) => <option key={d} value={d}>{month(d)}</option>)}
              </select></label>}
            {s.to && <ul className="checklist">
              <li className={books?.ok ? 'good-text' : 'bad-text'}>{books?.ok ? 'The books balance' : books ? 'The books check does not pass' : 'Checking the books…'}</li>
              {s.checks?.blockers.map((b) => <li key={b} className="bad-text">{b}</li>)}
              {!s.checks?.blockers.length && <li className="good-text">No cash drawer left open in that period</li>}
              {s.checks?.warnings.map((w) => <li key={w} className="warn-text">{w}</li>)}
              {s.checks && !s.checks.warnings.length && <li className="good-text">Bank, mobile wallet and card accounts are matched with their statements</li>}
            </ul>}
            {s.checks?.warnings.length ? <p className="muted">Yellow items don't stop the close, but it is better to match statements first (Cash &amp; bank → account → Match statement).</p> : null}
            <button className="primary big" disabled={!!why} onClick={async () => {
              if (await ask(`Close the books up to ${day(s.to!)}? Nothing dated on or before it can be changed afterwards.`)) run('/close', { to: s.to }, `Books closed up to ${day(s.to!)}`);
            }}>{s.to ? `Close ${month(s.to)}` : 'Close month'}</button>
            {why && <div className="muted">{why}</div>}
          </div>

          <div className="card">
            <h2>Reopen a month</h2>
            {closed.length === 0 ? <div className="muted">{s.last_year_closed ? `Nothing to reopen: months up to ${day(s.last_year_closed)} belong to a closed year.` : 'No month is closed.'}</div> : <>
              <p className="muted">Reopening a month also reopens every month after it. The reason is kept in the history below.</p>
              <div className="pair">
                <label className="stack">Month<select value={reopen} onChange={(e) => setReopen(e.target.value)}>
                  <option value="">Choose…</option>{closed.map((d) => <option key={d} value={d.slice(0, 8) + '01'}>{month(d)}</option>)}</select></label>
                <label className="stack">Reason<input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot the electricity bill" /></label>
              </div>
              <button disabled={!reopen || reason.trim().length < 5} onClick={() => run('/close/reopen', { month: reopen, reason }, `${month(reopen)} reopened`)}>Reopen</button>
              {(!reopen || reason.trim().length < 5) && <div className="muted">{!reopen ? 'Choose the month' : 'Write the reason (at least 5 letters)'}</div>}
            </>}
          </div>
        </div>

        <div>
          <div className="card">
            <h2>Close the year</h2>
            <p className="muted">The year runs July to June. Closing it moves the year's profit into the owner's share, so Profit &amp; Loss starts again from zero. Money, stock and what people owe carry on as they are.</p>
            {s.years.map((y) => (
              <div key={y.year_end} className="spread list-row">
                <span>Year to {day(y.year_end)}{y.created_at && <div className="muted">Closed{y.prepared_by && ` by ${y.prepared_by}`} · profit {Number(y.profit) < 0 ? '−' : ''}{tk(Math.abs(Number(y.profit)))}</div>}</span>
                {y.created_at ? <span className="good-text">Closed</span>
                  : canYear(y) ? <button className="primary" onClick={async () => {
                    if (await ask(`Close the year to ${day(y.year_end)}? This cannot be undone.`)) run('/close/year', { year_end: y.year_end }, `Year to ${day(y.year_end)} closed`);
                  }}>Close year</button>
                  : <span className="muted">Close every month to June first</span>}
              </div>))}
            {s.years.length === 0 && <div className="muted">The first year ends on {day(s.next_year_end)}.</div>}
          </div>
          <div className="card">
            <h2>History</h2>
            {s.log.map((l) => (
              <div key={l.id} className="list-row">
                <div className="spread"><span>{ACTION[l.action]} {day(l.locked_to)}</span><span className="muted">{day(l.created_at)}</span></div>
                <div className="muted">{l.prepared_by}{l.reason && ` · ${l.reason}`}</div>
              </div>))}
            {s.log.length === 0 && <div className="muted">Nothing closed yet.</div>}
          </div>
        </div>
      </div>
    </>
  );
}
