// Money: today's cash, expenses, accounts, owner's money, profit & loss, opening balances.
import { ask, askText, managerPin, tell } from '../../components/Dialog';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Cheques, Reconcile } from './Reconcile';
import { api, ApiError, day, today, tk, type Account, type Customer, type Settings, type Variant, cur } from '../../app/api';

const FLOW: Record<string, string> = {
  sale: 'Cash sales', return: 'Cash refunds', customer_receipt: 'Customer credit payments', payment_miss: 'Payments not received', expense: 'Expenses paid', expense_pay: 'Expenses paid',
  transfer: 'Moved to / from safe or bank', supplier_payment: 'Paid to suppliers', supplier_refund: 'Refunds from suppliers', owner: "Owner's money", opening: 'Opening balance',
};
const n = (s: string) => Number(s) || 0;
const useMoney = () => {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const load = () => api<Account[]>('/accounts?kind=money').then(setAccounts);
  useEffect(() => { load(); }, []);
  return { accounts, active: accounts.filter((a) => a.is_active), reload: load };
};
const Msg = ({ m }: { m: { ok?: string; err?: string } }) => <>{m.ok && <div className="ok">{m.ok}</div>}{m.err && <div className="err">{m.err}</div>}</>;

// ---------- Transfers ----------
export function TransferModal({ fromCode, toCode, title = 'Move money', onClose }: { fromCode?: string; toCode?: string; title?: string; onClose: (done: boolean) => void }) {
  const { active } = useMoney();
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(0);
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!active.length) return;
    setFrom((f) => f || (active.find((a) => a.code === fromCode)?.id ?? active[0].id));
    setTo((t) => t || (active.find((a) => a.code === toCode)?.id ?? active[1]?.id ?? 0));
  }, [active]);
  const src = active.find((a) => a.id === from);
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 480 }} role="dialog" aria-labelledby="tr-title">
      <h2 id="tr-title">{title}</h2>
      <div className="pair">
        <label className="stack">From<select value={from} onChange={(e) => setFrom(Number(e.target.value))}>{active.map((a) => <option key={a.id} value={a.id}>{a.name} ({tk(Number(a.balance))})</option>)}</select></label>
        <label className="stack">To<select value={to} onChange={(e) => setTo(Number(e.target.value))}>{active.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="stack">Amount ({cur()})<input autoFocus className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label className="stack">Fee taken ({cur()})<input className="num" inputMode="decimal" value={fee} placeholder="0" onChange={(e) => setFee(e.target.value)} /></label>
      </div>
      <label className="stack">Note<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Card settlement, deposit slip 4471" /></label>
      {n(fee) > 0 && <p className="muted">{tk(n(amount) - n(fee))} arrives; {tk(n(fee))} is booked as a fee.</p>}
      {src?.money_type === 'cash' && n(amount) > Number(src.balance) && <div className="err">{src.name} holds only {tk(Number(src.balance))}</div>}
      {err && <div className="err">{err}</div>}
      <div className="row end">
        <button onClick={() => onClose(false)}>Cancel</button>
        <button className="primary" disabled={!from || !to || from === to || n(amount) <= 0} onClick={async () => {
          try { await api('/transfers', { from_id: from, to_id: to, amount: n(amount), fee: n(fee), note }); onClose(true); } catch (e) { setErr((e as Error).message); }
        }}>Save</button>
      </div>
      {from === to && from > 0 && <div className="muted">Choose two different accounts</div>}
    </div></div>
  );
}

// ---------- Accounts ----------
const KIND: Record<string, string> = { cash: 'Cash', bank: 'Bank', mobile: 'Mobile wallet', card: 'Card machine' };

