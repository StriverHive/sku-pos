// Sales → Customers: the customer list, each customer's profile (purchases, favourites) and their credit (baki) statement.
import { askText } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, apiAll, day, payLabel, tk, type Account, type Customer, type Sale, cur, today } from '../../app/api';
import { ReceiptModal } from '../../components/Receipt';
import { ago as agoShort, Remind, ReminderLog } from './Reminders';
import { KistiList } from './Installments';
import { Aging } from './Aging';
import { SpecialForm } from './Offers';

const GROUPS = ['Regular', 'Wholesale', 'Walk-in'] as const;
const DOC: Record<string, string> = { sale: 'Credit sale', return: 'Return', customer_receipt: 'Payment', opening: 'Opening balance', customer_adjustment: 'Credit note / write-off' };
const docLabel = (t: string, no: string) => t === 'customer_adjustment' ? (no.startsWith('WO') ? 'Written off' : 'Credit note') : DOC[t] ?? t;

// Search by phone or name at the till; "+ New" adds one in a few seconds.
export function CustomerPicker({ value, onChange }: { value: Customer | null; onChange: (c: Customer | null) => void }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Customer[]>([]);
  const [adding, setAdding] = useState(false);
  const [brief, setBrief] = useState<Profile | null>(null);
  useEffect(() => { setBrief(null); if (value) api<Profile>(`/customers/${value.id}/profile`).then(setBrief).catch(() => {}); }, [value?.id]);
  useEffect(() => {
    if (!q.trim()) return setList([]);
    const t = setTimeout(() => api<Customer[]>(`/customers?q=${encodeURIComponent(q.trim())}`).then((l) => setList(l.filter((c) => c.is_active).slice(0, 6))), 150);
    return () => clearTimeout(t);
  }, [q]);
  if (value) return (
    <div className="spread customer-chip">
      <span><b>{value.name}</b> <span className="muted">{value.phone}</span>
        {Number(value.owes) > 0 && <div className="muted">Owes {tk(Number(value.owes))}{Number(value.credit_limit) > 0 && ` of ${tk(Number(value.credit_limit))} limit`}</div>}
        {Number(value.credit_limit) === 0 && <div className="muted">No credit limit set</div>}
        {brief && <div className="muted">{brief.last_visit ? `Last visit ${ago(brief.last_visit)}` : 'First visit'}
          {brief.favourites.length > 0 && ` · usually buys ${brief.favourites.slice(0, 2).map((f) => f.name).join(', ')}`}</div>}</span>
      <button className="link" onClick={() => onChange(null)}>Change</button>
    </div>
  );
  return (
    <div className="dropdown-wrap">
      <div className="row tight">
        <input className="grow" aria-label="Customer" placeholder="Customer phone or name (optional)" value={q} onChange={(e) => setQ(e.target.value)} />
        <button onClick={() => setAdding(true)}>+ New</button>
      </div>
      {list.length > 0 && (
        <div className="dropdown">{list.map((c) => (
          <button key={c.id} className="option" onClick={() => { onChange(c); setQ(''); setList([]); }}>
            <span>{c.name} <span className="muted">{c.phone}</span></span>{Number(c.owes) > 0 && <span className="muted">owes {tk(Number(c.owes))}</span>}
          </button>))}
        </div>
      )}
      {adding && <CustomerForm start={{ phone: /^[\d\s+-]+$/.test(q) ? q : '', name: /^[\d\s+-]+$/.test(q) ? '' : q }}
        onClose={(c) => { setAdding(false); if (c) { onChange(c); setQ(''); } }} />}
    </div>
  );
}

