// Money → Cash drawer: open it in the morning, see what should be in it, move cash in or out, close it at night.
// The till shows the same state in a small pill (DrawerPill) and can open the drawer from there.
import { useEffect, useState } from 'react';
import { api, ApiError, cur, day, iso, tillId, tk, today } from '../../app/api';
import { ClosingStartsPrices } from '../inventory/Prices';
import { TransferModal } from './Money';
import { askClearHolds } from '../sales/Holds';
import { ask, askText, withPin } from '../../components/Dialog';

type Session = { id: number; cls_no: string; opened_at: string; opened_by: string; open_expected: number; open_counted: number; open_reason: string;
  expected: number | null; counted: number | null; left_float: number | null; to_safe: number | null; reason: string; closed_by: string | null; closed_at: string | null;
  difference?: number; notes?: Record<string, number> | null; till?: string; holds_waiting?: number };
type Counter = { id: number; name: string; code: string; branch: string; opened_at: string | null; opened_by: string | null; expected: number };
export type DrawerState = { till: { id: number; name: string; code: string; cash_code: string }; open: Session | null; last: Session | null; expected: number; flows: { doc_type: string; amount: number; n: number }[]; stale: boolean;
  drawer_required: boolean; cash_short_flag: number; drawer_float: number; cash_notes: string; currency_symbol: string;
  unpaid?: Unpaid[]; unpaid_rule?: 'warn' | 'block' | null };
// This counter's held bills still waiting (Setup → Features → Unpaid bill control).
type Unpaid = { id: number; hold_no: string; label: string; items: number; total: number; held_at: string; held_by: string };

const FLOW: Record<string, string> = {
  sale: 'Cash sales', return: 'Cash refunds', customer_receipt: 'Customers paying what they owe', expense: 'Expenses paid', expense_pay: 'Expenses paid',
  transfer: 'Moved to / from the safe or bank', supplier_payment: 'Paid to suppliers', supplier_refund: 'Refunds from suppliers', owner: 'Owner in / out',
  opening: 'Starting balance', loan: 'Loans', other_income: 'Other income', vat_payment: 'VAT paid',
};
// The usual notes and coins of a currency, when Setup → Rules does not list the shop's own.
const USUAL: [RegExp, number[]][] = [
  [/^(tk|৳|bdt)$/i, [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1]],
  [/^(₹|rs\.?|inr)$/i, [500, 200, 100, 50, 20, 10, 5, 2, 1]],
  [/^(£|gbp)$/i, [50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01]],
  [/^(€|eur)$/i, [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01]],
  [/^(\$|us\$|usd)$/i, [100, 50, 20, 10, 5, 1, 0.25, 0.1, 0.05, 0.01]],
];
export const notesOf = (d: Pick<DrawerState, 'cash_notes' | 'currency_symbol'>) =>
  d.cash_notes ? d.cash_notes.split(',').map(Number).filter((x) => x > 0).sort((a, b) => b - a)
    : USUAL.find(([re]) => re.test(d.currency_symbol.trim()))?.[1] ?? [1000, 500, 100, 50, 20, 10, 5, 1];