export function Accounts({ sub }: { sub: string }) {
  const { accounts, reload } = useMoney();
  const [move, setMove] = useState(false);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState('');
  const [transfers, setTransfers] = useState<{ id: number; trf_no: string; from_name: string; to_name: string; amount: number; fee: number; note: string; created_at: string; voided_at: string | null }[]>([]);
  const loadT = () => api<typeof transfers>('/transfers').then(setTransfers);
  useEffect(() => { loadT(); }, []);
  if (sub === 'cheques') return <Cheques />;
  if (sub.endsWith('/match')) return <Reconcile id={Number(sub.split('/')[0])} />;
  const open = Number(sub) || 0;
  if (open) return <AccountStatement id={open} />;
  const live = accounts.filter((a) => a.is_active), archived = accounts.filter((a) => !a.is_active);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); reload(); } catch (e) { tell((e as Error).message); } };
  const row = (a: Account) => {
    const builtin = !!a.pay_method || a.code === '1000';
    const tip = builtin ? 'A built-in account, it always stays' : a.methods ? `${a.methods} pays into it. Switch that method off first` : Number(a.balance) ? 'Move its money out first' : 'Hide it from the till and forms. History stays in reports';
    return (
      <tr key={a.id} className={'click' + (a.is_active ? '' : ' void')} onClick={() => { location.hash = `accounts/${a.id}`; }}>
        <td><b>{a.name}</b></td><td>{KIND[a.money_type!]}</td><td className="muted">{a.methods || (a.pay_method ? (a.pay_method === 'Mobile' ? 'Mobile wallet' : a.pay_method) : '')}</td>
        <td className={'r ' + (Number(a.balance) < 0 ? 'bad-text' : '')}><b>{tk(Number(a.balance))}</b></td>
        <td className="r" onClick={(e) => e.stopPropagation()}>{!builtin && <span className="row tight" style={{ justifyContent: 'flex-end' }}>
          {a.is_active
            ? <span data-tip={tip}><button className="link" disabled={!!a.methods || !!Number(a.balance)} onClick={() => act(() => api(`/accounts/${a.id}`, { is_active: false }))}>Archive</button></span>
            : <button className="link" onClick={() => act(() => api(`/accounts/${a.id}`, { is_active: true }))}>Restore</button>}
          {a.unused && !a.methods && <button className="link bad-text" data-tip="Never used, so it can be deleted for good" onClick={async () => { if (await ask(`Delete ${a.name}? This cannot be undone.`, { ok: 'Delete', danger: true })) act(() => api(`/accounts/${a.id}/delete`, {})); }}>Delete</button>}
        </span>}</td>
      </tr>);
  };
  const total = live.reduce((t, a) => t + Number(a.balance), 0);
  return (
    <>
      <div className="spread page-head"><h1>Bank &amp; wallets</h1>
        <div className="row tight"><button onClick={() => { location.hash = 'accounts/cheques'; }}>Cheques</button><button onClick={() => setAdding(true)}>+ Add account</button><button className="primary" onClick={() => setMove(true)}>Move money</button></div></div>
      <div className="card flush">
        <table>
          <thead><tr><th>Account</th><th>Kind</th><th>Till payments</th><th className="r">Balance</th><th /></tr></thead>
          <tbody>{live.map(row)}
            <tr className="sub"><td colSpan={3}><b>All money</b></td><td className="r"><b>{tk(total)}</b></td><td /></tr>
          </tbody>
        </table>
        {added && <div className="muted" style={{ padding: 12 }}>{added} added. To take payments into it at the till, <a href="#payment-methods">add a payment method</a></div>}
      </div>
      {archived.length > 0 && <details className="card"><summary>Archived ({archived.length})</summary>
        <table><tbody>{archived.map(row)}</tbody></table></details>}
      <div className="card">
        <h2>Money moved between accounts</h2>
        <table>
          <thead><tr><th>Number</th><th>Date</th><th>From → To</th><th className="r">Amount</th><th className="r">Fee</th><th>Note</th><th /></tr></thead>
          <tbody>{transfers.map((t) => (
            <tr key={t.id} className={t.voided_at ? 'void' : ''}>
              <td className="mono">{t.trf_no}</td><td>{day(t.created_at)}</td><td>{t.from_name} → {t.to_name}</td>
              <td className="r">{tk(Number(t.amount))}</td><td className="r">{Number(t.fee) ? tk(Number(t.fee)) : ''}</td><td className="muted">{t.note}</td>
              <td>{!t.voided_at && <button className="link" onClick={async () => { if (!await ask(`Cancel ${t.trf_no}?`)) return; try { await api(`/transfers/${t.id}/void`, {}); loadT(); reload(); } catch (e) { tell((e as Error).message); } }}>Cancel</button>}</td>
            </tr>))}</tbody>
        </table>
        {transfers.length === 0 && <div className="empty">No transfers yet</div>}
      </div>
      {move && <TransferModal onClose={(d) => { setMove(false); if (d) { reload(); loadT(); } }} />}
      {adding && <AddAccount onClose={(d) => { setAdding(false); if (d) { reload(); if (typeof d === 'string') setAdded(d); } }} />}
    </>
  );
}

function AddAccount({ onClose, expense }: { onClose: (done: boolean | string) => void; expense?: boolean }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState(expense ? 'expense' : 'bank');
  const [err, setErr] = useState('');
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 420 }} role="dialog" aria-labelledby="aa-title">
      <h2 id="aa-title">{expense ? 'New expense category' : 'New account'}</h2>
      <label className="stack">Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={expense ? 'e.g. Security guard' : 'e.g. Dutch-Bangla Bank'} /></label>
      {!expense && <label className="stack">Kind<select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
      {err && <div className="err">{err}</div>}
      <div className="row end"><button onClick={() => onClose(false)}>Cancel</button>
        <button className="primary" disabled={!name.trim()} onClick={async () => { try { await api('/accounts', { name, kind }); onClose(kind === 'cash' || expense ? true : name.trim()); } catch (e) { setErr((e as Error).message); } }}>Add</button></div>
    </div></div>
  );
}

const DOCNAME: Record<string, string> = { ...FLOW, sale: 'Sale', return: 'Customer return', receipt: 'Goods received', supplier_bill: 'Supplier bill', supplier_return: 'Return to supplier',
  adjustment: 'Stock adjustment', expense: 'Expense', expense_pay: 'Expense paid', drawer_open: 'Drawer opened', drawer_close: 'Drawer closed', transfer: 'Transfer', customer_receipt: 'Customer payment', payment_miss: 'Payment not received' };

function AccountStatement({ id }: { id: number }) {
  const [from, setFrom] = useState(today().slice(0, 8) + '01');
  const [to, setTo] = useState(today());
  const [s, setS] = useState<{ account: Account; opening: number; lines: { entry_id: number; entry_date: string; doc_type: string; doc_no: string; memo: string; reversal: boolean; debit: number; credit: number; balance: number }[] } | null>(null);
  useEffect(() => { api<NonNullable<typeof s>>(`/accounts/${id}/statement?from=${from}&to=${to}`).then(setS); }, [id, from, to]);
  if (!s) return null;
  return (
    <>
      <div className="spread page-head no-print"><h1>{s.account.name}</h1>
        <div className="row tight">{s.account.money_type !== 'cash' && <button className="primary" onClick={() => { location.hash = `accounts/${id}/match`; }}>Match statement</button>}<button className="link" onClick={() => { location.hash = 'accounts'; }}>Back to cash &amp; bank</button><button onClick={() => print()}>Print</button></div></div>
      <div className="card">
        <div className="row no-print">
          <label className="stack">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="stack">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <span className="grow" /><div className="r"><div className="muted">Balance now</div><div className="figure">{tk(Number(s.account.balance))}</div></div>
        </div>
        <table className="ledger pl">
          <thead><tr><th>Date</th><th>What</th><th>Number</th><th className="r">In</th><th className="r">Out</th><th className="r">Balance</th></tr></thead>
          <tbody>
            <tr><td colSpan={5} className="muted">Balance on {day(from)}</td><td className="r">{tk(Number(s.opening))}</td></tr>
            {s.lines.map((l, i) => (
              <tr key={i} className={l.reversal ? 'void' : ''}>
                <td>{day(l.entry_date)}</td><td>{l.reversal ? 'Cancelled: ' : ''}{DOCNAME[l.doc_type] ?? l.doc_type}<div className="muted">{l.memo}</div></td>
                <td className="mono">{l.doc_no}</td>
                <td className="r">{Number(l.debit) ? tk(Number(l.debit)) : ''}</td><td className="r">{Number(l.credit) ? tk(Number(l.credit)) : ''}</td>
                <td className="r">{tk(l.balance)}</td>
              </tr>))}
          </tbody>
        </table>
        {s.lines.length === 0 && <div className="empty">Nothing in these dates</div>}
      </div>
    </>
  );
}