function CustomerForm({ c, start, onClose }: { c?: Customer; start?: Partial<Customer>; onClose: (c: Customer | null) => void }) {
  const [f, setF] = useState({ name: c?.name ?? start?.name ?? '', phone: c?.phone ?? start?.phone ?? '', address: c?.address ?? '', grp: c?.grp ?? 'Regular',
    credit_limit: String(c?.credit_limit ?? 5000), note: c?.note ?? '', nid: c?.nid ?? '' });
  const [err, setErr] = useState('');
  const save = async () => {
    try { onClose(await api<Customer>(c ? `/customers/${c.id}` : '/customers', { ...f, credit_limit: Number(f.credit_limit) || 0 })); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 480 }} role="dialog" aria-labelledby="cf-title">
      <h2 id="cf-title">{c ? `Edit ${c.name}` : 'New customer'}</h2>
      <div className="pair">
        <label className="stack">Name<input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="stack">Phone<input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        <label className="stack">Group<select value={f.grp} onChange={(e) => setF({ ...f, grp: e.target.value as Customer['grp'] })}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></label>
        <label className="stack">Credit limit ({cur()})<input className="num" inputMode="decimal" value={f.credit_limit} onChange={(e) => setF({ ...f, credit_limit: e.target.value })} /></label>
      </div>
      <div className="pair">
        <label className="stack">Address<input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
        <label className="stack">National ID (for installments)<input inputMode="numeric" maxLength={30} value={f.nid} onChange={(e) => setF({ ...f, nid: e.target.value })} /></label>
      </div>
      <label className="stack">Note<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      <p className="muted">Credit limit 0 means this customer always pays in full.</p>
      {err && <div className="err">{err}</div>}
      <div className="row end">
        <button onClick={() => onClose(null)}>Cancel</button>
        <button className="primary" disabled={!f.name.trim() || !f.phone.trim()} onClick={save}>Save</button>
      </div>
    </div></div>
  );
}

export function ReceivePayment({ c, start, onClose }: { c: Customer; start?: number; onClose: (done: boolean) => void }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [amount, setAmount] = useState(String(start ?? Math.max(0, Number(c.owes))));
  const [acc, setAcc] = useState(0);
  const [ref, setRef] = useState('');
  const [isCheque, setIsCheque] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { api<Account[]>('/accounts?kind=money').then((a) => { const l = a.filter((x) => x.is_active); setAccounts(l); setAcc(l[0]?.id ?? 0); }); }, []);
  const chosen = accounts.find((a) => a.id === acc);
  const n = Number(amount) || 0;
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 440 }} role="dialog" aria-labelledby="rp-title">
      <h2 id="rp-title">Payment from {c.name}</h2>
      <p className="muted">Owes {tk(Number(c.owes))}. The payment clears the oldest bills first; more than owed is kept as an advance.</p>
      <div className="pair">
        <label className="stack">Amount ({cur()})<input autoFocus className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label className="stack">Received in<select value={acc} onChange={(e) => setAcc(Number(e.target.value))}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      </div>
      {chosen && chosen.money_type !== 'cash' && <label className="stack">Transaction ID / cheque no.<input value={ref} onChange={(e) => setRef(e.target.value)} /></label>}
      {chosen?.money_type === 'bank' && <label className="row tight" style={{ marginBottom: 12 }}><input type="checkbox" checked={isCheque} onChange={(e) => setIsCheque(e.target.checked)} /> Paid by cheque (follow it in Cash &amp; bank → Cheques until the bank clears it)</label>}
      {n > Number(c.owes) && <p className="muted">{tk(n - Math.max(0, Number(c.owes)))} becomes an advance.</p>}
      {err && <div className="err">{err}</div>}
      <div className="row end">
        <button onClick={() => onClose(false)}>Cancel</button>
        <button className="primary" disabled={n <= 0 || !acc} onClick={async () => {
          try { await api('/customer-receipts', { customer_id: c.id, amount: n, account_id: acc, reference: ref, is_cheque: isCheque && chosen?.money_type === 'bank' }); onClose(true); } catch (e) { setErr((e as Error).message); }
        }}>Save payment</button>
      </div>
    </div></div>
  );
}

