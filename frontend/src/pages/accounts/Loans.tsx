// Loans the shop owes back, and income from outside sales (bank interest, scrap and cartons, supplier bonus).
import { ask, askText } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, day, tk, type Account, cur, today } from '../../app/api';

type Move = { id: number; move_no: string; kind: 'in' | 'repay'; principal: string; interest: string; account: string; note: string; created_at: string; voided_at: string | null };
type Loan = { id: number; lender: string; phone: string; note: string; borrowed: string; repaid: string; interest: string; owed: number; moves: Move[] };
const num = (s: string) => Number(s) || 0;

function useMoneyAccounts() {
  const [list, setList] = useState<Account[]>([]);
  const load = () => api<Account[]>('/accounts?kind=money').then((a) => setList(a.filter((x) => x.is_active)));
  useEffect(() => { load(); }, []);
  return { list, load };
}
const AccountSelect = ({ list, value, onChange, label }: { list: Account[]; value: number; onChange: (id: number) => void; label: string }) => (
  <label className="stack">{label}<select value={value} onChange={(e) => onChange(Number(e.target.value))}>
    {list.map((a) => <option key={a.id} value={a.id}>{a.name} ({tk(Number(a.balance))})</option>)}</select></label>
);

export function Loans() {
  const money = useMoneyAccounts();
  const [loans, setLoans] = useState<Loan[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [f, setF] = useState({ lender: '', phone: '', amount: '', account_id: 0, note: '' });
  const [r, setR] = useState({ kind: 'repay' as 'in' | 'repay', principal: '', interest: '', account_id: 0, note: '' });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = () => api<Loan[]>('/loans').then(setLoans);
  useEffect(() => { load(); }, []);
  useEffect(() => {
    const bank = money.list.find((a) => a.money_type === 'bank')?.id ?? money.list[0]?.id ?? 0;
    if (!f.account_id && bank) setF((x) => ({ ...x, account_id: bank }));
    if (!r.account_id && bank) setR((x) => ({ ...x, account_id: bank }));
  }, [money.list]);
  const done = (ok: string) => { setMsg({ ok }); load(); money.load(); };
  const fail = (e: unknown) => setMsg({ err: (e as Error).message });
  const owedAll = loans.reduce((t, l) => t + l.owed, 0);
  const sel = loans.find((l) => l.id === open);
  const newWhy = f.lender.trim().length < 2 ? 'Who lent the money?' : num(f.amount) <= 0 ? 'Enter the amount' : '';
  const moveWhy = num(r.principal) + num(r.interest) <= 0 ? 'Enter the amount' : sel && r.kind === 'repay' && num(r.principal) > sel.owed ? `Only ${tk(sel.owed)} is still owed` : '';

  return (
    <>
      <div className="spread page-head"><h1>Loans</h1><span className="muted">Still owed <b>{tk(owedAll)}</b></span></div>
      <p className="muted" style={{ marginTop: -8 }}>Money the shop borrowed from a bank, relative or friend. It must be paid back, so it is not your capital and not income. Only the interest is an expense.</p>
      <div className="cols">
        <div className="card flush">
          <table>
            <thead><tr><th>Lender</th><th className="r">Borrowed</th><th className="r">Repaid</th><th className="r">Interest paid</th><th className="r">Still owed</th></tr></thead>
            <tbody>{loans.map((l) => (
              <tr key={l.id} className={'click' + (open === l.id ? ' picked' : '')} onClick={() => setOpen(open === l.id ? null : l.id)}>
                <td><b>{l.lender}</b><div className="muted">{l.phone}{l.note && ` · ${l.note}`}</div></td>
                <td className="r">{tk(num(l.borrowed))}</td><td className="r">{num(l.repaid) ? tk(num(l.repaid)) : '—'}</td>
                <td className="r">{num(l.interest) ? tk(num(l.interest)) : '—'}</td>
                <td className="r">{l.owed ? <b>{tk(l.owed)}</b> : <span className="good-text">Paid off</span>}</td>
              </tr>))}</tbody>
          </table>
          {loans.length === 0 && <div className="empty"><b>No loans</b><span className="muted">Borrowed money? Add it on the right, not under Owner in / out</span></div>}
          {sel && <div className="pad">
            <h2>{sel.lender}: history</h2>
            {sel.moves.map((m) => (
              <div key={m.id} className={'spread list-row' + (m.voided_at ? ' void' : '')}>
                <span><span className="mono">{m.move_no}</span> · {day(m.created_at)} · {m.kind === 'in' ? 'Borrowed' : 'Repaid'}
                  <div className="muted">{m.account}{num(m.interest) > 0 && ` · interest ${tk(num(m.interest))}`}{m.note && ` · ${m.note}`}{m.voided_at && ' · cancelled'}</div></span>
                <span className="row tight"><b>{tk(num(m.principal) + num(m.interest))}</b>
                  {!m.voided_at && <button className="link" onClick={async () => {
                    if (!await ask(`Cancel ${m.move_no}?`)) return;
                    try { await api(`/loan-moves/${m.id}/void`, {}); done(`${m.move_no} cancelled`); } catch (e) { fail(e); }
                  }}>Cancel</button>}</span>
              </div>))}
          </div>}
        </div>

        <div>
          {msg.ok && <div className="ok">{msg.ok}</div>}{msg.err && <div className="err" role="alert">{msg.err}</div>}
          {sel ? <div className="card">
            <h2>{sel.lender}</h2>
            <div className="row tight" role="tablist">
              {(['repay', 'in'] as const).map((k) => <button key={k} role="tab" aria-selected={r.kind === k} className={'grow ' + (r.kind === k ? 'primary' : '')}
                onClick={() => setR({ ...r, kind: k, interest: '' })}>{k === 'repay' ? 'Pay back' : 'Borrow more'}</button>)}
            </div>
            <div className="pair">
              <label className="stack">{r.kind === 'repay' ? `Loan part (${cur()})` : `Amount (${cur()})`}<input className="num" inputMode="decimal" value={r.principal} onChange={(e) => setR({ ...r, principal: e.target.value })} /></label>
              {r.kind === 'repay' && <label className="stack">Interest ({cur()})<input className="num" inputMode="decimal" value={r.interest} placeholder="0" onChange={(e) => setR({ ...r, interest: e.target.value })} /></label>}
            </div>
            <AccountSelect list={money.list} value={r.account_id} onChange={(v) => setR({ ...r, account_id: v })} label={r.kind === 'repay' ? 'Paid from' : 'Received in'} />
            <label className="stack">Note<input value={r.note} maxLength={200} onChange={(e) => setR({ ...r, note: e.target.value })} /></label>
            {r.kind === 'repay' && num(r.principal) + num(r.interest) > 0 && <p className="muted">Total paid {tk(num(r.principal) + num(r.interest))}. Only the interest counts as an expense.</p>}
            <button className="primary big" disabled={!!moveWhy} onClick={async () => {
              setMsg({});
              try { const m = await api<Move>(`/loans/${sel.id}/moves`, { kind: r.kind, principal: num(r.principal), interest: num(r.interest), account_id: r.account_id, note: r.note });
                setR({ ...r, principal: '', interest: '', note: '' }); done(`Saved ${m.move_no}`); } catch (e) { fail(e); }
            }}>Save</button>
            {moveWhy && <div className="muted">{moveWhy}</div>}
            <button className="link" onClick={() => setOpen(null)}>New loan instead</button>
          </div> : <div className="card">
            <h2>New loan</h2>
            <label className="stack">Lender<input value={f.lender} maxLength={100} placeholder="e.g. Sonali Bank, Brother (Rafiq)" onChange={(e) => setF({ ...f, lender: e.target.value })} /></label>
            <div className="pair">
              <label className="stack">Amount received ({cur()})<input className="num" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
              <label className="stack">Phone<input value={f.phone} maxLength={30} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
            </div>
            <AccountSelect list={money.list} value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} label="Received in" />
            <label className="stack">Note<input value={f.note} maxLength={200} placeholder="e.g. 12% a year, repay in 12 months" onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
            <button className="primary big" disabled={!!newWhy} onClick={async () => {
              setMsg({});
              try { const l = await api<{ id: number; move: Move }>('/loans', { ...f, amount: num(f.amount) });
                setF({ ...f, lender: '', phone: '', amount: '', note: '' }); done(`Saved ${l.move.move_no}`); setOpen(l.id); } catch (e) { fail(e); }
            }}>Save loan</button>
            {newWhy && <div className="muted">{newWhy}</div>}
            {loans.length > 0 && <p className="muted">To pay back or borrow more, click a loan on the left.</p>}
          </div>}
        </div>
      </div>
    </>
  );
}