// ---------- Expenses ----------
type Expense = { branch?: string | null; id: number; exp_no: string; expense_date: string; category: string; amount: number; advance: number; paid_from: string | null; paid_account_id: number | null;
  paid_at: string | null; payee: string; note: string; receipt_ref: string; voided_at: string | null; void_reason: string; prepared_by: string; department?: string | null };
type Recurring = { id: number; category: string; amount: number; payee: string; day_of_month: number; is_active: boolean };

export function Expenses() {
  const { active, reload } = useMoney();
  const [cats, setCats] = useState<Account[]>([]);
  const [month, setMonth] = useState(today().slice(0, 7));
  const [list, setList] = useState<Expense[]>([]);
  const [rec, setRec] = useState<Recurring[]>([]);
  const [paying, setPaying] = useState<Expense | null>(null);
  const [newCat, setNewCat] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [f, setF] = useState({ expense_date: today(), category_id: 0, amount: '', advance: '', paid_from_id: 0, payee: '', note: '', receipt_ref: '', dept_id: 0 });
  const [depts, setDepts] = useState<{ id: number; name: string; is_active: boolean }[]>([]);
  const [repeat, setRepeat] = useState(false);
  // Which branch's profit the expense counts in. '0' = head office (the company itself).
  const [branches, setBranches] = useState<{ id: number; name: string; is_active: boolean }[]>([]);
  const [br, setBr] = useState('');
  useEffect(() => {
    api<{ branches: { id: number; name: string; is_active: boolean }[] }>('/structure').then((s) => setBranches(s.branches.filter((b) => b.is_active))).catch(() => {});
    api<{ branch_id: number }>('/till').then((t) => setBr((b) => b || String(t.branch_id))).catch(() => {});
  }, []);
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
  const load = () => {
    api<Expense[]>(`/expenses?from=${month}-01&to=${month}-${last}`).then(setList);
    api<Recurring[]>('/recurring-expenses').then(setRec);
    api<Account[]>('/accounts?kind=category').then((c) => setCats(c.filter((x) => x.is_active)));
    api<typeof depts>('/departments').then((d) => setDepts(d.filter((x) => x.is_active)));
  };
  useEffect(load, [month]);
  const unpaid = list.filter((e) => !e.voided_at && !e.paid_account_id);
  const cat = cats.find((c) => c.id === f.category_id);
  const advanceHeld = Number(cats.find((c) => c.code === '1600')?.balance ?? 0);
  const save = async () => {
    setMsg({});
    try {
      const e = await api<Expense>('/expenses', { ...f, amount: n(f.amount), advance: n(f.advance), paid_from_id: f.paid_from_id || null, dept_id: Number(f.dept_id) || null,
        ...(branches.length > 1 && br ? { branch_id: br === '0' ? null : Number(br) } : {}) });
      if (repeat) await api('/recurring-expenses', { category_id: f.category_id, amount: n(f.amount), payee: f.payee, day_of_month: Math.min(28, Number(f.expense_date.slice(8))) });
      setMsg({ ok: `Saved ${e.exp_no}` }); setF({ ...f, amount: '', advance: '', payee: '', note: '', receipt_ref: '' }); setRepeat(false); load(); reload();
    } catch (e) { setMsg({ err: (e as Error).message }); }
  };
  const total = list.filter((e) => !e.voided_at).reduce((t, e) => t + Number(e.amount), 0);
  return (
    <>
      <div className="spread page-head"><h1>Expenses</h1>
        <label className="row tight">Month <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label></div>
      <div className="cols">
        <div>
          {unpaid.length > 0 && (
            <div className="card">
              <h2>Bills to pay <span className="muted">{tk(unpaid.reduce((t, e) => t + Number(e.amount) - Number(e.advance), 0))}</span></h2>
              {unpaid.map((e) => (
                <div key={e.id} className="spread list-row"><span><b>{e.category}</b> {e.payee && <span className="muted">· {e.payee}</span>}<div className="muted">{day(e.expense_date)} · {e.exp_no}{e.note && ` · ${e.note}`}</div></span>
                  <span className="row tight"><b>{tk(Number(e.amount) - Number(e.advance))}</b><button className="primary" onClick={() => setPaying(e)}>Pay</button></span></div>))}
            </div>)}
          <div className="card flush">
            <div className="spread pad"><h2 style={{ margin: 0 }}>{new Date(month + '-01T00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h2><b>{tk(total)}</b></div>
            <table>
              <thead><tr><th>Date</th><th>Category</th><th>To / note</th><th>Paid from</th><th className="r">Amount</th><th /></tr></thead>
              <tbody>{list.map((e) => (
                <tr key={e.id} className={e.voided_at ? 'void' : ''}>
                  <td>{day(e.expense_date)}<div className="muted mono">{e.exp_no}</div></td>
                  <td>{e.category}</td>
                  <td>{e.payee}<div className="muted">{e.note}{e.receipt_ref && ` · memo ${e.receipt_ref}`}{e.department && ` · ${e.department}`}{branches.length > 1 && ` · ${e.branch ?? 'Head office'}`}{e.voided_at && ` · cancelled: ${e.void_reason}`}</div></td>
                  <td>{e.paid_from ?? <span className="badge low">Not paid</span>}</td>
                  <td className="r">{tk(Number(e.amount))}{Number(e.advance) > 0 && <div className="muted">less advance {tk(Number(e.advance))}</div>}</td>
                  <td>{!e.voided_at && <button className="link" onClick={async () => {
                    const reason = await askText(`Cancel ${e.exp_no}? The money goes back to ${e.paid_from ?? 'nobody (it was not paid)'}.\n\nReason:`);
                    if (!reason?.trim()) return;
                    try { await api(`/expenses/${e.id}/void`, { reason }); load(); reload(); } catch (x) { setMsg({ err: (x as Error).message }); }
                  }}>Cancel</button>}</td>
                </tr>))}</tbody>
            </table>
            {list.length === 0 && <div className="empty">No expenses this month</div>}
          </div>
          <div className="card">
            <h2>Every month</h2>
            <p className="muted" style={{ marginTop: -4 }}>These appear as bills to pay on their day each month.</p>
            {rec.map((r) => (
              <div key={r.id} className="spread list-row"><span className={r.is_active ? '' : 'void'}><b>{r.category}</b> {r.payee && <span className="muted">· {r.payee}</span>}<div className="muted">on day {r.day_of_month}</div></span>
                <span className="row tight"><b>{tk(Number(r.amount))}</b><button className="link" onClick={async () => { await api(`/recurring-expenses/${r.id}`, { is_active: !r.is_active }); load(); }}>{r.is_active ? 'Pause' : 'Resume'}</button></span></div>))}
            {rec.length === 0 && <div className="muted">None yet. Tick "Every month" when adding rent or salary.</div>}
          </div>
        </div>
        <div className="card">
          <h2>Add expense</h2>
          <div className="pair">
            <label className="stack">Date<input type="date" max={today()} value={f.expense_date} onChange={(e) => setF({ ...f, expense_date: e.target.value })} /></label>
            <label className="stack">Amount ({cur()})<input className="num" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
          </div>
          <label className="stack">Category
            <select value={f.category_id} onChange={(e) => setF({ ...f, category_id: Number(e.target.value), advance: '' })}>
              <option value={0}>Choose…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <button className="link" onClick={() => setNewCat(true)}>+ New category</button>
          {cat?.code === '1600' && <p className="muted">A staff advance is not an expense yet: deduct it when you pay the salary.</p>}
          {cat?.name === 'Staff salary' && advanceHeld > 0 && (
            <label className="stack">Less staff advance ({cur()}, {tk(advanceHeld)} given)<input className="num" inputMode="decimal" value={f.advance} onChange={(e) => setF({ ...f, advance: e.target.value })} /></label>)}
          <label className="stack">Paid from
            <select value={f.paid_from_id} onChange={(e) => setF({ ...f, paid_from_id: Number(e.target.value) })}>
              <option value={0}>Not paid yet (a bill to pay)</option>
              {active.map((a) => <option key={a.id} value={a.id}>{a.name} ({tk(Number(a.balance))})</option>)}</select></label>
          <label className="stack">Paid to<input value={f.payee} placeholder="e.g. DESCO, landlord, van driver" onChange={(e) => setF({ ...f, payee: e.target.value })} /></label>
          <div className="pair">
            <label className="stack">Note<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
            <label className="stack">Memo / receipt no.<input value={f.receipt_ref} onChange={(e) => setF({ ...f, receipt_ref: e.target.value })} /></label>
            <label className="stack">Department<select value={f.dept_id} onChange={(e) => setF({ ...f, dept_id: Number(e.target.value) })}>
              <option value={0}>Shared (whole shop)</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
            {branches.length > 1 && <label className="stack">For branch<select value={br} onChange={(e) => setBr(e.target.value)}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}<option value="0">Head office (whole company)</option></select></label>}
          </div>
          {cat && cat.code !== '1600' && <label><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} /> Every month (rent, salary)</label>}
          <Msg m={msg} />
          <button className="primary big" style={{ marginTop: 8 }} disabled={!f.category_id || n(f.amount) <= 0} onClick={save}>
            {f.paid_from_id ? `Pay ${tk(n(f.amount) - n(f.advance))}` : 'Save as bill to pay'}</button>
          {!f.category_id && <div className="muted">Choose a category</div>}
        </div>
      </div>
      {paying && <PayExpense e={paying} accounts={active} onClose={(d) => { setPaying(null); if (d) { load(); reload(); } }} />}
      {newCat && <AddAccount expense onClose={(d) => { setNewCat(false); if (d) load(); }} />}
    </>
  );
}