export function Customers({ sub }: { sub: string }) {
  if (sub === 'aging') return <Aging kind="customer" />;
  if (sub === 'remind') return <Remind />;
  const [list, setList] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [owing, setOwing] = useState(false);
  const [edit, setEdit] = useState<Customer | 'new' | null>(null);
  const [pay, setPay] = useState<Customer | null>(null);
  const load = () => api<Customer[]>('/customers').then(setList);
  useEffect(() => { load(); }, [sub]);
  const open = Number(sub) || 0;
  if (open) return <CustomerPage id={open} />;

  const t = q.trim().toLowerCase();
  const shown = list.filter((c) => (!owing || Number(c.owes) > 0) && (!t || `${c.name} ${c.phone}`.toLowerCase().includes(t)));
  const total = list.reduce((s, c) => s + Math.max(0, Number(c.owes)), 0);
  const overdue = list.filter((c) => c.overdue).reduce((s, c) => s + Number(c.owes), 0);
  return (
    <>
      <div className="spread page-head"><h1>Customers</h1><div className="row tight no-print"><button onClick={() => { location.hash = 'customers/aging'; }}>Who owes you by due date</button><button onClick={() => { location.hash = 'customers/remind'; }}>Remind overdue</button><button className="primary" onClick={() => setEdit('new')}>+ New customer</button></div></div>
      <div className="grid4" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginBottom: 16 }}>
        <div className="card stat"><div className="label">Customers owe you</div><div className="value">{tk(Math.round(total))}</div><div className="muted">{list.filter((c) => Number(c.owes) > 0).length} customers</div></div>
        <div className="card stat"><div className="label">Overdue</div><div className={'value ' + (overdue > 0 ? 'bad-text' : '')}>{tk(Math.round(overdue))}</div><div className="muted">oldest unpaid bill past the credit days</div></div>
        <div className="card stat"><div className="label">Over their limit</div><div className="value">{list.filter((c) => c.over_limit).length}</div><div className="muted">customers</div></div>
      </div>
      <div className="card flush">
        <div className="row pad">
          <input className="grow" aria-label="Search customers" placeholder="Search name or phone" value={q} onChange={(e) => setQ(e.target.value)} />
          <label><input type="checkbox" checked={owing} onChange={(e) => setOwing(e.target.checked)} /> Only customers who owe</label>
        </div>
        <table>
          <thead><tr><th>Customer</th><th>Group</th><th className="r">Credit limit</th><th className="r">Owes</th><th>Oldest unpaid</th><th /></tr></thead>
          <tbody>{shown.map((c) => (
            <tr key={c.id} className={'click' + (c.is_active ? '' : ' void')} onClick={() => { location.hash = `customers/${c.id}`; }}>
              <td><b>{c.name}</b><div className="muted">{c.phone}</div></td>
              <td>{c.grp}</td>
              <td className="r">{Number(c.credit_limit) ? tk(Number(c.credit_limit)) : <span className="muted">No credit</span>}</td>
              <td className="r">{Number(c.owes) > 0 ? <b>{tk(Number(c.owes))}</b> : Number(c.owes) < 0 ? <span className="muted">advance {tk(-Number(c.owes))}</span> : <span className="muted">—</span>}
                {c.over_limit && <div><span className="badge out">Over limit</span></div>}</td>
              <td>{c.oldest_unpaid ? <>{day(c.oldest_unpaid)}{c.overdue && <> <span className="badge out">Overdue</span></>}</> : <span className="muted">—</span>}</td>
              <td className="r" onClick={(e) => e.stopPropagation()}><div className="row end tight">
                {Number(c.owes) > 0 && <button onClick={() => setPay(c)}>Take payment</button>}
                <button onClick={() => setEdit(c)}>Edit</button></div></td>
            </tr>))}</tbody>
        </table>
        {shown.length === 0 && <div className="empty">{list.length ? 'No customer matches' : 'No customers yet. Add the regulars who buy on credit'}</div>}
      </div>
      {edit && <CustomerForm c={edit === 'new' ? undefined : edit} onClose={(c) => { setEdit(null); if (c) load(); }} />}
      {pay && <ReceivePayment c={pay} onClose={(d) => { setPay(null); if (d) load(); }} />}
    </>
  );
}

type Profile = { customer: Customer; points: number; last_reminded: string | null; visits: number; visits_90d: number; spent: number; returned: number; average_bill: number;
  first_visit: string | null; last_visit: string | null; favourites: { name: string; options: string; times: number; quantity: number; spent: number }[] };

const ago = (d: string) => {
  const n = Math.floor((Date.now() - new Date(d).getTime()) / 86400000);
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 60 ? `${n} days ago` : `on ${day(d)}`;
};
const TABS = [['overview', 'Overview'], ['purchases', 'Purchases'], ['statement', 'Statement']] as const;