const n = (s: string | undefined) => Number(s) || 0;
const when = (s: string) => new Date(s).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const time = (s: string) => new Date(s).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export function Drawer() {
  const [d, setD] = useState<DrawerState | null>(null);
  const [hist, setHist] = useState<Session[]>([]);
  const [dialog, setDialog] = useState<'open' | 'close' | 'in' | 'out' | 'safe-in' | 'safe-out' | null>(null);
  const [z, setZ] = useState<Session | null>(null);
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [all, setAll] = useState<Counter[]>([]);
  const load = () => { api<DrawerState>('/drawer').then(setD); api<Session[]>('/drawer/history').then(setHist); api<Counter[]>('/drawers').then(setAll); };
  useEffect(load, []);
  if (!d) return null;
  const o = d.open;
  const closed = hist.filter((s) => s.closed_at);
  const month = today().slice(0, 7);
  const monthDiff = closed.filter((s) => iso(new Date(s.closed_at!)).slice(0, 7) === month).reduce((t, s) => t + Number(s.difference), 0);
  const shown = onlyDiff ? closed.filter((s) => Number(s.difference) !== 0) : closed;

  return (
    <>
      <h1>Cash drawer{all.length > 1 && <span className="muted"> · {d.till.name}</span>}</h1>
      <section className={'card drawer-status ' + (o ? 'is-open' : 'is-closed')} aria-live="polite">
        <span className="dot" aria-hidden="true" />
        <div className="grow">
          <h2>{o ? 'Drawer is open' : 'Drawer is closed'}</h2>
          <p className="muted">{o
            ? <>Since {time(o.opened_at)}{o.opened_by && ` by ${o.opened_by}`} · started with {tk(Number(o.open_counted))}</>
            : d.last?.closed_at ? <>Last closed {when(d.last.closed_at)}{d.last.closed_by && ` by ${d.last.closed_by}`} · {tk(d.expected)} left for change</>
              : <>Open it before the first cash sale of the day</>}</p>
        </div>
        {o && <div className="should"><span className="muted">Should be in the drawer</span><b>{tk(d.expected)}</b></div>}
        {o ? <button className="primary big-btn" onClick={() => setDialog('close')}>Close drawer</button>
          : <button className="primary big-btn" onClick={() => setDialog('open')}>Open drawer</button>}
      </section>
      {all.length > 1 && (
        <div className="card">
          <h2>All counters</h2>
          <table className="ledger pl">
            <thead><tr><th>Counter</th><th>Branch</th><th>Drawer</th><th className="r">Should hold</th></tr></thead>
            <tbody>{all.map((c) => (
              <tr key={c.id} className={c.id === d.till.id ? 'sel' : ''}>
                <td>{c.name} <span className="mono muted">{c.code}</span>{c.id === d.till.id && <span className="muted"> · this computer</span>}</td>
                <td>{c.branch}</td>
                <td>{c.opened_at ? <>Open since {time(c.opened_at)}{c.opened_by && <span className="muted"> by {c.opened_by}</span>}</> : <span className="muted">Closed</span>}</td>
                <td className="r">{tk(Number(c.expected))}</td>
              </tr>))}</tbody>
          </table>
          <p className="muted">To move cash between counters, use Money → Transfers.</p>
        </div>
      )}
      {d.stale && o && <div className="err" role="alert">This drawer was opened on {day(o.opened_at)} and never closed. Close it now (count what is in it), then open today's.</div>}

      {o && (
        <div className="card">
          <div className="spread"><h2>Today's cash</h2>
            <div className="row tight"><button onClick={() => setDialog('in')}>+ Cash in</button><button onClick={() => setDialog('out')}>− Cash out</button></div></div>
          <table className="ledger pl drawer-flows"><tbody>
            <tr><td>Started with</td><td className="r">{tk(Number(o.open_counted))}</td></tr>
            {d.flows.filter((f) => f.doc_type !== 'drawer_open').map((f) => (
              <tr key={f.doc_type}><td>{FLOW[f.doc_type] ?? f.doc_type} <span className="muted">· {f.n}</span></td>
                <td className={'r ' + (Number(f.amount) < 0 ? 'bad-text' : 'good-text')}>{Number(f.amount) < 0 ? '− ' : '+ '}{tk(Math.abs(Number(f.amount)))}</td></tr>))}
            {!d.flows.some((f) => f.doc_type !== 'drawer_open') && <tr><td className="muted" colSpan={2}>No cash has moved yet today</td></tr>}
            <tr className="sub"><td><b>Should be in the drawer</b></td><td className="r"><b>{tk(d.expected)}</b></td></tr>
          </tbody></table>
        </div>
      )}

      <div className="card">
        <div className="spread">
          <h2>Past days</h2>
          <div className="row tight">
            {closed.length > 0 && <span className={'muted ' + (monthDiff < 0 ? 'bad-text' : '')}>This month: {monthDiff === 0 ? 'no difference' : `${monthDiff < 0 ? 'short' : 'over'} ${tk(Math.abs(monthDiff))}`}</span>}
            <label className="row tight"><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> Only days with a difference</label>
          </div>
        </div>
        {shown.length === 0 ? <div className="empty">{closed.length ? 'Every day matched' : 'No closed days yet'}</div> : (
          <table className="ledger pl">
            <thead><tr><th>Day</th><th>Opened</th><th>Closed</th><th className="r">Should be</th><th className="r">Counted</th><th className="r">Difference</th><th>Why</th><th /></tr></thead>
            <tbody>{shown.map((s) => {
              const diff = Number(s.difference);
              return (
                <tr key={s.id}>
                  <td>{day(s.opened_at)}<div className="mono muted">{s.cls_no}{all.length > 1 && ` · ${s.till}`}</div></td>
                  <td>{time(s.opened_at)}<div className="muted">{s.opened_by}</div></td>
                  <td>{time(s.closed_at!)}<div className="muted">{s.closed_by}</div></td>
                  <td className="r">{tk(Number(s.expected))}</td>
                  <td className="r">{tk(Number(s.counted))}</td>
                  <td className={'r ' + (diff < 0 ? (-diff >= d.cash_short_flag ? 'bad-text' : 'warn-text') : '')}>{diff === 0 ? 'Matched' : `${diff > 0 ? 'over ' : 'short '}${tk(Math.abs(diff))}`}</td>
                  <td className="muted">{s.reason}</td>
                  <td><button className="link" onClick={() => setZ(s)}>Day report</button></td>
                </tr>);
            })}</tbody>
          </table>
        )}
      </div>

      {dialog === 'open' && <OpenDrawerDialog d={d} onClose={(done) => { setDialog(null); if (done) load(); }} />}
      {dialog === 'close' && <CloseDrawerDialog d={d} onClose={(s) => { setDialog(null); if (s) { setZ(s); load(); askClearHolds(s.holds_waiting ?? 0).catch(() => {}); } }} />}
      {(dialog === 'in' || dialog === 'out') && <CashMove dir={dialog} onPick={(x) => setDialog(x)} onClose={() => setDialog(null)} />}
      {dialog === 'safe-in' && <TransferModal fromCode="1010" toCode={d.till.cash_code} title="Bring cash from the safe" onClose={(done) => { setDialog(null); if (done) load(); }} />}
      {dialog === 'safe-out' && <TransferModal fromCode={d.till.cash_code} toCode="1010" title="Move cash to the safe or bank" onClose={(done) => { setDialog(null); if (done) load(); }} />}
      {z && <DayReport s={z} onClose={() => setZ(null)} />}
    </>
  );
}

// "Cash in" / "Cash out": the usual reasons, each going to the place that books it properly.
function CashMove({ dir, onPick, onClose }: { dir: 'in' | 'out'; onPick: (x: 'safe-in' | 'safe-out') => void; onClose: () => void }) {
  const go = (hash: string) => { location.hash = hash; };
  const opts = dir === 'in'
    ? [{ label: 'Bring change from the safe', hint: 'Cash moves from the safe into the drawer', act: () => onPick('safe-in') },
      { label: 'Owner puts money in', hint: "Recorded as the owner's money", act: () => go('owner') },
      { label: 'Other income in cash', hint: 'Scrap sale, display rent, bank interest…', act: () => go('other-income') }]
    : [{ label: 'Move cash to the safe or bank', hint: 'Keeps less cash at the counter', act: () => onPick('safe-out') },
      { label: 'Pay a small expense', hint: 'Tea, transport, cleaning…', act: () => go('expenses') },
      { label: 'Pay a supplier', hint: 'From Buying → Suppliers & payments', act: () => go('suppliers') },
      { label: 'Owner takes money', hint: "Recorded as the owner's drawings", act: () => go('owner') }];
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 440 }} role="dialog" aria-modal="true" aria-labelledby="cm-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="cm-title">{dir === 'in' ? 'Put cash in the drawer' : 'Take cash out of the drawer'}</h2>
        <div className="choices">{opts.map((x) => (
          <button key={x.label} className="choice" onClick={x.act}><b>{x.label}</b><span className="muted">{x.hint}</span></button>))}</div>
        <div className="row end"><button onClick={onClose}>Go back</button></div>
      </div>
    </div>
  );
}