function PayExpense({ e, accounts, onClose }: { e: Expense; accounts: Account[]; onClose: (done: boolean) => void }) {
  const [acc, setAcc] = useState(accounts[0]?.id ?? 0);
  const [err, setErr] = useState('');
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 400 }} role="dialog" aria-labelledby="pe-title">
      <h2 id="pe-title">Pay {e.category}: {tk(Number(e.amount) - Number(e.advance))}</h2>
      <label className="stack">Paid from<select value={acc} onChange={(x) => setAcc(Number(x.target.value))}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({tk(Number(a.balance))})</option>)}</select></label>
      {err && <div className="err">{err}</div>}
      <div className="row end"><button onClick={() => onClose(false)}>Cancel</button>
        <button className="primary" onClick={async () => { try { await api(`/expenses/${e.id}/pay`, { account_id: acc }); onClose(true); } catch (x) { setErr((x as Error).message); } }}>Pay</button></div>
    </div></div>
  );
}

// ---------- Owner's money ----------
export function Owner() {
  const { active, reload } = useMoney();
  const [list, setList] = useState<{ id: number; own_no: string; kind: 'in' | 'out'; account: string; amount: number; note: string; created_at: string; voided_at: string | null }[]>([]);
  const [f, setF] = useState({ kind: 'out' as 'in' | 'out', account_id: 0, amount: '', note: '' });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [goods, setGoods] = useState(false);
  const load = () => api<typeof list>('/owner').then(setList);
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!f.account_id && active.length) setF((x) => ({ ...x, account_id: active.find((a) => a.code === '1010')?.id ?? active[0].id })); }, [active]);
  const total = (k: 'in' | 'out') => list.filter((o) => !o.voided_at && o.kind === k).reduce((t, o) => t + Number(o.amount), 0);
  return (
    <>
      <div className="spread page-head"><h1>Owner in / out</h1><button onClick={() => setGoods(true)}>Goods taken home</button></div>
      <p className="muted" style={{ marginTop: -8 }}>Money you put into the shop or take out for yourself. It never counts as profit or expense. Borrowed money goes under <a href="#loans">Loans</a>, because it must be paid back.</p>
      <div className="cols">
        <div className="card flush">
          <div className="row pad"><span>Put in <b>{tk(total('in'))}</b></span><span>Taken out <b>{tk(total('out'))}</b></span></div>
          <table>
            <thead><tr><th>Number</th><th>Date</th><th>What</th><th>Account</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>{list.map((o) => (
              <tr key={o.id} className={o.voided_at ? 'void' : ''}>
                <td className="mono">{o.own_no}</td><td>{day(o.created_at)}</td><td>{o.kind === 'in' ? 'Put in' : 'Taken out'}<div className="muted">{o.note}</div></td>
                <td>{o.account}</td><td className="r">{tk(Number(o.amount))}</td>
                <td>{!o.voided_at && <button className="link" onClick={async () => { if (!await ask(`Cancel ${o.own_no}?`)) return; try { await api(`/owner/${o.id}/void`, {}); load(); reload(); } catch (e) { setMsg({ err: (e as Error).message }); } }}>Cancel</button>}</td>
              </tr>))}</tbody>
          </table>
          {list.length === 0 && <div className="empty">Nothing yet</div>}
        </div>
        <div className="card">
          <div className="row tight" role="tablist">
            {(['out', 'in'] as const).map((k) => <button key={k} role="tab" aria-selected={f.kind === k} className={'grow ' + (f.kind === k ? 'primary' : '')} onClick={() => setF({ ...f, kind: k })}>{k === 'in' ? 'Put money in' : 'Take money out'}</button>)}
          </div>
          <label className="stack">{f.kind === 'in' ? 'Into' : 'From'}<select value={f.account_id} onChange={(e) => setF({ ...f, account_id: Number(e.target.value) })}>
            {active.map((a) => <option key={a.id} value={a.id}>{a.name} ({tk(Number(a.balance))})</option>)}</select></label>
          <label className="stack">Amount ({cur()})<input className="num" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
          <label className="stack">Note<input value={f.note} placeholder={f.kind === 'in' ? 'e.g. New capital' : 'e.g. For home'} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <Msg m={msg} />
          <button className="primary big" disabled={!f.account_id || n(f.amount) <= 0} onClick={async () => {
            setMsg({});
            try { const o = await api<{ own_no: string }>('/owner', { ...f, amount: n(f.amount) }); setMsg({ ok: `Saved ${o.own_no}` }); setF({ ...f, amount: '', note: '' }); load(); reload(); }
            catch (e) { setMsg({ err: (e as Error).message }); }
          }}>Save</button>
        </div>
      </div>
      {goods && <GoodsHome onClose={(m) => { setGoods(false); if (m) setMsg({ ok: m }); }} />}
    </>
  );
}