// One customer: profile header, then Overview / Purchases / Statement.
function CustomerPage({ id }: { id: number }) {
  const [p, setP] = useState<Profile | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('overview');
  const [edit, setEdit] = useState(false);
  const [pay, setPay] = useState(false);
  const [special, setSpecial] = useState(false);
  const [n, setN] = useState(0); // bumps to reload the tabs after a payment or edit
  useEffect(() => { api<Profile>(`/customers/${id}/profile`).then(setP); }, [id, n]);
  if (!p) return null;
  const c = p.customer;
  return (
    <>
      <div className="spread page-head no-print">
        <div><h1>{c.name}</h1>
          <div className="muted">{c.phone}{c.address && ` · ${c.address}`} · {c.grp}{p.first_visit && ` · customer since ${day(p.first_visit)}`}{p.points > 0 && ` · ${p.points.toLocaleString()} points`}{p.last_reminded && ` · reminded ${agoShort(p.last_reminded)}`}</div></div>
        <div className="row tight">
          <button className="link" onClick={() => { location.hash = 'customers'; }}>Back to customers</button>
          <button onClick={() => setSpecial(true)}>Special</button>
          <button onClick={() => setEdit(true)}>Edit</button>
          <button className="primary" onClick={() => setPay(true)}>Take payment</button>
        </div>
      </div>
      <div className="row tight no-print" role="tablist" aria-label="Customer" style={{ marginBottom: 16 }}>
        {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'chip on' : 'chip'} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {tab === 'overview' && <Overview p={p} />}
      {tab === 'purchases' && <Purchases id={id} key={n} />}
      {tab === 'statement' && <Statement id={id} key={n} />}
      {pay && <ReceivePayment c={c} onClose={(d) => { setPay(false); if (d) setN(n + 1); }} />}
      {edit && <CustomerForm c={c} onClose={(x) => { setEdit(false); if (x) setN(n + 1); }} />}
      {special && <SpecialForm c={c} onClose={() => setSpecial(false)} />}
    </>
  );
}

function Overview({ p }: { p: Profile }) {
  const owes = Number(p.customer.owes);
  return (
    <>
      <div className="grid4" style={{ marginBottom: 16 }}>
        <div className="card stat"><div className="label">Spent with you</div><div className="value">{tk(p.spent)}</div>
          <div className="muted">{p.returned > 0 ? `after ${tk(p.returned)} returned` : 'all time'}</div></div>
        <div className="card stat"><div className="label">Visits</div><div className="value">{p.visits}</div><div className="muted">{p.visits_90d} in the last 90 days</div></div>
        <div className="card stat"><div className="label">Average bill</div><div className="value">{p.visits ? tk(p.average_bill) : '—'}</div><div className="muted">per visit</div></div>
        <div className="card stat"><div className="label">{owes >= 0 ? 'Owes you' : 'Advance with you'}</div><div className={'value' + (p.customer.overdue ? ' bad-text' : '')}>{owes ? tk(Math.abs(owes)) : '—'}</div>
          <div className="muted">{p.customer.overdue ? 'overdue' : p.last_visit ? `last visit ${ago(p.last_visit)}` : 'no visits yet'}</div></div>
      </div>
      <div className="card">
        <h2>Usually buys</h2>
        {p.favourites.length === 0 ? <div className="empty">No purchases yet. Pick this customer at the till and their items show here</div> : (
          <table>
            <thead><tr><th>Item</th><th className="r">Bills</th><th className="r">Pieces</th><th className="r">Spent</th></tr></thead>
            <tbody>{p.favourites.map((f, i) => (
              <tr key={i}><td>{f.name} <span className="muted">{f.options}</span></td><td className="r">{f.times}</td><td className="r">{f.quantity}</td><td className="r">{tk(Number(f.spent))}</td></tr>))}</tbody>
          </table>)}
        {p.customer.note && <p className="muted">Note: {p.customer.note}</p>}
      </div>
      <KistiList customerId={p.customer.id} />
      <ReminderLog id={p.customer.id} />
    </>
  );
}