type Income = { id: number; inc_no: string; category: string; account: string; amount: string; payer: string; note: string; created_at: string; voided_at: string | null };

export function OtherIncome() {
  const money = useMoneyAccounts();
  const [cats, setCats] = useState<Account[]>([]);
  const [list, setList] = useState<Income[]>([]);
  const [f, setF] = useState({ category_id: 0, account_id: 0, amount: '', payer: '', note: '' });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = () => api<Income[]>('/other-income').then(setList);
  const loadCats = () => api<Account[]>('/accounts?kind=income').then((c) => { const a = c.filter((x) => x.is_active); setCats(a); setF((x) => ({ ...x, category_id: x.category_id || a[0]?.id || 0 })); });
  useEffect(() => { load(); loadCats(); }, []);
  useEffect(() => { if (!f.account_id && money.list.length) setF((x) => ({ ...x, account_id: money.list[0].id })); }, [money.list]);
  const month = today().slice(0, 7);
  const thisMonth = list.filter((i) => !i.voided_at && i.created_at.slice(0, 7) === month).reduce((t, i) => t + num(i.amount), 0);
  const why = !f.category_id ? 'Choose what it is for' : num(f.amount) <= 0 ? 'Enter the amount' : '';

  return (
    <>
      <div className="spread page-head"><h1>Other income</h1><span className="muted">This month <b>{tk(thisMonth)}</b></span></div>
      <p className="muted" style={{ marginTop: -8 }}>Money the shop earns outside sales: bank interest, selling scrap or empty cartons, a supplier's bonus or commission. It adds to profit.</p>
      <div className="cols">
        <div className="card flush">
          <table>
            <thead><tr><th>Number</th><th>Date</th><th>What</th><th>Into</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>{list.map((i) => (
              <tr key={i.id} className={i.voided_at ? 'void' : ''}>
                <td className="mono">{i.inc_no}</td><td>{day(i.created_at)}</td>
                <td>{i.category}<div className="muted">{[i.payer, i.note].filter(Boolean).join(' · ')}</div></td>
                <td>{i.account}</td><td className="r">{tk(num(i.amount))}</td>
                <td>{!i.voided_at && <button className="link" onClick={async () => {
                  if (!await ask(`Cancel ${i.inc_no}?`)) return;
                  try { await api(`/other-income/${i.id}/void`, {}); load(); money.load(); } catch (e) { setMsg({ err: (e as Error).message }); }
                }}>Cancel</button>}</td>
              </tr>))}</tbody>
          </table>
          {list.length === 0 && <div className="empty"><b>Nothing yet</b><span className="muted">Record bank interest when it shows on the statement</span></div>}
        </div>
        <div className="card">
          <h2>Record income</h2>
          <label className="stack">What for<select value={f.category_id} onChange={(e) => setF({ ...f, category_id: Number(e.target.value) })}>
            {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <button className="link" style={{ marginBottom: 12 }} onClick={async () => {
            const name = await askText('Name of the new kind of income (e.g. "Display rent from Unilever"):');
            if (!name?.trim()) return;
            try { const a = await api<Account>('/accounts', { name, kind: 'income' }); await loadCats(); setF((x) => ({ ...x, category_id: a.id })); } catch (e) { setMsg({ err: (e as Error).message }); }
          }}>+ New kind of income</button>
          <div className="pair">
            <label className="stack">Amount ({cur()})<input className="num" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
            <AccountSelect list={money.list} value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} label="Received in" />
          </div>
          <label className="stack">From whom<input value={f.payer} maxLength={100} placeholder="e.g. Bank, scrap buyer" onChange={(e) => setF({ ...f, payer: e.target.value })} /></label>
          <label className="stack">Note<input value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          {msg.ok && <div className="ok">{msg.ok}</div>}{msg.err && <div className="err" role="alert">{msg.err}</div>}
          <button className="primary big" disabled={!!why} onClick={async () => {
            setMsg({});
            try { const x = await api<Income>('/other-income', { ...f, amount: num(f.amount) }); setMsg({ ok: `Saved ${x.inc_no}` }); setF({ ...f, amount: '', payer: '', note: '' }); load(); money.load(); }
            catch (e) { setMsg({ err: (e as Error).message }); }
          }}>Save</button>
          {why && <div className="muted">{why}</div>}
        </div>
      </div>
    </>
  );
}