// Goods for home leave stock at cost as the owner's drawings (a stock adjustment, reason "Own use / sample").
function GoodsHome({ onClose }: { onClose: (msg?: string) => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Variant[]>([]);
  const [v, setV] = useState<Variant | null>(null);
  const [qty, setQty] = useState('1');
  const [err, setErr] = useState('');
  useEffect(() => { const t = setTimeout(() => q.trim() && api<Variant[]>(`/variants?q=${encodeURIComponent(q)}`).then((l) => setFound(l.filter((x) => x.stock_quantity > 0).slice(0, 6))), 150); return () => clearTimeout(t); }, [q]);
  const k = n(qty);
  // Batch-tracked: take from the batch that expires first and still has enough.
  const batch = v?.track_batch ? v.batches?.find((b) => !b.expired && b.quantity >= k) ?? v.batches?.find((b) => b.quantity >= k) : undefined;
  const save = async () => {
    if (!v) return;
    try {
      const line = batch ? { variant_id: v.id, batch_id: batch.id, counted: batch.quantity - k } : { variant_id: v.id, counted: v.stock_quantity - k };
      const a = await api<{ adj_no: string }>('/adjustments', { reason: 'Own use / sample', note: 'Taken home by the owner', lines: [line] });
      onClose(`${a.adj_no}: ${k} ${v.units[0].unit} of ${v.product_name} taken home at cost ${tk(k * v.cost_price)}`);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 480 }} role="dialog" aria-labelledby="gh-title">
      <h2 id="gh-title">Goods taken home</h2>
      <p className="muted">They leave stock at cost and count as money you took out, not as a loss.</p>
      {v ? <div className="spread customer-chip"><span><b>{v.product_name}</b> <span className="muted">{v.options} · {v.stock_quantity} in stock</span></span><button className="link" onClick={() => setV(null)}>Change</button></div>
        : <div className="dropdown-wrap"><input autoFocus style={{ width: '100%' }} aria-label="Find product" placeholder="Find product or SKU" value={q} onChange={(e) => setQ(e.target.value)} />
          {found.length > 0 && <div className="dropdown">{found.map((x) => <button key={x.id} className="option" onClick={() => { setV(x); setFound([]); }}><span>{x.product_name} <span className="muted">{x.options}</span></span><span className="muted">{x.stock_quantity}</span></button>)}</div>}</div>}
      {v && <label className="stack">Quantity ({v.units[0].unit})<input className="num" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></label>}
      {v && <div className="muted">At cost: {tk(k * v.cost_price)}{batch && ` · from batch ${batch.batch_no}`}</div>}
      {v?.track_batch && !batch && k > 0 && <div className="err">No single batch has {k}. Take fewer.</div>}
      {err && <div className="err">{err}</div>}
      <div className="row end"><button onClick={() => onClose()}>Cancel</button>
        <button className="primary" disabled={!v || k < 1 || k > (v?.stock_quantity ?? 0) || (!!v?.track_batch && !batch)} onClick={save}>Save</button></div>
    </div></div>
  );
}