export function OpenDrawerDialog({ d, onClose }: { d: DrawerState; onClose: (done: boolean) => void }) {
  const [other, setOther] = useState(false);
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const open = async (amount: number, why = '') => {
    setBusy(true); setErr('');
    try { await api('/drawer/open', { counted: amount, reason: why }); onClose(true); }
    catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  const differs = other && counted !== '' && n(counted) !== d.expected;
  return (
    <div className="backdrop" onClick={() => onClose(false)}>
      <div className="modal" style={{ maxWidth: 460 }} role="dialog" aria-modal="true" aria-labelledby="od-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="od-title">Open the drawer</h2>
        <p className="muted">Count the cash in the drawer before the first sale.</p>
        {!other ? (
          <>
            <p className="figure-line">Last night {tk(d.expected)} was left for change. Is that what is there?</p>
            {err && <div className="err" role="alert">{err}</div>}
            <div className="row end">
              <button onClick={() => setOther(true)}>No, it's different</button>
              <button className="primary" autoFocus disabled={busy} onClick={() => open(d.expected)}>Yes, it's {tk(d.expected)}</button>
            </div>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (counted !== '' && (!differs || reason.trim())) open(n(counted), reason.trim()); }}>
            <label className="stack">Cash counted now ({cur()})<input autoFocus className="num" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} /></label>
            {differs && <>
              <p className={n(counted) < d.expected ? 'bad-text' : 'warn-text'}>{n(counted) < d.expected ? 'Short' : 'Over'} {tk(Math.abs(n(counted) - d.expected))} compared with last night</p>
              <label className="stack">What happened?<input value={reason} placeholder="e.g. Owner took 500 for change" onChange={(e) => setReason(e.target.value)} /></label>
            </>}
            {err && <div className="err" role="alert">{err}</div>}
            <div className="row end">
              <button type="button" onClick={() => onClose(false)}>Go back</button>
              <button className="primary" disabled={busy || counted === '' || (differs && !reason.trim())}>Open drawer</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function CloseDrawerDialog({ d, onClose }: { d: DrawerState; onClose: (s: Session | null) => void }) {
  const NOTES = notesOf(d);
  const [step, setStep] = useState<1 | 2>(1);
  const [byNotes, setByNotes] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [total, setTotal] = useState('');
  const [reason, setReason] = useState('');
  const [left, setLeft] = useState(String(Number(d.drawer_float)));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [unpaid, setUnpaid] = useState<Unpaid[]>(d.unpaid ?? []);
  const fromNotes = NOTES.reduce((t, x) => t + Math.round(x * 100) * n(notes[String(x)]), 0) / 100;
  const counted = byNotes ? fromNotes : n(total);
  const entered = byNotes ? Object.values(notes).some((v) => v !== '') : total !== '';
  const diff = Math.round((counted - d.expected) * 100) / 100;
  const keep = Math.min(n(left), counted);
  const close = async () => {
    setBusy(true); setErr('');
    try {
      const send = (unpaid_ok = false) => api<Session>('/drawer/close', {
        counted, left_float: keep, reason: reason.trim(), unpaid_ok,
        notes: byNotes ? Object.fromEntries(NOTES.filter((x) => n(notes[String(x)])).map((x) => [String(x), n(notes[String(x)])])) : {},
      });
      try { onClose(await send()); } catch (e) {
        const x = e as ApiError & { data?: { unpaid?: boolean; block?: boolean } };
        if (!x.data?.unpaid || x.data.block || !(await ask(`${x.message} It is kept in Approvals at the till.`, { ok: 'Close anyway' }))) throw e;
        onClose(await send(true));
      }
    } catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  return (
    <div className="backdrop" onClick={() => onClose(null)}>
      <div className="modal" style={{ maxWidth: 520 }} role="dialog" aria-modal="true" aria-labelledby="cd-title" onClick={(e) => e.stopPropagation()}>
        <div className="spread"><h2 id="cd-title">Close the drawer</h2><span className="muted">Step {step} of 2</span></div>
        <ClosingStartsPrices tillId={tillId.get() || String(d.till?.id ?? '')} />
        {unpaid.length > 0 && <div className="unpaid-box" role="region" aria-label="Unpaid bills">
          <div className="spread"><b>{unpaid.length} unpaid bill{unpaid.length > 1 ? 's' : ''} at this counter</b>
            <span className="muted">{d.unpaid_rule === 'block' ? 'Charge or cancel them first' : 'Charge or cancel them, or close anyway'}</span></div>
          {unpaid.map((h) => (
            <div key={h.id} className="spread unpaid-row">
              <span><span className="mono">{h.hold_no}</span>{h.label && ` · ${h.label}`}<div className="muted">{h.items} item{h.items > 1 ? 's' : ''} · held {new Date(h.held_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}{h.held_by && ` by ${h.held_by}`}</div></span>
              <span className="row tight"><b>{tk(Number(h.total))}</b>
                <button type="button" className="link" data-tip="Go to the till; recall it from Held bills" onClick={() => { location.hash = 'pos'; }}>Charge</button>
                <button type="button" className="link danger" data-tip="Recorded with your name and the reason" onClick={async () => {
                  const why = await askText(`Cancel held bill ${h.hold_no}? Reason`, '', { ok: 'Cancel bill', placeholder: 'e.g. Customer left' });
                  if (why === null) return;
                  try { if (await withPin((approval) => api(`/holds/${h.id}/delete`, { reason: why, approval }))) setUnpaid(unpaid.filter((u) => u.id !== h.id)); }
                  catch (e) { setErr((e as Error).message); }
                }}>Cancel</button></span>
            </div>))}
        </div>}
        {step === 1 ? (
          <form onSubmit={(e) => { e.preventDefault(); if (entered && (diff >= 0 || reason.trim())) setStep(2); }}>
            <p className="muted">Count all the cash in the drawer. Should be: <b>{tk(d.expected)}</b></p>
            <div className="seg" role="radiogroup" aria-label="How to count">
              <button type="button" role="radio" aria-checked={!byNotes} className={!byNotes ? 'on' : ''} onClick={() => setByNotes(false)}>Type the total</button>
              <button type="button" role="radio" aria-checked={byNotes} className={byNotes ? 'on' : ''} onClick={() => setByNotes(true)}>Count notes and coins</button>
            </div>
            {!byNotes ? (
              <label className="stack">Total counted ({cur()})<input autoFocus className="num" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} /></label>
            ) : (
              <table className="notes"><tbody>{NOTES.map((x) => (
                <tr key={x}><td>{tk(x)}</td><td>×</td>
                  <td><input inputMode="numeric" aria-label={`How many ${tk(x)}`} value={notes[String(x)] ?? ''} placeholder="0"
                    onChange={(e) => setNotes({ ...notes, [String(x)]: e.target.value.replace(/\D/g, '') })} /></td>
                  <td className="r">{n(notes[String(x)]) ? tk(Math.round(x * 100) * n(notes[String(x)]) / 100) : ''}</td></tr>))}</tbody></table>
            )}
            {entered && (
              <div className={'count-result ' + (diff < 0 ? 'short' : diff > 0 ? 'over' : 'match')} role="status">
                <span>Counted {tk(counted)}</span>
                <b>{diff === 0 ? 'Matches exactly' : diff < 0 ? `Short ${tk(-diff)}` : `Over ${tk(diff)}`}</b>
              </div>
            )}
            {entered && diff !== 0 && <label className="stack">What happened?{diff < 0 && ' (needed when short)'}
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={diff < 0 ? 'e.g. Gave too much change' : 'e.g. Customer left the change'} /></label>}
            <div className="row end">
              <button type="button" onClick={() => onClose(null)}>Go back</button>
              <button className="primary" disabled={!entered || (diff < 0 && !reason.trim())}>Next</button>
            </div>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); close(); }}>
            <p className="muted">Counted {tk(counted)}{diff !== 0 && ` (${diff < 0 ? 'short' : 'over'} ${tk(Math.abs(diff))})`}.</p>
            <label className="stack">Leave in the drawer for tomorrow's change ({cur()})
              <input autoFocus className="num" inputMode="decimal" value={left} onChange={(e) => setLeft(e.target.value)} /></label>
            <div className="split-line"><span>Stays in the drawer</span><b>{tk(keep)}</b></div>
            <div className="split-line"><span>Goes to the safe</span><b>{tk(Math.max(0, counted - keep))}</b></div>
            {n(left) > counted && <p className="warn-text">Only {tk(counted)} was counted, so that is all that can stay.</p>}
            {err && <div className="err" role="alert">{err}</div>}
            <div className="row end">
              <button type="button" onClick={() => setStep(1)}>Back</button>
              <button className="primary" disabled={busy}>{busy ? 'Closing…' : 'Close drawer'}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function DayReport({ s, onClose }: { s: Session; onClose: () => void }) {
  const diff = Number(s.counted) - Number(s.expected);
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal receipt-like" style={{ maxWidth: 420 }} role="dialog" aria-modal="true" aria-labelledby="z-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="z-title">Day report · {day(s.opened_at)}</h2>
        <p className="mono muted">{s.cls_no}</p>
        <table className="ledger pl"><tbody>
          <tr><td>Opened</td><td className="r">{when(s.opened_at)}{s.opened_by && ` · ${s.opened_by}`}</td></tr>
          <tr><td>Closed</td><td className="r">{s.closed_at && when(s.closed_at)}{s.closed_by && ` · ${s.closed_by}`}</td></tr>
          <tr><td>Started with</td><td className="r">{tk(Number(s.open_counted))}</td></tr>
          <tr><td>Should have been</td><td className="r">{tk(Number(s.expected))}</td></tr>
          <tr><td>Counted</td><td className="r">{tk(Number(s.counted))}</td></tr>
          <tr className="sub"><td>{diff < 0 ? 'Short' : diff > 0 ? 'Over' : 'Difference'}</td><td className={'r ' + (diff < 0 ? 'bad-text' : '')}>{diff === 0 ? 'None' : tk(Math.abs(diff))}</td></tr>
          {s.reason && <tr><td>Why</td><td className="r">{s.reason}</td></tr>}
          <tr><td>Left for tomorrow</td><td className="r">{tk(Number(s.left_float))}</td></tr>
          <tr><td>To the safe</td><td className="r">{tk(Number(s.to_safe))}</td></tr>
        </tbody></table>
        {s.notes && Object.keys(s.notes).length > 0 && <p className="muted">Counted: {Object.entries(s.notes).sort((a, b) => Number(b[0]) - Number(a[0])).map(([k, v]) => `${v} × ${tk(Number(k))}`).join(', ')}</p>}
        <div className="row end no-print"><button onClick={() => print()}>Print</button><button className="primary" onClick={onClose}>Done</button></div>
      </div>
    </div>
  );
}

// The till's top bar: drawer open or closed at a glance; opens it in one click when closed.
export function DrawerPill() {
  const [d, setD] = useState<DrawerState | null>(null);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    const load = () => api<DrawerState>('/drawer').then(setD).catch(() => {});
    load();
    const t = setInterval(load, 20_000);
    addEventListener('focus', load);
    return () => { clearInterval(t); removeEventListener('focus', load); };
  }, []);
  if (!d) return null;
  return (
    <>
      {d.open
        ? <button className="drawer-pill is-open" onClick={() => { location.hash = 'cash'; }} title="Open the Cash drawer page">
          <span className="dot" aria-hidden="true" />Drawer open · {tk(d.expected)}</button>
        : <button className="drawer-pill is-closed" onClick={() => setOpening(true)}>
          <span className="dot" aria-hidden="true" />Drawer closed · <b>Open</b></button>}
      {opening && <OpenDrawerDialog d={d} onClose={(done) => { setOpening(false); if (done) api<DrawerState>('/drawer').then(setD); }} />}
    </>
  );
}

// "This computer is…": which counter this browser sells at. Shown only when the shop has more than one counter.
export function TillPicker() {
  const [tills, setTills] = useState<{ id: number; name: string; branch_name: string; is_active: boolean }[]>([]);
  useEffect(() => {
    api<{ tills: { id: number; name: string; branch_id: number; is_active: boolean }[]; branches: { id: number; name: string }[] }>('/structure').then((s) => {
      const open = s.tills.filter((t) => t.is_active).map((t) => ({ ...t, branch_name: s.branches.find((b) => b.id === t.branch_id)?.name ?? '' }));
      // The counter this computer was set to was closed: forget it, so the first counter takes over.
      if (tillId.get() && !open.some((t) => String(t.id) === tillId.get())) { tillId.set(''); location.reload(); }
      setTills(open);
    }).catch(() => {});
  }, []);
  if (tills.length < 2) return null;
  const many = new Set(tills.map((t) => t.branch_name)).size > 1;
  return (
    <label className="row tight">This computer is
      <select value={tillId.get() || String(tills[0].id)} onChange={(e) => { tillId.set(e.target.value); location.reload(); }}>
        {tills.map((t) => <option key={t.id} value={t.id}>{many ? `${t.branch_name} · ` : ''}{t.name}</option>)}
      </select>
    </label>
  );
}