// Every bill, whatever the payment: cash, card, bKash or on credit. Click one for its receipt.
function Purchases({ id }: { id: number }) {
  const [sales, setSales] = useState<Sale[] | null>(null);
  const [open, setOpen] = useState<Sale | null>(null);
  useEffect(() => { apiAll<Sale>(`/sales?customer_id=${id}`).then(setSales); }, [id]);
  if (!sales) return null;
  return (
    <div className="card">
      <table>
        <thead><tr><th>Invoice</th><th>Date</th><th>Items</th><th>Paid by</th><th className="r">Total</th></tr></thead>
        <tbody>{sales.map((s) => (
          <tr key={s.id} className={'click' + (s.voided_at ? ' void' : '')} onClick={() => setOpen(s)}>
            <td className="mono">{s.invoice_no}</td>
            <td>{day(s.created_at)}</td>
            <td>{s.lines.slice(0, 3).map((l, i) => <div key={i}>{l.quantity} {l.unit} · {l.name} <span className="muted">{l.options}</span></div>)}
              {s.lines.length > 3 && <div className="muted">and {s.lines.length - 3} more</div>}</td>
            <td>{Number(s.on_credit) >= s.total && s.total > 0 ? 'On credit' : payLabel(s.payment_method)}
              {Number(s.on_credit) > 0 && Number(s.on_credit) < s.total && <div className="muted">{tk(Number(s.on_credit))} on credit</div>}</td>
            <td className="r">{tk(s.total)}
              {s.voided_at ? <div><span className="badge out">Cancelled</span></div> : s.returned_amount > 0 && <div><span className="badge low">Returned {tk(s.returned_amount)}</span></div>}</td>
          </tr>))}</tbody>
      </table>
      {sales.length === 0 && <div className="empty">No purchases yet</div>}
      {sales.length === 300 && <p className="muted">Showing the latest 300 bills</p>}
      {open && <ReceiptModal sale={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

type Stmt = { customer: Customer; lines: { entry_date: string; doc_type: string; doc_no: string; memo: string; reversal: boolean; debit: number; credit: number; balance: number }[] };

function Statement({ id }: { id: number }) {
  const [s, setS] = useState<Stmt | null>(null);
  const [adjust, setAdjust] = useState<'writeoff' | 'credit' | null>(null);
  const [adjs, setAdjs] = useState<Adj[]>([]);
  const [err, setErr] = useState('');
  const load = () => { api<Stmt>(`/customers/${id}/statement`).then(setS); api<Adj[]>(`/customer-adjustments?customer_id=${id}`).then(setAdjs); };
  useEffect(() => { load(); }, [id]);
  if (!s) return null;
  const c = s.customer;
  const owes = Number(c.owes);
  const msg = `Dear ${c.name}, your balance with us is ${tk(owes)} as of ${day(today())}. Thank you.`;
  const wa = `https://wa.me/${c.phone.replace(/\D/g, '').replace(/^0/, '880')}?text=${encodeURIComponent(msg)}`;
  return (
    <>
      <div className="row tight end no-print" style={{ marginBottom: 12 }}>
        <button onClick={() => setAdjust('credit')}>Credit note</button>
        {owes > 0 && <button onClick={() => setAdjust('writeoff')}>Write off</button>}
        <button onClick={() => print()}>Print</button>
        <a className="btn" href={wa} target="_blank" rel="noreferrer">Send on WhatsApp</a>
      </div>
      <div className="card">
        <div className="spread">
          <div><h2 style={{ margin: 0 }}>Statement: {c.name}</h2><div className="muted">{c.phone}{c.address && ` · ${c.address}`} · {c.grp}</div></div>
          <div className="r"><div className="muted">{owes >= 0 ? 'Owes' : 'Advance'}</div><div className="value" style={{ fontSize: 24, fontWeight: 600 }}>{tk(Math.abs(owes))}</div>
            <div className="muted">Limit {Number(c.credit_limit) ? tk(Number(c.credit_limit)) : 'none'}</div></div>
        </div>
        <table style={{ marginTop: 12 }}>
          <thead><tr><th>Date</th><th>What</th><th>Number</th><th className="r">Bought</th><th className="r">Paid / returned</th><th className="r">Balance</th></tr></thead>
          <tbody>{s.lines.map((l, i) => (
            <tr key={i} className={l.reversal ? 'void' : ''}>
              <td>{day(l.entry_date)}</td>
              <td>{l.reversal ? 'Cancelled' : docLabel(l.doc_type, l.doc_no)}</td>
              <td className="mono">{l.doc_no}</td>
              <td className="r">{Number(l.debit) ? tk(Number(l.debit)) : ''}</td>
              <td className="r">{Number(l.credit) ? tk(Number(l.credit)) : ''}</td>
              <td className="r"><b>{tk(l.balance)}</b></td>
            </tr>))}</tbody>
        </table>
        {s.lines.length === 0 && <div className="empty">Nothing on credit yet</div>}
      </div>
      {adjs.length > 0 && <div className="card no-print">
        <h2>Credit notes and write-offs</h2>
        {err && <div className="err" role="alert">{err}</div>}
        {adjs.map((a) => (
          <div key={a.id} className={'spread list-row' + (a.voided_at ? ' void' : '')}>
            <span><span className="mono">{a.adj_no}</span> · {a.kind === 'writeoff' ? 'Written off' : 'Credit note'} · {day(a.created_at)}
              <div className="muted">{a.reason}{a.prepared_by && ` · ${a.prepared_by}`}{a.voided_at && ` · cancelled: ${a.void_reason}`}</div></span>
            <span className="row tight"><b>{tk(Number(a.amount))}</b>
              {!a.voided_at && <button className="link" onClick={async () => {
                const why = await askText(`Cancel ${a.adj_no}? ${tk(Number(a.amount))} goes back on what ${c.name} owes.\n\nReason (e.g. "Customer paid after all"):`);
                if (!why) return;
                try { setErr(''); await api(`/customer-adjustments/${a.id}/void`, { reason: why }); load(); } catch (e) { setErr((e as Error).message); }
              }}>Cancel</button>}</span>
          </div>))}
      </div>}
      {adjust && <AdjustModal c={c} kind={adjust} onClose={(d) => { setAdjust(null); if (d) load(); }} />}
    </>
  );
}

type Adj = { id: number; adj_no: string; kind: 'writeoff' | 'credit'; amount: string; reason: string; prepared_by: string; created_at: string; voided_at: string | null; void_reason: string };

// B8: a write-off (they will never pay; counted as bad debt) or a credit note (money off, no goods come back).
function AdjustModal({ c, kind, onClose }: { c: Customer; kind: 'writeoff' | 'credit'; onClose: (done: boolean) => void }) {
  const owes = Number(c.owes);
  const off = kind === 'writeoff';
  const [amount, setAmount] = useState(off ? String(owes) : '');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const n = Number(amount) || 0;
  const why = n <= 0 ? 'Enter the amount' : off && n > owes ? `They owe only ${tk(owes)}` : reason.trim().length < 3 ? 'Write the reason' : '';
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 460 }} role="dialog" aria-labelledby="adj-title">
      <h2 id="adj-title">{off ? `Write off ${c.name}'s debt` : `Credit note for ${c.name}`}</h2>
      <p className="muted">{off
        ? `Owes ${tk(owes)}. Use this only for money you will not get back. It leaves what they owe and shows in Profit & Loss as bad debt. If they pay later, cancel the write-off first, then take the payment.`
        : `Money off what they owe, with no goods coming back (damaged item, overcharge, goodwill). It counts like a discount. ${owes > 0 ? `They owe ${tk(owes)}; anything more becomes an advance.` : 'They owe nothing, so it becomes an advance for their next purchase.'}`}</p>
      <div className="stack"><label className="stack">Amount ({cur()})<input autoFocus className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label className="stack">Reason<input value={reason} maxLength={200} placeholder={off ? 'e.g. Shop closed, moved to Chattogram' : 'e.g. Scratched screen on INV-2026-00123'} onChange={(e) => setReason(e.target.value)} /></label></div>
      {err && <div className="err" role="alert">{err}</div>}
      <div className="row end">
        {why && <span className="muted">{why}</span>}
        <button onClick={() => onClose(false)}>Cancel</button>
        <button className="primary" disabled={!!why} onClick={async () => {
          try { await api('/customer-adjustments', { customer_id: c.id, kind, amount: n, reason }); onClose(true); } catch (e) { setErr((e as Error).message); }
        }}>{off ? 'Write off' : 'Save credit note'}</button>
      </div>
    </div></div>
  );
}