// ---------- Profit & Loss ----------
type PLPart = { sales: number; returns: number; discounts: number; net_sales: number; cogs: number; gross: number; stock_losses: number;
  expenses: { id: number; code: string; name: string; amount: number }[]; total_expenses: number; cash_short: number; other_income: { id: number; code: string; name: string; amount: number }[]; total_other_income: number; net: number; vat: number };
type PL = { from: string; to: string; prev_from: string; prev_to: string; now: PLPart; prev: PLPart };
type Check = { ok: boolean; checks: { name: string; books: number; documents: number; ok: boolean }[] };

export function ProfitLoss() {
  const [period, setPeriod] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [pl, setPl] = useState<PL | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [detail, setDetail] = useState<{ title: string; code?: string; id?: number } | null>(null);
  const { from, to } = period;
  const [branches, setBranches] = useState<{ id: number; name: string }[]>([]);
  const [branch, setBranch] = useState(''); // '' = whole company, '0' = head office only
  useEffect(() => { api<{ branches: { id: number; name: string }[] }>('/structure').then((x) => setBranches(x.branches)).catch(() => {}); }, []);
  useEffect(() => {
    const prev = period.prevFrom ? `&prev_from=${period.prevFrom}&prev_to=${period.prevTo}` : '';
    api<PL>(`/accounting/pl?from=${from}&to=${to}${prev}${branch ? `&branch=${branch}` : ''}`).then(setPl); api<Check>('/accounting/check').then(setCheck);
  }, [from, to, branch]);
  if (!pl) return null;
  const a = pl.now, b = pl.prev;
  const pct = (x: number, base: number) => (base ? `${Math.round((x / base) * 1000) / 10}%` : '');
  const names = [...new Map([...a.expenses, ...b.expenses].map((e) => [e.code, e])).values()].sort((x, y) => x.code.localeCompare(y.code));
  const exp = (p: PLPart, code: string) => p.expenses.find((e) => e.code === code)?.amount ?? 0;
  const others = [...new Map([...a.other_income, ...b.other_income].map((e) => [e.code, e])).values()].sort((x, y) => x.code.localeCompare(y.code));
  const oth = (p: PLPart, code: string) => p.other_income.find((e) => e.code === code)?.amount ?? 0;
  const Row = ({ label, x, y, cls = '', minus = false, code }: { label: string; x: number; y: number; cls?: string; minus?: boolean; code?: string }) => (
    <tr className={cls}>
      <td className={cls === '' ? 'indent' : ''}>{code ? <button className="link" onClick={() => setDetail({ title: label, code })}>{label}</button> : label}</td>
      <td className="r">{minus && x ? `(${tk(x)})` : tk(x)}</td><td className="r muted">{minus && y ? `(${tk(y)})` : tk(y)}</td></tr>);
  return (
    <>
      <div className="spread page-head no-print"><h1>Profit & Loss</h1>
        <div className="row tight">
          {branches.length > 1 && (
            <select aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="">Whole company</option>
              {branches.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              <option value="0">Head office only</option>
            </select>)}
          <PeriodPicker value={period} onChange={setPeriod} /><button onClick={() => print()}>Print</button></div></div>
      <div className="cols report-cols">
      <div className="card">
        <h2>{period.label}</h2>
        <table className="pl">
          <thead><tr><th /><th className="r">This period</th><th className="r">Before ({day(pl.prev_from)} – {day(pl.prev_to)})</th></tr></thead>
          <tbody>
            <Row label="Sales" x={a.sales} y={b.sales} code="4000" />
            <Row label="Returns" x={a.returns} y={b.returns} minus code="4100" />
            <Row label="Discounts given" x={a.discounts} y={b.discounts} minus code="4200" />
            <Row label="Net sales" x={a.net_sales} y={b.net_sales} cls="sub" />
            <Row label="Cost of goods sold" x={a.cogs} y={b.cogs} minus code="5000" />
            <tr className="sub"><td>Gross profit <span className="muted">{pct(a.gross, a.net_sales)}</span></td><td className="r">{tk(a.gross)}</td><td className="r muted">{tk(b.gross)}</td></tr>
            <Row label="Stock losses (damaged, expired, count, price differences)" x={a.stock_losses} y={b.stock_losses} minus code="5100" />
            {names.map((e) => <Row key={e.code} label={e.name} x={exp(a, e.code)} y={exp(b, e.code)} minus code={e.code} />)}
            <Row label="Cash short / over" x={a.cash_short} y={b.cash_short} minus code="5900" />
            {others.length > 0 && <tr className="sub"><td colSpan={3}>Other income</td></tr>}
            {others.map((e) => <Row key={e.code} label={e.name} x={oth(a, e.code)} y={oth(b, e.code)} code={e.code} />)}
            <tr className="grand"><td>Net profit <span className="muted">{pct(a.net, a.net_sales)}</span></td>
              <td className={'r ' + (a.net < 0 ? 'bad-text' : '')}>{tk(a.net)}</td><td className="r muted">{tk(b.net)}</td></tr>
          </tbody>
        </table>
        <p className="muted">VAT collected for the government: {tk(a.vat)}. It is not your income and is not in the figures above.</p>
      </div>
      {check && (
        <div className="card no-print">
          <h2>{check.ok ? 'Books check: everything agrees' : 'Books check: something does not agree'}</h2>
          {check.checks.map((c) => (
            <div key={c.name} className="spread list-row"><span>{c.name}</span>
              <span className={c.ok ? 'good-text' : 'bad-text'}>{c.ok ? 'OK' : `books ${tk(c.books)} vs documents ${tk(c.documents)}`}</span></div>))}
          {!check.ok && <p className="err">Please tell whoever supports this system. The documents are safe; the books need checking.</p>}
        </div>)}
      </div>
      {detail && <JournalModal title={detail.title} code={detail.code!} from={from} to={to} branch={branch} onClose={() => setDetail(null)} />}
    </>
  );
}

function JournalModal({ title, code, from, to, branch = '', onClose }: { title: string; code: string; from: string; to: string; branch?: string; onClose: () => void }) {
  const [rows, setRows] = useState<{ id: number; entry_date: string; doc_no: string; doc_type: string; memo: string; lines: { account: string; code: string; debit: number; credit: number; party: string | null }[] }[] | null>(null);
  useEffect(() => {
    api<Account[]>('/accounts').then((all) => {
      const acc = all.find((x) => x.code === code);
      if (acc) api<NonNullable<typeof rows>>(`/accounting/journal?account_id=${acc.id}&from=${from}&to=${to}${branch ? `&branch=${branch}` : ''}`).then(setRows);
    });
  }, [code]);
  return (
    <div className="backdrop" onClick={onClose}><div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-labelledby="jm-title">
      <div className="spread"><h2 id="jm-title">{title}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}>×</button></div>
      <p className="muted">The documents behind this number, with how each one was booked.</p>
      {!rows ? <p className="muted">Loading…</p> : rows.length === 0 ? <div className="empty">Nothing in this period</div> : (
        <table className="ledger pl">
          <thead><tr><th>Date</th><th>Document</th><th>Account</th><th className="r" title="Debit (Dr): money coming in, something the shop owns going up, or a cost">Debit</th><th className="r" title="Credit (Cr): money going out, something the shop owes going up, or income">Credit</th></tr></thead>
          <tbody>{rows.map((r) => (
            <Fragment key={r.id}>{r.lines.map((l, i) => (
              <tr key={i} style={i === 0 ? { borderTop: '2px solid var(--line)' } : undefined}>
                <td>{i === 0 && day(r.entry_date)}</td><td>{i === 0 && <><span className="mono">{r.doc_no}</span><div className="muted">{r.memo}</div></>}</td>
                <td className={l.code === code ? '' : 'muted'}>{l.account}{l.party && ` · ${l.party}`}</td>
                <td className="r">{Number(l.debit) ? tk(Number(l.debit)) : ''}</td><td className="r">{Number(l.credit) ? tk(Number(l.credit)) : ''}</td>
              </tr>))}</Fragment>))}</tbody>
        </table>)}
    </div></div>
  );
}

// ---------- Opening balances ----------
export function Opening() {
  const [o, setO] = useState<{ done: { lines: { account_id?: number; customer_id?: number; amount: number; diff: number }[]; confirmed_at: string; prepared_by: string } | null;
    accounts: { id: number; name: string; balance: number }[]; stock: number; suppliers: number } | null>(null);
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [owed, setOwed] = useState<{ customer_id: number; amount: string }[]>([]);
  const [err, setErr] = useState('');
  const load = () => api<NonNullable<typeof o>>('/opening').then((x) => { setO(x); setAmounts(Object.fromEntries(x.accounts.map((a) => [a.id, String(Number(a.balance))]))); });
  useEffect(() => { load(); api<Customer[]>('/customers').then(setCustomers); }, []);
  if (!o) return null;
  if (o.done) return (
    <>
      <h1>Starting balances</h1>
      <div className="card" style={{ maxWidth: 640 }}>
        <p>Confirmed on {day(o.done.confirmed_at)}{o.done.prepared_by && ` by ${o.done.prepared_by}`}. Later corrections are made with a transfer or an owner's money entry, so the history stays honest.</p>
        <table><tbody>{o.done.lines.map((l, i) => (
          <tr key={i}><td>{l.account_id ? o.accounts.find((a) => a.id === l.account_id)?.name ?? 'Account' : customers.find((c) => c.id === l.customer_id)?.name ?? 'Customer'}</td>
            <td className="r">{tk(Number(l.amount))}</td></tr>))}</tbody></table>
      </div>
    </>
  );
  const sumDiff = o.accounts.reduce((t, a) => t + n(amounts[a.id]) - Number(a.balance), 0) + owed.reduce((t, x) => t + n(x.amount), 0);
  return (
    <>
      <h1>Starting balances</h1>
      <p className="muted" style={{ marginTop: -8 }}>Do this once, on your first day with the money pages. Type what is really there today; the difference from the books becomes owner's capital.</p>
      <div className="cols">
        <div className="card">
          <h2>Money today</h2>
          <table>
            <thead><tr><th>Account</th><th className="r">In the books</th><th>Really there</th></tr></thead>
            <tbody>{o.accounts.map((a) => (
              <tr key={a.id}><td>{a.name}</td><td className="r muted">{tk(Number(a.balance))}</td>
                <td><input className="num" inputMode="decimal" aria-label={`${a.name} balance`} value={amounts[a.id] ?? ''} onChange={(e) => setAmounts({ ...amounts, [a.id]: e.target.value })} /></td></tr>))}</tbody>
          </table>
          <h2 style={{ marginTop: 16 }}>Customers who already owe you</h2>
          {owed.map((x, i) => (
            <div key={i} className="row tight" style={{ marginBottom: 4 }}>
              <select className="grow" value={x.customer_id} onChange={(e) => setOwed(owed.map((y, j) => (j === i ? { ...y, customer_id: Number(e.target.value) } : y)))}>
                <option value={0}>Choose customer…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.phone}</option>)}</select>
              <input className="num" inputMode="decimal" aria-label="Amount owed" value={x.amount} onChange={(e) => setOwed(owed.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
              <button className="icon-btn" aria-label="Remove" onClick={() => setOwed(owed.filter((_, j) => j !== i))}>×</button>
            </div>))}
          <button className="link" onClick={() => setOwed([...owed, { customer_id: 0, amount: '' }])}>+ Add a customer who owes</button>
          <p className="muted">Customer not listed? Add them in Sales → Customers first.</p>
        </div>
        <div className="card">
          <h2>Already in the system</h2>
          <div className="spread list-row"><span>Stock value at cost</span><b>{tk(Number(o.stock))}</b></div>
          <div className="spread list-row"><span>You owe suppliers</span><b>{tk(Number(o.suppliers))}</b></div>
          <p className="muted">These come from your deliveries, bills and payments. If they look wrong, fix them with a stock count or a supplier bill first.</p>
          <div className="spread total" style={{ marginTop: 12 }}>Change to owner's capital <span>{tk(sumDiff)}</span></div>
          {err && <div className="err">{err}</div>}
          <button className="primary big" style={{ marginTop: 8 }} disabled={owed.some((x) => !x.customer_id || n(x.amount) <= 0)} onClick={async () => {
            if (!await ask('Confirm the opening balances? This is done once and cannot be edited.')) return;
            try {
              const pin = await managerPin();
              if (pin === null) return;
              await api('/opening', { pin: pin || undefined, accounts: o.accounts.map((a) => ({ account_id: a.id, amount: n(amounts[a.id]) })), customers: owed.map((x) => ({ customer_id: x.customer_id, amount: n(x.amount) })) });
              load();
            } catch (e) { setErr((e as Error).message); }
          }}>Confirm opening balances</button>
        </div>
      </div>
    </>
  );
}

export type { Settings };
export { ApiError };

// Reports → Branches & counters: what each counter took in a period.
type CounterRow = { id: number; name: string; code: string; branch_id: number; branch: string; bills: number; sales: number; cash_sales: number; returns: number; return_count: number };
export function CounterReport() {
  const [period, setPeriod] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [rows, setRows] = useState<CounterRow[] | null>(null);
  useEffect(() => { api<CounterRow[]>(`/reports/counters?from=${period.from}&to=${period.to}`).then(setRows); }, [period.from, period.to]);
  if (!rows) return null;
  const branches = [...new Map(rows.map((r) => [r.branch_id, r.branch])).entries()];
  const sum = (rs: CounterRow[], k: 'bills' | 'sales' | 'cash_sales' | 'returns') => rs.reduce((t, r) => t + Number(r[k]), 0);
  const Line = ({ label, rs, cls = '' }: { label: ReactNode; rs: CounterRow[]; cls?: string }) => (
    <tr className={cls}><td>{label}</td><td className="r">{sum(rs, 'bills')}</td><td className="r">{tk(sum(rs, 'sales'))}</td>
      <td className="r">{tk(sum(rs, 'cash_sales'))}</td><td className="r">{tk(sum(rs, 'returns'))}</td><td className="r"><b>{tk(sum(rs, 'sales') - sum(rs, 'returns'))}</b></td></tr>);
  return (
    <>
      <div className="spread page-head no-print"><h1>Branches & counters</h1>
        <div className="row tight"><PeriodPicker value={period} onChange={setPeriod} /><button onClick={() => print()}>Print</button></div></div>
      <div className="card">
        <h2>{period.label}</h2>
        <table className="ledger pl">
          <thead><tr><th>Counter</th><th className="r">Bills</th><th className="r">Sales</th><th className="r">Of which cash</th><th className="r">Returns</th><th className="r">Net</th></tr></thead>
          <tbody>{branches.map(([id, name]) => {
            const rs = rows.filter((r) => r.branch_id === id);
            return [
              ...rs.map((r) => <Line key={r.id} label={<>{r.name} <span className="mono muted">{r.code}</span></>} rs={[r]} />),
              <Line key={'b' + id} label={<b>{name}</b>} rs={rs} cls="sub" />,
            ];
          })}
          {branches.length > 1 && <Line label={<b>Whole company</b>} rs={rows} cls="sub" />}</tbody>
        </table>
        <p className="muted">Profit per branch: Reports → Profit & Loss, then choose the branch.</p>
      </div>
    </>
  );
}
